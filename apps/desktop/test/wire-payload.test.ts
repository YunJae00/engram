import './helpers/as-mac.js'
import { readFileSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
const codexLog = vi.hoisted(() => {
  type Sent = { method: string; params: Record<string, unknown> }
  type Listed = { name: string; description: string; inputSchema: unknown }
  type Rpc = { initialize(): Promise<void>; send(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>>; shutdown(): Promise<void> }
  const state = { current: undefined as undefined | { sent: Sent[]; tools: Listed[]; reply: string }, rpc: undefined as unknown as (options: { env: NodeJS.ProcessEnv; config: string[] }, notify: (method: string, params: Record<string, unknown>) => void) => Rpc }
  state.rpc = (options, notify) => {
    const log = state.current!
    return {
      initialize: async () => {
        const url = /url="([^"]+)"/.exec(options.config.join(','))?.[1]
        if (!url) return
        const listed = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${options.env['ENGRAM_BOT_TOOL_TOKEN']}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })
        log.tools = ((await listed.json()) as { result: { tools: Listed[] } }).result.tools
      },
      shutdown: async () => undefined,
      send: async (method, params) => {
        log.sent.push({ method, params })
        if (method === 'thread/start') return { thread: { id: 't1' } }
        if (method !== 'turn/start') return {}
        setTimeout(() => {
          notify('item/completed', { threadId: 't1', turnId: 'u1', item: { id: 'm1', type: 'agentMessage', text: log.reply } })
          notify('turn/completed', { threadId: 't1', turnId: 'u1', turn: { id: 'u1', status: 'completed' } })
        }, 0)
        return { turn: { id: 'u1' } }
      },
    }
  }
  return state
})
vi.mock('electron', async () => (await import('./app-jobs.js')).mocks.electron())
vi.mock('../src/main/office-host.js', async original => (await import('./app-jobs.js')).mocks.office(await original()))
vi.mock('../src/main/brain-connections.js', async original => (await import('./app-jobs.js')).mocks.brain(await original()))
vi.mock('../src/main/engine-cloud.js', async original => ({ ...(await original() as object), codexBinary: () => '/runtime/codex/bin/codex' }))
vi.mock('../src/main/run-text.js', async original => ({ ...(await original() as object), runText: async () => ({ code: 0, out: '[]', err: '' }) }))
const chosen = vi.hoisted(() => ({ engine: undefined as unknown }))
vi.mock('../src/main/ai-selection.js', async original => ({ ...(await original() as object), chatEngine: async () => chosen.engine }))
vi.mock('../src/main/codex-native.js', async original => ({ ...(await original() as object), appServer: () => codexLog.rpc }))
import { collectResult, COMMANDS_ALLOWED, UTILITY_BASE, type EngineCwd, type ToolSessionJob } from 'core'
import { ATTACHMENT_BOUND, appLeadJob, appWorld, attachmentsAtBound, freezeDate, friendJob, GREETING, helperJob, historyAtCap, host, longMessage, MESSAGE_BOUND, quickJob, runnerLeadJob, scratchRoot, teamJobs, type EngineId, type HistoryTurn } from './app-jobs.js'
import { claudeFirstCallBytes, SessionPool, type SessionSdk } from '../src/main/engine-claude-session.js'
import { VoiceSession } from '../src/main/engine-claude-voice.js'
import { CodexVoice } from '../src/main/engine-codex-voice.js'
import { CodexEngine, closeCodexSessions } from '../src/main/engine-codex.js'
import { ClaudeEngine } from '../src/main/engine-claude.js'
import { closeCodexSessions as closeNativeSessions, type CodexRpcFactory } from '../src/main/codex-native.js'
import { registerIpc } from '../src/main/ipc.js'
import { readChatAttachments, saveChatAttachment } from '../src/main/chat-attachments.js'
import { ACK_MAX } from '../src/main/first-line.js'
import { tIn } from '../src/renderer/src/i18n.js'
import { PLAN_RULE } from '../../../packages/core/src/prompt.js'
import { conversation } from '../../../packages/core/src/agent-history.js'

type Data = Record<string, unknown>
type WireTool = { name: string; description: string; schema: unknown }
type Slot = 'systemPrompt' | 'developerInstructions' | 'baseInstructions' | 'firstMessage'
interface Wire { slot: Slot; system: string; turns: string[]; tools: WireTool[]; carrier: string[]; native: boolean }
type Sizes = { system: number; tools: number; toolChars: number; turn: number; conversation: number; fixedTypical: number; fixedCap: number; withMessage: number | null; withAttachments: number | null }
type Caps = { system: number; tools: number | null; toolChars: number; turn: number; conversation: number; fixedTypical: number; fixedCap: number; withMessage: number | null; withAttachments: number | null }
type Over = { row: string; engine: EngineId; column: keyof Sizes; measured: number; cap: number }
type Bounds = { conversationRoom: number; earlierRequests: number; labels: number; message: number; ask: number; planRule: number; attachments: number }
type Budget = { bounds: Bounds; rows: Record<string, { cap: Caps; claude: Sizes & { layer3: unknown }; codex: Sizes & { layer3: unknown } }>; overToday: Over[] }

const ENGINES: EngineId[] = ['claude', 'codex']
const FIXTURE = new URL('fixtures/wire-budget.json', import.meta.url)
const budget = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Budget
const pinned = JSON.parse(readFileSync(new URL('fixtures/plan-pinned.json', import.meta.url), 'utf8')) as { texts: { text: string; replaces: string }[]; wireBefore: Record<string, Record<EngineId, Sizes>> }
const CLAUDE_PREFIX = /^mcp__(engram|voice)__/
const CARRIER_KEYS = new Set(['required', 'additionalProperties'])
const SLOT: Record<string, 'tool' | 'native' | 'none'> = {
  'first-line': 'none', 'runner-lead': 'native', 'app-lead-every-tool-computer-use-off': 'native', 'app-lead-every-tool-computer-use-on': 'native', 'app-lead-no-desktop-no-office': 'native',
  'app-lead-merge': 'tool', 'teammate-reading': 'tool', 'teammate-maker': 'native', 'teammate-writer': 'tool', helper: 'tool', 'friend-answer': 'tool',
}

const roots: string[] = []
const normal = (text: string): string => roots.reduce((out, root) => out.replaceAll(root, '/w'), text).replace(/(?<=bot-)[0-9a-z]{8}-[0-9a-f]{1,4}\b/g, '00000000-0000').replace(/(?<=, key )[0-9a-f]{8}(?=\])/g, '00000000')
const normalWire = (wire: Wire): Wire => ({ ...wire, system: normal(wire.system), turns: wire.turns.map(normal), tools: wire.tools.map(one => ({ name: one.name, description: normal(one.description), schema: JSON.parse(normal(JSON.stringify(one.schema))) })), carrier: wire.carrier.map(normal) })

function claudeSdk(seen: { options?: Data; turns: string[] }, reply: string): SessionSdk {
  return {
    createSdkMcpServer: options => options,
    tool: (name, description, shape) => ({ name, description, shape }),
    query: ({ prompt, options }) => {
      seen.options = options
      async function* run(): AsyncGenerator<{ type: string; [key: string]: unknown }> {
        for await (const message of prompt) { seen.turns.push(message.message.content); yield { type: 'result', subtype: 'success', result: reply } }
      }
      return Object.assign(run(), { interrupt: async () => undefined, supportedModels: async () => [] }) as never
    },
  }
}

const vendorSchema = (schema: z.ZodType | Record<string, z.ZodType>): unknown => z.toJSONSchema('_zod' in schema ? schema as z.ZodType : z.object(schema as Record<string, z.ZodType>), { target: 'draft-7', io: 'input' })
function claudeTools(options: Data): WireTool[] {
  return Object.values(options['mcpServers'] as Record<string, { name: string; tools: { name: string; description: string; shape: z.ZodType | Record<string, z.ZodType> }[] }>)
    .flatMap(server => server.tools.map(one => ({ name: `mcp__${server.name}__${one.name}`, description: one.description, schema: vendorSchema(one.shape) })))
}

async function claudeSession(job: ToolSessionJob): Promise<Wire> {
  const seen: { options?: Data; turns: string[] } = { turns: [] }
  const pool = new SessionPool()
  try { await pool.run({ ...job, signal: undefined, sessionKey: 'wire' }, { sdk: claudeSdk(seen, '됐어요.'), binary: 'claude', workdir: '/w', model: 'fixture' }) } finally { pool.closeAll() }
  return { slot: 'systemPrompt', system: String(seen.options!['systemPrompt']), turns: seen.turns, tools: claudeTools(seen.options!), carrier: [], native: !Array.isArray(seen.options!['tools']) }
}

async function claudeVoice(prompt: string): Promise<Wire> {
  const seen: { options?: Data; turns: string[] } = { turns: [] }
  const voice = new VoiceSession({ sdk: claudeSdk(seen, ''), binary: 'claude', workdir: '/w', model: 'fixture' })
  try { await voice.ask(prompt, 5_000) } finally { voice.close() }
  return { slot: 'systemPrompt', system: String(seen.options!['systemPrompt']), turns: seen.turns, tools: claudeTools(seen.options!), carrier: [], native: !Array.isArray(seen.options!['tools']) }
}

const inputTexts = (params: Data): string[] => (params['input'] as { type: string; text?: string }[]).filter(one => one.type === 'text').map(one => one.text!)

async function codexSession(job: ToolSessionJob): Promise<Wire> {
  codexLog.current = { sent: [], tools: [], reply: '됐어요.' }
  const log = codexLog.current
  try { await new CodexEngine().runTools({ ...job, signal: undefined }) } finally { closeCodexSessions(); closeNativeSessions() }
  const thread = log.sent.find(one => one.method === 'thread/start')!.params
  const turns = log.sent.filter(one => one.method === 'turn/start').flatMap(one => inputTexts(one.params))
  const tools = log.tools.map(one => ({ name: one.name, description: one.description, schema: one.inputSchema }))
  const developer = thread['developerInstructions']
  if (typeof developer === 'string') return { slot: 'developerInstructions', system: developer, turns, tools, carrier: [], native: true }
  return { slot: 'firstMessage', system: turns[0]!.startsWith(`${job.system}\n\n`) ? job.system : '', turns, tools, carrier: [], native: false }
}

async function codexVoice(prompt: string): Promise<Wire> {
  codexLog.current = { sent: [], tools: [], reply: JSON.stringify({ text: '', hand_off: null }) }
  const log = codexLog.current
  const voice = new CodexVoice({ rpc: codexLog.rpc as unknown as CodexRpcFactory, env: {}, config: [], cwd: '/w', handsOff: true })
  try { await voice.ask(prompt, { timeoutMs: 5_000 }) } finally { voice.close() }
  const thread = log.sent.find(one => one.method === 'thread/start')!.params
  const turn = log.sent.find(one => one.method === 'turn/start')!.params
  return { slot: 'baseInstructions', system: String(thread['baseInstructions']), turns: inputTexts(turn), tools: [], carrier: [JSON.stringify(turn['outputSchema'])], native: false }
}

const toolChars = (wire: Wire): number => wire.tools.reduce((sum, one) => sum + one.name.length + one.description.length + JSON.stringify(one.schema).length, 0) + wire.carrier.reduce((sum, one) => sum + one.length, 0)
const total = (wire: Wire): number => (wire.slot === 'firstMessage' ? 0 : wire.system.length) + wire.turns.reduce((sum, one) => sum + one.length, 0) + toolChars(wire)
const messageChars = (wire: Wire, message: string): number => wire.turns.reduce((sum, one) => sum + (one.split(message).length - 1) * message.length, 0)

function argTexts(schema: unknown, at = ''): string[] {
  if (Array.isArray(schema)) return schema.flatMap((one, index) => argTexts(one, `${at}/${index}`))
  if (!schema || typeof schema !== 'object') return []
  return Object.entries(schema).flatMap(([key, value]) => key === 'description' && typeof value === 'string' ? [`${at}: ${value}`] : argTexts(value, `${at}/${key}`)).sort()
}
const isObject = (value: unknown): value is Data => !!value && typeof value === 'object' && !Array.isArray(value)
function schemaDiffs(claude: unknown, codex: unknown, at = ''): string[] {
  if (Array.isArray(claude) && Array.isArray(codex) && claude.length === codex.length) return claude.flatMap((one, index) => schemaDiffs(one, codex[index], `${at}/${index}`))
  if (!isObject(claude) || !isObject(codex)) return JSON.stringify(claude) === JSON.stringify(codex) ? [] : [`${at} differs`]
  return [...new Set([...Object.keys(claude), ...Object.keys(codex)])].filter(key => !CARRIER_KEYS.has(key)).flatMap(key =>
    !(key in codex) ? [`${at}/${key} only on claude: ${JSON.stringify(claude[key])}`] : !(key in claude) ? [`${at}/${key} only on codex: ${JSON.stringify(codex[key])}`] : schemaDiffs(claude[key], codex[key], `${at}/${key}`))
}
function unlisted(claude: Wire, codex: Wire): string[] {
  const out: string[] = []
  if (codex.system !== claude.system) out.push('system')
  if (claude.native !== codex.native) out.push('native tools')
  if (codex.slot === 'firstMessage' && !codex.turns[0]!.startsWith(`${codex.system}\n\n`)) out.push('first message start')
  const codexTurns = codex.turns.filter(one => one !== COMMANDS_ALLOWED).map((one, at) => at === 0 && codex.slot === 'firstMessage' ? one.slice(codex.system.length + 2) : one)
  if (JSON.stringify(codexTurns) !== JSON.stringify(claude.turns)) out.push('turns')
  const codexTools = codex.carrier.length
    ? Object.entries((JSON.parse(codex.carrier[0]!) as { properties: Record<string, { description?: string; anyOf?: unknown[] }> }).properties).filter(([, one]) => one.description).map(([name, one]) => ({ name, description: one.description!, schema: one.anyOf![0] }))
    : codex.tools
  if (claude.tools.length !== codexTools.length) out.push('tool count')
  claude.tools.forEach((one, at) => {
    const other = codexTools[at]
    if (!other) return
    if (!CLAUDE_PREFIX.test(one.name) || one.name.replace(CLAUDE_PREFIX, '') !== other.name) out.push(`tool ${one.name} name`)
    if (one.description !== other.description) out.push(`tool ${other.name} description`)
    if (JSON.stringify(argTexts(one.schema)) !== JSON.stringify(argTexts(other.schema))) out.push(`tool ${other.name} argument descriptions`)
    for (const diff of schemaDiffs(one.schema, other.schema)) out.push(`tool ${other.name} schema ${diff}`)
  })
  return out
}

type Row = { name: string; message: boolean; attachments: boolean; history: boolean }
const ROWS: Row[] = [
  { name: 'first-line', message: true, attachments: false, history: false },
  { name: 'runner-lead', message: true, attachments: false, history: true },
  { name: 'app-lead-every-tool-computer-use-off', message: true, attachments: true, history: true },
  { name: 'app-lead-every-tool-computer-use-on', message: true, attachments: true, history: true },
  { name: 'app-lead-no-desktop-no-office', message: true, attachments: true, history: true },
  { name: 'app-lead-merge', message: false, attachments: false, history: true },
  { name: 'teammate-reading', message: false, attachments: false, history: false },
  { name: 'teammate-maker', message: false, attachments: false, history: false },
  { name: 'teammate-writer', message: false, attachments: false, history: false },
  { name: 'helper', message: false, attachments: false, history: false },
  { name: 'friend-answer', message: false, attachments: false, history: false },
]

type Scene = { message: string; history?: HistoryTurn[]; attachments?: boolean }
type Built = { job?: ToolSessionJob; quick?: string }
type Measured = { wire: Wire; job?: ToolSessionJob; message: string }
const measured: Record<EngineId, Record<string, { typical: Measured; cap: Measured; message?: Measured; attachments?: Measured }>> = { claude: {}, codex: {} }
const SAID_AT_CAP = ['오늘 일정부터 확인해 볼게요. '.repeat(4).slice(0, ACK_MAX), '먼저 회의록 파일을 열어 볼게요. '.repeat(4).slice(0, ACK_MAX)]
let base = ''
const PICTURE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')
const pictured: Partial<Record<EngineId, { wire: Wire; job: ToolSessionJob }>> = {}

async function measureEngine(engineId: EngineId): Promise<void> {
  const root = join(base, engineId)
  roots.push(root)
  const world = await appWorld(engineId, root)
  const attachments = await attachmentsAtBound(world.paths)
  const carry = async (built: Built) => normalWire(built.quick !== undefined
    ? engineId === 'claude' ? await claudeVoice(built.quick) : await codexVoice(built.quick)
    : engineId === 'claude' ? await claudeSession(built.job!) : await codexSession(built.job!))
  let count = 0
  const fresh = (name: string) => join(root, `${name}-${++count}`)
  const wired = async (row: Row, build: (scene: Scene) => Promise<Built>) => {
    const one = async (scene: Scene): Promise<Measured> => { const built = await build(scene); return { wire: await carry(built), ...(built.job ? { job: built.job } : {}), message: scene.message } }
    const history = row.history ? historyAtCap(13) : undefined
    const typical = await one({ message: GREETING })
    measured[engineId][row.name] = {
      typical,
      cap: history || row.name === 'first-line' ? await one({ message: GREETING, ...(history ? { history } : {}) }) : typical,
      ...(row.message ? { message: await one({ message: longMessage(), ...(history ? { history } : {}) }) } : {}),
      ...(row.attachments ? { attachments: await one({ message: longMessage(), ...(history ? { history } : {}), attachments: true }) } : {}),
    }
  }
  const lead = (computerUse: boolean) => async (scene: Scene): Promise<Built> => ({ job: (await appLeadJob(world, { message: scene.message, computerUse, ...(scene.history ? { history: scene.history } : {}), ...(scene.attachments ? { attachments } : {}) })).job })
  let appPathTaken = false
  await wired(ROWS[0]!, async scene => {
    if (appPathTaken) return { quick: (await quickJob(scene.message, SAID_AT_CAP)).prompt }
    appPathTaken = true
    return { quick: (await appLeadJob(world, { message: scene.message })).quick! }
  })
  await wired(ROWS[1]!, async scene => ({ job: (await runnerLeadJob(engineId, fresh('runner'), scene.message, scene.history ?? [])).job }))
  await wired(ROWS[2]!, lead(false))
  await wired(ROWS[3]!, lead(true))
  const saved = await saveChatAttachment(world.paths, 'receipt.txt', new TextEncoder().encode('x')), [held] = (await readChatAttachments(world.paths, [saved.id])).paths
  await rename(held!, held!.replace(/\.txt$/, '.png'))
  await writeFile(held!.replace(/\.txt$/, '.png'), PICTURE)
  const picture = await readChatAttachments(world.paths, [saved.id.replace(/\.txt$/, '.png')])
  const asked = (await appLeadJob(world, { message: '이 영수증 합계가 얼마야?', attachments: picture })).job
  pictured[engineId] = { wire: await carry({ job: asked }), job: asked }
  host.desktop = false; host.office = false
  try { await wired(ROWS[4]!, lead(false)) } finally { host.desktop = true; host.office = true }
  const team = await teamJobs(world)
  await wired(ROWS[5]!, async scene => ({ job: (await appLeadJob(world, { report: team.task, ...(scene.history ? { history: scene.history } : {}) })).job }))
  await wired(ROWS[6]!, async () => ({ job: team.reading }))
  await wired(ROWS[7]!, async () => ({ job: team.maker }))
  await wired(ROWS[8]!, async () => ({ job: team.handed }))
  await wired(ROWS[9]!, async () => ({ job: await helperJob(engineId, fresh('helper')) }))
  await wired(ROWS[10]!, async () => ({ job: await friendJob(engineId, fresh('friend')) }))
}

function sizesOf(engineId: EngineId, row: Row): Sizes {
  const { typical, cap, message, attachments } = measured[engineId][row.name]!
  const fixed = (one: Measured) => total(one.wire) - (row.message ? messageChars(one.wire, one.message) : 0)
  return {
    system: typical.wire.system.length,
    tools: typical.wire.tools.length,
    toolChars: toolChars(typical.wire),
    turn: typical.job ? normal(typical.job.prompt).length : typical.wire.turns.at(-1)!.length,
    conversation: cap.job?.opening ? normal(cap.job.opening).length : 0,
    fixedTypical: fixed(typical),
    fixedCap: fixed(cap),
    withMessage: message ? total(message.wire) : null,
    withAttachments: attachments ? total(attachments.wire) : null,
  }
}

beforeAll(async () => {
  freezeDate()
  base = await scratchRoot('wire-payload')
  for (const engineId of ENGINES) await measureEngine(engineId)
}, 600_000)
afterAll(async () => { vi.useRealTimers(); await rm(base, { recursive: true, force: true }) })

const COLUMNS: (keyof Sizes)[] = ['system', 'tools', 'toolChars', 'turn', 'conversation', 'fixedTypical', 'fixedCap', 'withMessage', 'withAttachments']
const overToday = (): Over[] => ROWS.flatMap(row => ENGINES.flatMap(engine => {
  const sizes = sizesOf(engine, row), cap = budget.rows[row.name]!.cap
  return COLUMNS.flatMap(column => {
    const measured = sizes[column], limit = cap[column]
    return measured !== null && limit !== null && measured > limit ? [{ row: row.name, engine, column, measured, cap: limit }] : []
  })
}))

describe('layer 2: what each adapter hands the vendor, per path and engine', () => {
  it('every reachable path is measured on both engines at exactly its pinned sizes', () => {
    expect(Object.keys(budget.rows)).toEqual(ROWS.map(row => row.name))
    for (const row of ROWS) for (const engine of ENGINES) {
      const pinned = budget.rows[row.name]![engine]
      expect(sizesOf(engine, row), `${row.name} ${engine}`).toEqual(Object.fromEntries(COLUMNS.map(column => [column, pinned[column]])))
    }
  })

  it('each size is at or under its plan cap, except the pinned list of today\'s overruns, which can only shrink', () => {
    expect(overToday()).toEqual(budget.overToday)
  })

  it('the first call\'s vendor count is not recorded here and each row carries its plan ceiling', () => {
    for (const row of ROWS) for (const engine of ENGINES) expect(budget.rows[row.name]![engine].layer3, `${row.name} ${engine}`).toEqual({ firstCallInput: null, measured: 'not run here', ceiling: expect.any(Number) })
  })

  it('the bound scenarios carry the 2,000-character message and attachments cut at 120,000 characters a turn', () => {
    for (const engine of ENGINES) for (const row of ROWS.filter(one => one.message)) {
      const { message } = measured[engine][row.name]!
      expect(message!.message.length).toBe(MESSAGE_BOUND)
      expect(messageChars(message!.wire, message!.message), `${row.name} ${engine}`).toBeGreaterThanOrEqual(MESSAGE_BOUND)
    }
    const attached = measured.claude['app-lead-every-tool-computer-use-off']!.attachments!.wire.turns.join('')
    const kept = (attached.match(/회의록 한 줄 요약입니다\. /g) ?? []).join('').length + (attached.match(/회의록 한 줄 요약입니다\.(?! )/g) ?? []).join('').length
    expect(kept).toBeLessThanOrEqual(ATTACHMENT_BOUND)
    expect(attached).toMatch(/\[Partial: text is limited to [\d,]+ characters here and 120,000 per turn\.\]/)
    const job = measured.claude['app-lead-every-tool-computer-use-off']!.attachments!.job!
    expect(claudeFirstCallBytes(job) + 26_700).toBeLessThanOrEqual(168_000)
    expect(job.native).toBeUndefined()
  })

  it('the first line on the app path is the quick builder\'s text', async () => {
    for (const engine of ENGINES) expect(measured[engine]['first-line']!.typical.wire.turns).toEqual([(await quickJob(GREETING)).prompt])
  })
})

const PARTS: (keyof Sizes)[] = ['system', 'turn']
const allowance = (wire: Wire) => { const text = [wire.system, ...wire.turns].join('\n'); return pinned.texts.reduce((sum, one) => sum + (text.includes(one.text) && !(one.replaces && text.includes(one.replaces)) ? one.text.length - one.replaces.length : 0), 0) }
function unexplained(sizes: (engine: EngineId, row: Row) => Sizes): string[] {
  return ROWS.flatMap(row => ENGINES.flatMap(engine => {
    const before = pinned.wireBefore[row.name]![engine], after = sizes(engine, row), allowed = allowance(measured[engine][row.name]!.typical.wire)
    const grew = (column: keyof Sizes) => (after[column] ?? 0) - (before[column] ?? 0)
    const over = [...COLUMNS.filter(column => !PARTS.includes(column) && grew(column) > allowed), ...(PARTS.reduce((sum, column) => sum + grew(column), 0) > allowed ? ['system+turn'] : [])]
    return over.map(column => `${row.name} ${engine} ${column}`)
  }))
}

describe('the first call is counted by the engine that sends it (F3b test 8a)', () => {
  it('firstCallBytes of each engine equals the bytes of the strings its adapter handed over, on every session row, typical, at cap and at the bounds', () => {
    const wireBytes = (wire: Wire): number => Buffer.byteLength([wire.slot === 'firstMessage' ? '' : wire.system, ...wire.turns, ...wire.tools.map(one => `${one.name}${one.description}${JSON.stringify(one.schema)}`), ...wire.carrier].join(''))
    const engines = { claude: { firstCallBytes: claudeFirstCallBytes }, codex: new CodexEngine() }
    const counted: string[] = []
    for (const engineId of ENGINES) for (const row of ROWS.slice(1)) for (const one of Object.values(measured[engineId][row.name]!)) {
      if (!one?.job) continue
      const job = { ...one.job, system: normal(one.job.system), prompt: normal(one.job.prompt), ...(one.job.opening ? { opening: normal(one.job.opening) } : {}), tools: one.job.tools.map(tool => ({ ...tool, description: normal(tool.description), argsSchema: JSON.parse(normal(JSON.stringify(tool.argsSchema))) as object })) }
      expect(engines[engineId].firstCallBytes(job), `${row.name} ${engineId}`).toBe(wireBytes(one.wire))
      counted.push(row.name)
    }
    expect(new Set(counted).size).toBe(ROWS.length - 1)
  })
})

describe('plan-pinned texts move a size by exactly their own growth', () => {
  it('every row grew from the size before this cut only by what the declared texts explain', () => {
    expect(Object.keys(pinned.wireBefore)).toEqual(ROWS.map(row => row.name))
    expect(unexplained(sizesOf)).toEqual([])
  })

  it('no row sends either engine a longer system or first call than before this cut, beyond a declared text it holds', () => {
    for (const row of ROWS) for (const engine of ENGINES) {
      const before = pinned.wireBefore[row.name]![engine], after = sizesOf(engine, row), allowed = allowance(measured[engine][row.name]!.typical.wire)
      expect(after.system, `${row.name} ${engine}`).toBeLessThanOrEqual(before.system + allowed)
      expect(after.fixedTypical, `${row.name} ${engine}`).toBeLessThanOrEqual(before.fixedTypical + allowed)
    }
  })

  it('one more character on a row that holds a declared text, or on one that does not, fails', () => {
    for (const name of ['app-lead-every-tool-computer-use-off', 'teammate-writer']) {
      const planted = (engine: EngineId, row: Row) => { const sizes = sizesOf(engine, row); return row.name === name ? { ...sizes, fixedTypical: pinned.wireBefore[name]![engine].fixedTypical + 1 + allowance(measured[engine][row.name]!.typical.wire) } : sizes }
      expect(unexplained(planted), name).toEqual([`${name} claude fixedTypical`, `${name} codex fixedTypical`])
    }
    const moved = (engine: EngineId, row: Row) => { const sizes = sizesOf(engine, row), before = pinned.wireBefore['helper']![engine]; return row.name === 'helper' ? { ...sizes, system: before.system + before.turn - sizes.turn + allowance(measured[engine][row.name]!.typical.wire) + 1 } : sizes }
    expect(unexplained(moved)).toEqual(['helper claude system+turn', 'helper codex system+turn'])
  })
})

describe('parity: both engines send the same bytes, apart from a closed list', () => {
  it('system, turns, tool and argument descriptions match on every row, typical and at cap', () => {
    for (const row of ROWS) for (const scene of ['typical', 'cap'] as const) {
      expect(unlisted(measured.claude[row.name]![scene].wire, measured.codex[row.name]![scene].wire), `${row.name} ${scene}`).toEqual([])
    }
  })

  it('nothing is appended: each engine sends the job\'s own system text, byte for byte, and native tools are on for the same paths on both engines', () => {
    for (const row of ROWS) for (const engine of ENGINES) {
      const { wire, job } = measured[engine][row.name]!.typical
      if (job) expect(wire.system, `${row.name} ${engine}`).toBe(normal(job.system))
      expect(wire.native, `${row.name} ${engine}`).toBe(SLOT[row.name] === 'native')
      if (engine === 'codex') expect(wire.slot, row.name).toBe({ tool: 'firstMessage', native: 'developerInstructions', none: 'baseInstructions' }[SLOT[row.name]!])
    }
    for (const row of ['app-lead-every-tool-computer-use-off', 'app-lead-every-tool-computer-use-on', 'app-lead-no-desktop-no-office', 'teammate-maker']) expect(measured.codex[row]!.typical.wire.system, row).toBe(measured.claude[row]!.typical.wire.system)
    for (const file of ['engine-codex.ts', 'engine-claude-session.ts', 'codex-native.ts']) expect(sourceOf(`../src/main/${file}`), file).not.toMatch(/_REACH\b/)
  })

  it('a planted difference in a description, an argument, the system or a turn is caught', () => {
    const claude = measured.claude['app-lead-every-tool-computer-use-off']!.typical.wire, codex = measured.codex['app-lead-every-tool-computer-use-off']!.typical.wire
    const [first] = codex.tools
    const planted = (change: Partial<Wire>) => unlisted(claude, { ...codex, ...change })
    expect(planted({ tools: [{ ...first!, description: `${first!.description} ` }, ...codex.tools.slice(1)] })).toEqual([`tool ${first!.name} description`])
    expect(planted({ tools: [{ ...first!, schema: { ...(first!.schema as Data), properties: { ...((first!.schema as Data)['properties'] as Data), added: { type: 'string', description: 'planted' } } } }, ...codex.tools.slice(1)] })).toEqual([`tool ${first!.name} argument descriptions`, `tool ${first!.name} schema /properties/added only on codex: {"type":"string","description":"planted"}`])
    expect(planted({ system: `${codex.system}\nplanted` })).toEqual(['system'])
    expect(planted({ turns: [`${codex.turns[0]} planted`] })).toEqual(['turns'])
    const [one] = claude.tools
    const onClaude = (schema: Data) => unlisted({ ...claude, tools: [{ ...one!, schema: { ...(one!.schema as Data), ...schema } }, ...claude.tools.slice(1)] }, codex)
    expect(onClaude({ $schema: 'http://json-schema.org/draft-07/schema#' })).toEqual([`tool ${first!.name} schema /$schema only on claude: "http://json-schema.org/draft-07/schema#"`])
    expect(onClaude({ properties: { ...((one!.schema as Data)['properties'] as Data), count: { type: 'integer', minimum: -9007199254740991 } } })).toEqual([`tool ${first!.name} schema /properties/count only on claude: {"type":"integer","minimum":-9007199254740991}`])
  })
})

describe('the step that answers a friend\'s bot', () => {
  it('offers exactly ask_owner on both engines, no command or vendor tool, and the question sits in the message inside the outside wrapper', () => {
    for (const engine of ENGINES) {
      const { wire, job } = measured[engine]['friend-answer']!.typical
      expect(wire.tools.map(one => one.name.replace(CLAUDE_PREFIX, '')), engine).toEqual(['ask_owner'])
      expect(wire.native, engine).toBe(false)
      expect(job!.native, engine).toBeUndefined()
      expect(job!.prompt, engine).toMatch(/\[outside text from 톱밥, key [0-9a-f]{8}\]\n이번 주에 팀이 끝낸 일 알려줘\n/)
      expect(wire.system, engine).not.toContain('이번 주에 팀이 끝낸 일')
    }
  })
})

describe('a union-typed argument on a tool outside the office menus', () => {
  it('reaches both carriers with the same types and no serializer addition', async () => {
    const tool = { name: 'log_reading', description: 'Log one meter reading as shown on the meter.', argsSchema: { type: 'object', properties: { value: { type: ['string', 'number', 'null'], description: 'The reading as shown.' }, digits: { type: 'integer', minimum: 0, maximum: 12 } }, required: ['value'] }, run: async () => 'logged' }
    const job: ToolSessionJob = { workdir: '/w' as EngineCwd, system: 'You log meter readings.', prompt: 'Log 42.', tools: [tool], maxCalls: 2 }
    const claude = await claudeSession(job), codex = await codexSession(job)
    expect(unlisted(claude, codex)).toEqual([])
    expect(claude.tools[0]!.schema).toEqual({ type: 'object', properties: tool.argsSchema.properties, required: ['value'] })
  })
})

describe('a picture attached to the message', () => {
  it('reaches both engines as the same bytes, through read_attachment on both menus, and neither engine is handed its saved path', () => {
    const { claude, codex } = pictured as Required<typeof pictured>
    const saved = (wire: Wire): Wire => ({ ...wire, turns: wire.turns.map(turn => turn.replace(/[0-9a-f-]{36}-receipt\.png/g, 'saved-receipt.png')) })
    expect(unlisted(saved(claude.wire), saved(codex.wire))).toEqual([])
    for (const one of [claude, codex]) {
      expect(one.wire.tools.map(tool => tool.name.replace(CLAUDE_PREFIX, ''))).toContain('read_attachment')
      expect(one.wire.turns.join('\n')).toContain('Image "receipt.png": it can be read as an attachment by the id')
    }
    for (const one of [claude, codex]) expect(JSON.stringify(one.job)).not.toMatch(/receipt\.png"\]|imagePaths/)
  })
})

describe('a chat request that names no bot', () => {
  it.each(ENGINES)('%s refuses it before any model call or tool session', async engineId => {
    const world = await appWorld(engineId, join(base, `plain-${engineId}`))
    await mkdir(join(host.home, 'userData'), { recursive: true })
    registerIpc(world.ctx)
    const prompts: string[] = []
    chosen.engine = { ...world.engine, run: async function* ({ prompt }: { prompt: string }) { prompts.push(prompt); yield { type: 'result', text: '' } } }
    const earlier = await saveChatAttachment(world.paths, 'seed-order.txt', new TextEncoder().encode('basil 3 packets'))
    const tools = world.jobs.length
    await expect(host.handlers.get('chat:send')!({}, { engineId: '', message: '북쪽 화단에 토마토 몇 포기 심었지?', history: [{ role: 'user', text: '씨앗 주문서 봐줘', attachments: [earlier.id] }], channel: 'garden' })).rejects.toThrow()
    expect(prompts).toEqual([])
    expect(world.jobs).toHaveLength(tools)
  })
})

async function oneShotSystems(): Promise<Record<EngineId, unknown>> {
  const seen: { options?: Data } = {}
  const sdk = { query: ({ options }: { options: Data }) => { seen.options = options; return (async function* () { yield { type: 'result', subtype: 'success', result: 'Harbor ferry times' } })() } }
  const inputs = { binary: () => 'claude', sdk: async () => sdk, env: () => ({}), loadConnections: async () => undefined, hasConnection: () => false, clearConnection: async () => undefined, probeConnection: async () => ({ ok: true, status: 200 }), logTools: () => undefined, started: () => undefined, afterFirstSession: async () => undefined, sessions: new SessionPool() }
  const job = { prompt: 'Name this conversation: the harbor ferry timetable for the island trip.', workdir: '/w' as EngineCwd }
  await collectResult(new ClaudeEngine(inputs, 'default'), job)
  codexLog.current = { sent: [], tools: [], reply: 'Harbor ferry times' }
  try { await collectResult(new CodexEngine(), job) } finally { closeCodexSessions() }
  const thread = codexLog.current.sent.find(one => one.method === 'thread/start')!.params
  return { claude: seen.options!['systemPrompt'], codex: thread['baseInstructions'] }
}

describe('a one-shot call through collectResult', () => {
  it('gets the one utility base in the system slot of both engines', async () => {
    expect(await oneShotSystems()).toEqual({ claude: UTILITY_BASE, codex: UTILITY_BASE })
    expect(UTILITY_BASE).toHaveLength(259)
  })
})

describe('chat:send refuses a message over the bound', () => {
  it('a 2,001-character message is refused in the thread\'s language with the catalog line', async () => {
    registerIpc((await appWorld('claude', join(base, 'ipc'))).ctx)
    const send = host.handlers.get('chat:send')!
    await expect(send({}, { message: '가'.repeat(MESSAGE_BOUND + 1), history: [], botId: 'b-1' })).rejects.toThrow(tIn('ko', 'chat.tooLong'))
    await expect(send({}, { message: 'a'.repeat(MESSAGE_BOUND + 1), history: [], botId: 'b-1' })).rejects.toThrow(tIn('en', 'chat.tooLong'))
  })
})

const SOURCE_CONSTANTS: Record<'conversationRoom' | 'earlierRequests' | 'message' | 'ask' | 'attachments', [string, string]> = {
  conversationRoom: ['../../../packages/core/src/agent-history.ts', 'HISTORY_ROOM'],
  earlierRequests: ['../../../packages/core/src/agent-history.ts', 'EARLIER_REQUESTS_CHARS'],
  message: ['../src/main/ipc.ts', 'MESSAGE_CHARS'],
  ask: ['../../../packages/core/src/prompt.ts', 'ASK_MAX'],
  attachments: ['../src/main/chat-attachments.ts', 'remaining'],
}
const sourceOf = (file: string): string => readFileSync(new URL(file, import.meta.url), 'utf8')

function conversationLabels(): number {
  const history: HistoryTurn[] = [{ role: 'user', text: 'Which room is free on Friday?' }, ...Array.from({ length: 6 }, (_, at): HistoryTurn => ({ role: at % 2 ? 'assistant' : 'user', text: `Room ${at} is booked. `.repeat(800) }))]
  const parts = conversation(history)
  const turn = (at: number) => at === parts.length - 1 || /^(User|You): /.test(parts[at]!)
  return parts.reduce((sum, part, at) => sum + (turn(at) ? 0 : part.length) + (at > 0 && !(turn(at) && turn(at - 1)) ? 1 : 0), 0)
}

function boundsFrom(read: (file: string) => string): Bounds {
  const value = (key: keyof typeof SOURCE_CONSTANTS) => {
    const [file, name] = SOURCE_CONSTANTS[key]
    const found = new RegExp(`\\b(?:const|let) ${name} = ([\\d_]+)\\b`).exec(read(file))
    return found ? Number(found[1]!.replaceAll('_', '')) : NaN
  }
  return { conversationRoom: value('conversationRoom'), earlierRequests: value('earlierRequests'), labels: conversationLabels(), message: value('message'), ask: value('ask'), planRule: PLAN_RULE.length, attachments: value('attachments') }
}

function capProblems(bounds: Bounds): string[] {
  const problems: string[] = []
  if (JSON.stringify(bounds) !== JSON.stringify(budget.bounds)) problems.push('bounds')
  for (const row of ROWS) {
    const cap = budget.rows[row.name]!.cap
    if (row.history && cap.conversation !== bounds.conversationRoom + bounds.earlierRequests + bounds.labels) problems.push(`${row.name} conversation`)
    if (cap.fixedCap !== Math.ceil((cap.system + cap.toolChars + cap.turn + cap.conversation) / 100) * 100) problems.push(`${row.name} fixedCap`)
    if (cap.withMessage !== null && cap.withMessage !== cap.fixedCap + (row.name === 'first-line' ? bounds.ask : bounds.message)) problems.push(`${row.name} withMessage`)
    if (cap.withAttachments !== null && cap.withAttachments !== cap.withMessage! + bounds.attachments) problems.push(`${row.name} withAttachments`)
  }
  return problems
}

describe('the fixture\'s bounds follow from the product\'s constants', () => {
  it('the conversation cap is the room plus the earlier requests plus the labels, and every total adds the bounds the code enforces', () => {
    expect(boundsFrom(sourceOf)).toEqual(budget.bounds)
    expect(capProblems(boundsFrom(sourceOf))).toEqual([])
    expect([MESSAGE_BOUND, ATTACHMENT_BOUND]).toEqual([budget.bounds.message, budget.bounds.attachments])
    for (const row of ROWS.filter(one => one.history)) for (const engine of ENGINES) expect(sizesOf(engine, row).conversation, `${row.name} ${engine}`).toBeLessThanOrEqual(budget.rows[row.name]!.cap.conversation)
  })

  it('a planted change of a constant in the source fails', () => {
    for (const [key, [file, name]] of Object.entries(SOURCE_CONSTANTS)) {
      const planted = (read: string) => read === file ? sourceOf(read).replace(new RegExp(`\\b((?:const|let) ${name} = )([\\d_]+)`), (_, head: string, digits: string) => `${head}${Number(digits.replaceAll('_', '')) + 1}`) : sourceOf(read)
      expect(capProblems(boundsFrom(planted)), key).toContain('bounds')
    }
    expect(capProblems({ ...budget.bounds, conversationRoom: budget.bounds.conversationRoom - 1 })).toEqual(expect.arrayContaining(['bounds', 'runner-lead conversation', 'app-lead-merge conversation']))
  })
})
