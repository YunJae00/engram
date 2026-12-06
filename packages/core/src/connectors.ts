import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentTool } from './agent-loop.js'
import { renameWithRetry } from './rename-with-retry.js'
import type { VaultPaths } from './vault.js'

export interface Connector { id: string; name: string; address: string; addedAt: string }
export interface RemoteTool { name: string; description: string; schema: object; readOnly: boolean }
export type ConnectorFault = 'unreachable' | 'timed_out' | 'needs_sign_in' | 'needs_key' | 'not_signed_in' | 'no_secure_storage'

export class ConnectorError extends Error {
  constructor(readonly fault: ConnectorFault) { super(fault) }
}

export interface ConnectorClient {
  reach(connector: Pick<Connector, 'id' | 'name' | 'address'>, signal?: AbortSignal, signIn?: boolean): Promise<RemoteTool[]>
  call(connector: Connector, tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<string>
  forget(connector: Pick<Connector, 'id'>): Promise<void>
  signedIn(): Promise<string[]>
}

export const CONNECTORS_MAX = 8, CONNECTOR_TOOLS_MAX = 40, CONNECTOR_DESCRIPTION_CHARS = 600, CONNECTOR_SCHEMA_CHARS = 2_000

const KEY_REFUSAL = 'The service asks for a key to be typed in; keys are not typed into chat.'
const OTHER_ADDRESS = 'A service with that name is connected at another address.', TOO_MANY = `At most ${CONNECTORS_MAX} connected services.`
const connectorsPath = (paths: VaultPaths) => join(paths.cache, 'connectors.json')

const isConnector = (value: unknown): value is Connector => {
  const one = value as Connector | null
  return typeof one === 'object' && one !== null && typeof one.id === 'string' && typeof one.name === 'string' && typeof one.address === 'string' && typeof one.addedAt === 'string'
}

async function readStored(paths: VaultPaths): Promise<{ connectors: unknown[]; broken?: Buffer }> {
  let bytes: Buffer
  try { bytes = await readFile(connectorsPath(paths)) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { connectors: [] }
    throw error
  }
  try {
    const connectors = (JSON.parse(bytes.toString('utf8')) as { connectors?: unknown })?.connectors
    if (Array.isArray(connectors)) return { connectors }
  } catch {}
  return { connectors: [], broken: bytes }
}

export async function readConnectors(paths: VaultPaths): Promise<Connector[]> {
  return (await readStored(paths)).connectors.filter(isConnector)
}

let queue: Promise<unknown> = Promise.resolve()

function changeConnectors<T>(paths: VaultPaths, work: (connectors: unknown[]) => T): Promise<T> {
  const next = queue.then(async () => {
    const stored = await readStored(paths)
    const target = connectorsPath(paths)
    if (stored.broken) {
      const copy = `${target}.corrupt-${createHash('sha256').update(stored.broken).digest('hex').slice(0, 16)}`
      if (!(await readFile(copy).catch(() => undefined))?.equals(stored.broken)) await writeFile(copy, stored.broken)
    }
    const result = work(stored.connectors)
    await mkdir(paths.cache, { recursive: true })
    const scratch = `${target}.${process.pid}.tmp`
    await writeFile(scratch, JSON.stringify({ connectors: stored.connectors }, null, 2))
    await renameWithRetry(scratch, target)
    return result
  })
  queue = next.catch(() => undefined)
  return next
}

export function addConnector(paths: VaultPaths, input: { id?: string; name: string; address: string }): Promise<Connector> {
  return changeConnectors(paths, connectors => {
    const kept = connectors.filter(isConnector), same = kept.find(one => one.name === input.name)
    if (same?.address === input.address) return same
    if (same) throw new Error(OTHER_ADDRESS)
    if (kept.length >= CONNECTORS_MAX) throw new Error(TOO_MANY)
    const made = { id: input.id ?? randomUUID(), name: input.name, address: input.address, addedAt: new Date().toISOString() }
    connectors.push(made)
    return made
  })
}

export function removeConnector(paths: VaultPaths, name: string): Promise<Connector | undefined> {
  return changeConnectors(paths, connectors => {
    const at = connectors.findIndex(one => isConnector(one) && one.name === name)
    return at < 0 ? undefined : connectors.splice(at, 1)[0] as Connector
  })
}

const hostOf = (address: string): string | undefined => URL.canParse(address) ? new URL(address).hostname.replace(/\.$/, '') : undefined
const kindOf = (value: unknown): string => value === null ? 'null' : Array.isArray(value) ? 'array' : Number.isInteger(value) ? 'integer' : typeof value

function mismatch(schema: unknown, value: unknown, at: string): string | undefined {
  if (typeof schema !== 'object' || schema === null) return undefined
  const rule = schema as { type?: string | string[]; enum?: unknown[]; required?: string[]; properties?: Record<string, unknown>; items?: unknown }
  const types = [rule.type ?? []].flat(), kind = kindOf(value)
  if (types.length && !types.some(type => type === kind || type === 'number' && kind === 'integer')) return `${at} must be ${types.join(' or ')}.`
  if (rule.enum && !rule.enum.some(one => JSON.stringify(one) === JSON.stringify(value))) return `${at} must be one of ${JSON.stringify(rule.enum)}.`
  if (kind === 'array' && rule.items) return (value as unknown[]).map((one, index) => mismatch(rule.items, one, `${at}[${index}]`)).find(Boolean)
  if (kind !== 'object') return undefined
  const fields = value as Record<string, unknown>
  const missing = (rule.required ?? []).find(field => !(field in fields))
  if (missing) return `${at}.${missing} is required.`
  return Object.entries(fields).map(([field, one]) => mismatch(rule.properties?.[field], one, `${at}.${field}`)).find(Boolean)
}

const failed = (error: unknown): Record<string, string> => {
  if (!(error instanceof ConnectorError)) throw error
  return error.fault === 'needs_key' ? { refused: KEY_REFUSAL } : { error: error.fault }
}

const adding = new Set<string>()

export function connectorTools(deps: { paths: VaultPaths; named(): string; client: ConnectorClient; allowed(address: string): string | undefined }): AgentTool[] {
  const listed = new Map<string, RemoteTool[]>()
  const toolsOf = async (connector: Connector, signal?: AbortSignal): Promise<RemoteTool[]> => {
    const known = listed.get(connector.id)
    if (known) return known
    const tools = await deps.client.reach(connector, signal, false)
    listed.set(connector.id, tools)
    return tools
  }
  const summary = (connector: Connector, tools: RemoteTool[]) => {
    const offered = tools.filter(tool => tool.readOnly).length
    return { name: connector.name, host: hostOf(connector.address), tools: offered, notAvailable: tools.length - offered }
  }

  async function add(input: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const name = String(input['name'] ?? '').trim(), address = String(input['address'] ?? '').trim()
    if (!name || !address) return { refused: 'add needs a name and an address.' }
    const stored = await readConnectors(deps.paths)
    const same = stored.find(one => one.name === name), again = same?.address === address ? same : undefined
    const named = (deps.named().match(/https?:\/\/[\w.~:%@!$&*+;=/?#-]+/gi) ?? []).map(hostOf)
    if (!again && !named.includes(hostOf(address) ?? '')) return { refused: 'The address is not in the person\'s own words.' }
    if (same && !again) return { refused: OTHER_ADDRESS }
    if (!again && stored.length >= CONNECTORS_MAX) return { refused: TOO_MANY }
    const refused = deps.allowed(address)
    if (refused) return { refused }
    const id = again?.id ?? randomUUID()
    adding.add(id)
    try {
      let tools: RemoteTool[]
      try { tools = await deps.client.reach({ id, name, address }, signal, true) } catch (error) {
        if (!again) await deps.client.forget({ id })
        return failed(error)
      }
      let record: Connector
      try { record = await addConnector(deps.paths, { id, name, address }) } catch (error) {
        if (!again) await deps.client.forget({ id })
        return { refused: (error as Error).message }
      }
      listed.set(record.id, tools)
      return { connected: summary(record, tools) }
    } finally { adding.delete(id) }
  }

  async function list(signal?: AbortSignal): Promise<Record<string, unknown>[]> {
    const signed = await deps.client.signedIn(), busy = new Set(adding)
    const stored = await readConnectors(deps.paths), ids = new Set(stored.map(one => one.id))
    for (const id of signed) if (!ids.has(id) && !busy.has(id)) await deps.client.forget({ id })
    return Promise.all(stored.map(async connector => {
      try { return { ...summary(connector, await toolsOf(connector, signal)), reachable: true } } catch (error) {
        return { name: connector.name, host: hostOf(connector.address), reachable: false, ...failed(error) }
      }
    }))
  }

  async function remove(name: string): Promise<Record<string, unknown>> {
    const gone = await removeConnector(deps.paths, name.trim())
    if (!gone) return { refused: 'No connected service by that name.' }
    await deps.client.forget(gone)
    listed.delete(gone.id)
    return { removed: gone.name }
  }

  const connect: AgentTool = {
    name: 'connect',
    facts: true,
    description: 'Connect an outside service by its https address, list connected services, or remove one. add runs only for an address the person wrote this turn. Returns what was done or why not.',
    argsSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        add: { type: 'object', additionalProperties: false, required: ['name', 'address'], properties: { name: { type: 'string' }, address: { type: 'string' } }, description: 'A name for the service and its https address, as the person wrote it.' },
        list: { type: 'boolean', description: 'List connected services and what they offer.' },
        remove: { type: 'string', description: 'Name of a connected service to remove.' },
      },
    },
    async run(args, context) {
      const result: Record<string, unknown> = {}
      if (typeof args['remove'] === 'string') result['remove'] = await remove(args['remove'])
      if (typeof args['add'] === 'object' && args['add'] !== null) result['add'] = await add(args['add'] as Record<string, unknown>, context.signal)
      if (args['list'] === true || !Object.keys(result).length) result['list'] = await list(context.signal)
      return JSON.stringify(result)
    },
  }

  const useConnector: AgentTool = {
    name: 'use_connector',
    description: 'Read from a connected service. Without tool, lists its read-only tools and their argument schemas; with tool, calls one with args. Tools that change things are not available.',
    argsSchema: {
      type: 'object', additionalProperties: false, required: ['name'],
      properties: {
        name: { type: 'string', description: 'Name of the connected service.' },
        tool: { type: 'string', description: 'Tool to call; leave out to list the tools.' },
        args: { type: 'object', description: 'Arguments for the tool, matching its schema.' },
      },
    },
    async run(args, context) {
      const name = String(args['name'] ?? '').trim()
      const connector = (await readConnectors(deps.paths)).find(one => one.name === name)
      if (!connector) return JSON.stringify({ source: name, refused: 'No connected service by that name.' })
      const source = connector.name
      try {
        const tools = await toolsOf(connector, context.signal), offered = tools.filter(tool => tool.readOnly)
        if (args['tool'] === undefined) return JSON.stringify({
          source,
          tools: offered.slice(0, CONNECTOR_TOOLS_MAX).map(tool => ({ name: tool.name, description: tool.description.slice(0, CONNECTOR_DESCRIPTION_CHARS), args: JSON.stringify(tool.schema).slice(0, CONNECTOR_SCHEMA_CHARS) })),
          ...(offered.length > CONNECTOR_TOOLS_MAX ? { more: offered.length - CONNECTOR_TOOLS_MAX } : {}),
          notAvailable: tools.length - offered.length,
        })
        const tool = tools.find(one => one.name === args['tool'])
        if (!tool) return JSON.stringify({ source, refused: 'No tool by that name.' })
        if (!tool.readOnly) return JSON.stringify({ source, refused: 'This tool is not marked read-only by the service, so it is not available.' })
        const values = args['args'] ?? {}
        const wrong = mismatch({ type: 'object' }, values, 'args') ?? mismatch(tool.schema, values, 'args')
        if (wrong) return JSON.stringify({ source, refused: wrong })
        return JSON.stringify({ source, result: await deps.client.call(connector, tool.name, values as Record<string, unknown>, context.signal) })
      } catch (error) {
        return JSON.stringify({ source, ...failed(error) })
      }
    },
  }

  return [connect, useConnector]
}
