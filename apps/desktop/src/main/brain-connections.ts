import { app, net, safeStorage } from 'electron'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeJsonFile } from 'core'
import type { BrainConnectionDto, BrainConnectionInput, BrainConnectionProvider, ConnectionCode, ConnectionTarget } from '../shared/types.js'
import { flog } from './flog.js'
import { activeAccountProfile } from './account-profiles.js'
import { updateSettings } from './settings.js'
import { connectionRequest } from './engine-direct.js'

interface StoredConnection { baseUrl: string; model: string; key: string; encrypted: boolean; profile?: string; wire?: BrainConnectionProvider }
type Store = Partial<Record<ConnectionTarget, StoredConnection>>
const TARGETS = ['claude', 'codex', 'hands'] as const
const WIRES: readonly unknown[] = ['claude', 'codex']

export class ConnectionError extends Error {
  constructor(readonly code: ConnectionCode, message: string) { super(message) }
}

const CODEX_KEY_ENV = 'ENGRAM_CODEX_KEY'
const FILE = 'connections.json'
const CHOSEN = { claude: 'claudeModel', codex: 'codexModel' } as const
let cache: Store | null = null
let loading: Promise<Store> | null = null
let saving: Promise<unknown> = Promise.resolve()
const verified = new WeakMap<StoredConnection, number>()
export const connectionFetch: typeof fetch = (url, init) => net.fetch(url instanceof URL ? url.href : url, { ...init, redirect: 'error' })

const path = (): string => join(app.getPath('userData'), FILE)

function seal(key: string): { key: string; encrypted: boolean } {
  if (!safeStorage.isEncryptionAvailable() || safeStorage.getSelectedStorageBackend?.() === 'basic_text') throw new ConnectionError('storage', 'Secure key storage is unavailable. Sign in instead.')
  return { key: safeStorage.encryptString(key).toString('base64'), encrypted: true }
}
function open(stored: StoredConnection): string {
  if (!stored.encrypted) return ''
  try { return safeStorage.decryptString(Buffer.from(stored.key, 'base64')) } catch (error) { flog('connections', `could not decrypt a stored key: ${error instanceof Error ? error.message : String(error)}`); return '' }
}

export async function loadBrainConnections(): Promise<Store> {
  if (cache) return cache
  loading ??= (async () => {
    try {
      const raw = JSON.parse(await readFile(path(), 'utf8')) as Store
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid connection store')
      for (const provider of TARGETS) {
        const value = raw[provider]
        if (value !== undefined && (!value || (provider === 'hands') !== WIRES.includes(value.wire) || typeof value.baseUrl !== 'string' || typeof value.key !== 'string' || typeof value.model !== 'string' || typeof value.encrypted !== 'boolean' || value.profile !== undefined && typeof value.profile !== 'string')) throw new Error('Invalid saved connection')
      }
      cache = Object.fromEntries(Object.entries(raw ?? {}).filter(([provider, value]) => (TARGETS as readonly string[]).includes(provider) && value && typeof value.baseUrl === 'string' && typeof value.key === 'string'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Saved AI connections could not be read. Repair the connection file or reset Openus in Settings.')
      cache = {}
    }
    return cache
  })().finally(() => { loading = null })
  return loading
}

async function save(store: Store): Promise<void> {
  await mkdir(app.getPath('userData'), { recursive: true })
  await writeJsonFile(path(), store, { space: 2, mode: 0o600 })
  cache = store
}

const profileOf = (provider: ConnectionTarget, profile?: string): string => profile ?? (provider === 'hands' ? 'system' : activeAccountProfile(provider))
function storedFor(provider: ConnectionTarget, profile?: string): StoredConnection | undefined {
  const stored = cache?.[provider]
  return stored && (stored.profile ?? 'system') === profileOf(provider, profile) ? stored : undefined
}
export const hasBrainConnection = (provider: ConnectionTarget, profile?: string): boolean => !!storedFor(provider, profile)
export function brainConnection(provider: ConnectionTarget, profile?: string): { baseUrl: string; model: string; key: string } | null {
  const stored = storedFor(provider, profile)
  if (!stored) return null
  const key = open(stored)
  return key ? { baseUrl: stored.baseUrl, model: stored.model, key } : null
}

export function handsConnection(): { wire: BrainConnectionProvider; baseUrl: string; model: string; key: string } | null {
  const stored = storedFor('hands'), own = brainConnection('hands')
  return own && stored?.wire ? { ...own, wire: stored.wire } : null
}

export function brainConnectionDto(provider: ConnectionTarget): BrainConnectionDto | null {
  const stored = storedFor(provider)
  if (!stored) return null
  const key = open(stored)
  return { provider, baseUrl: stored.baseUrl, model: stored.model, keyHint: key.length > 8 ? `…${key.slice(-4)}` : '', usable: key.length > 0, ...(stored.wire ? { wire: stored.wire } : {}) }
}

const trimSlash = (url: string): string => url.trim().replace(/\/+$/, '')

export function validateConnectionInput(input: BrainConnectionInput): { baseUrl: string; model: string; key: string } {
  const baseUrl = trimSlash(typeof input.baseUrl === 'string' ? input.baseUrl : '')
  const key = typeof input.key === 'string' ? input.key.trim() : ''
  const model = typeof input.model === 'string' ? input.model.trim() : ''
  if (!/^https:\/\/[^\s/]+(?:\/[^\s]*)?$/.test(baseUrl) && !/^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/[^\s]*)?$/.test(baseUrl)) throw new ConnectionError('address', 'Enter the address as https://host/path (http is allowed only for localhost).')
  const url = new URL(baseUrl)
  if (url.username || url.password || url.search || url.hash) throw new ConnectionError('addressParts', 'The address must not contain credentials, a query or a fragment.')
  if (!key || key.length > 512 || /\s/.test(key)) throw new ConnectionError('key', 'Enter the API key the address issued.')
  if (model.length > 200 || /\s/.test(model)) throw new ConnectionError('model', 'Enter a model ID without spaces, or leave it empty for the default.')
  return { baseUrl, model, key }
}

function checked(provider: ConnectionTarget, input: BrainConnectionInput): { wire: BrainConnectionProvider; clean: { baseUrl: string; model: string; key: string } } {
  const clean = validateConnectionInput(input)
  if (!clean.model) throw new ConnectionError('modelMissing', 'Enter the model ID to test this connection.')
  const wire = provider === 'hands' ? input.wire : provider
  if (wire !== 'claude' && wire !== 'codex') throw new ConnectionError('wire', 'Choose the wire format of this address.')
  return { wire, clean }
}

export function setBrainConnection(provider: ConnectionTarget, input: BrainConnectionInput): Promise<BrainConnectionDto> {
  const { wire, clean } = checked(provider, input)
  const sealed = seal(clean.key)
  const profile = profileOf(provider)
  const work = saving.then(async () => {
    await loadBrainConnections()
    if (cache?.[provider] && (cache[provider]!.profile ?? 'system') !== profile) throw new ConnectionError('otherAccount', 'An API key is saved for another account. Switch back and remove it before connecting this account.')
    const answer = await checkConnection(wire, clean)
    if (!answer.ok) throw new ConnectionError(answer.code ?? 'failed', answer.message ?? 'The model did not answer the connection test.')
    if (profileOf(provider) !== profile) throw new ConnectionError('accountChanged', 'The selected account changed. Connect again from its settings.')
    const store = { ...(await loadBrainConnections()), [provider]: { baseUrl: clean.baseUrl, model: clean.model, profile, ...(provider === 'hands' ? { wire } : {}), ...sealed } }
    await save(store)
    verified.set(store[provider]!, Date.now())
    if (profileOf(provider) !== profile) throw new ConnectionError('accountChanged', 'The connection was saved for the previous account. Switch back to use it.')
    flog('connections', `${provider}: model answered at ${new URL(clean.baseUrl).origin}`)
    return brainConnectionDto(provider)!
  })
  saving = work.catch(() => undefined)
  return work
}

export async function testBrainConnection(provider: ConnectionTarget, input: BrainConnectionInput): Promise<ConnectionCode | null> {
  await loadBrainConnections()
  const saved = brainConnection(provider), kept = storedFor(provider)
  const typed = { ...input, key: input.key || saved?.key || '', ...(provider === 'hands' && !input.wire && kept?.wire ? { wire: kept.wire } : {}) }
  const { wire, clean } = checked(provider, typed)
  const answer = await checkConnection(wire, clean)
  return answer.ok ? null : answer.code ?? 'failed'
}

export async function clearBrainConnection(provider: ConnectionTarget, profile = profileOf(provider)): Promise<void> {
  const work = saving.then(async () => {
    const store = { ...(await loadBrainConnections()) }
    const gone = store[provider]
    if (gone && (gone.profile ?? 'system') !== profile) return
    delete store[provider]
    await save(store)
    if (gone && provider !== 'hands') await updateSettings(held => ({ ...held, ...(held[CHOSEN[provider]] === gone.model ? { [CHOSEN[provider]]: '' } : {}), aiSelections: Object.fromEntries(Object.entries(held.aiSelections).map(([scope, one]) => [scope, one.engine === provider && one.model === gone.model ? { ...one, model: '' } : one])) }))
    flog('connections', `${provider}: key connection removed`)
  })
  saving = work.catch(() => undefined)
  return work
}

export function connectionEnvironment(provider: 'claude' | 'codex', profile?: string): Record<string, string> {
  const connection = brainConnection(provider, profile)
  if (!connection && hasBrainConnection(provider, profile)) throw new Error('The saved API key is unavailable. Reconnect or remove it in AI settings.')
  if (!connection) return {}
  if (provider === 'claude') return { ANTHROPIC_BASE_URL: connection.baseUrl, ANTHROPIC_AUTH_TOKEN: connection.key, ...(connection.model ? { ANTHROPIC_MODEL: connection.model } : {}) }
  return { [CODEX_KEY_ENV]: connection.key }
}

export function codexProviderOverrides(profile?: string): string[] {
  const connection = brainConnection('codex', profile)
  if (!connection) return []
  return [
    'model_provider="engram"',
    'model_providers.engram.name="Openus connection"',
    `model_providers.engram.base_url=${JSON.stringify(connection.baseUrl)}`,
    `model_providers.engram.env_key="${CODEX_KEY_ENV}"`,
    'model_providers.engram.wire_api="responses"',
    ...(connection.model ? [`model=${JSON.stringify(connection.model)}`] : []),
  ]
}

export async function probeConnection(provider: 'claude' | 'codex', fetchImpl: typeof fetch = connectionFetch, profile?: string): Promise<{ ok: boolean; status: number; message?: string }> {
  const connection = brainConnection(provider, profile)
  if (!connection) return { ok: false, status: 0, message: 'No key connection.' }
  const stored = storedFor(provider, profile)
  if (fetchImpl === connectionFetch && stored && Date.now() - (verified.get(stored) ?? 0) < 10 * 60_000) return { ok: true, status: 200 }
  const result = await checkConnection(provider, connection, fetchImpl)
  if (result.ok && stored && cache?.[provider] === stored) verified.set(stored, Date.now())
  return result
}

async function checkConnection(provider: BrainConnectionProvider, connection: { baseUrl: string; key: string; model: string }, fetchImpl: typeof fetch = connectionFetch): Promise<{ ok: boolean; status: number; message?: string; code?: ConnectionCode }> {
  const { url, headers } = connectionRequest(provider, connection)
  const body = provider === 'claude' ? { model: connection.model, max_tokens: 16, messages: [{ role: 'user', content: 'Reply OK.' }] } : { model: connection.model, input: 'Reply OK.', store: false }
  try {
    const response = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(30_000) })
    if (!response.ok) return { ok: false, status: response.status, ...(response.status === 401 || response.status === 403 ? { code: 'refused' as const, message: 'The address did not accept this key.' } : { code: 'status' as const, message: `The model answered ${response.status}.` }) }
    const result = await response.json() as { type?: string; content?: { type: string; text?: string }[]; status?: string; output?: { content?: { type: string; text?: string }[] }[] }
    const ok = provider === 'claude' ? result.type === 'message' && result.content?.some(item => item.type === 'text' && !!item.text) : result.status === 'completed' && result.output?.some(item => item.content?.some(part => part.type === 'output_text' && !!part.text))
    return ok ? { ok: true, status: response.status } : { ok: false, status: response.status, code: 'incomplete', message: 'The model did not return a completed answer.' }
  } catch { return { ok: false, status: 0, code: 'unreachable', message: 'Could not test the model. Check the address and try again.' } }
}

