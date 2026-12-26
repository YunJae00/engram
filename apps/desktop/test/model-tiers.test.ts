import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as core from 'core'
import { MODEL_TIER, vaultPaths, type EngineCwd, type ToolSessionJob } from 'core'
import { SPEAK_RULE } from '../../../packages/core/src/prompt.js'

const fixture = vi.hoisted(() => ({
  query: vi.fn(), binary: vi.fn(), flog: vi.fn(), created: [] as string[], signedOut: [] as string[],
  settings: { defaultEngine: 'codex' as 'claude' | 'codex', aiSelections: { filing: { engine: 'codex', model: 'chosen' } } },
}))
vi.mock('electron', () => ({ app: { getPath: (name: string) => join('C:/home', name), isPackaged: false } }))
vi.mock('../src/main/flog.js', () => ({ flog: fixture.flog }))
vi.mock('../src/main/settings.js', () => ({ loadSettings: async () => structuredClone(fixture.settings) }))
vi.mock('../src/main/brain-connections.js', () => ({ connectionFetch: vi.fn(), loadBrainConnections: async () => ({}), hasBrainConnection: () => false, brainConnection: () => null, probeConnection: vi.fn(), clearBrainConnection: vi.fn(), connectionEnvironment: () => ({}) }))
vi.mock('../src/main/claude-runtime.js', () => ({ afterFirstClaudeSession: async () => undefined, claudeSessionStarted: () => {}, installedClaudeBinary: fixture.binary, loadClaudeSdk: async () => ({ query: fixture.query }) }))
vi.mock('../src/main/engine-cloud.js', async original => ({ ...await original<typeof import('../src/main/engine-cloud.js')>(), claudeBinary: fixture.binary }))
vi.mock('../src/main/setup-connection.js', () => ({ verifySetupConnection: async () => undefined }))
vi.mock('core', async original => ({ ...await original<typeof import('core')>(), createEngine: (id: string) => {
  fixture.created.push(id)
  return { id, detect: async () => ({ installed: true, loggedIn: !fixture.signedOut.includes(id) }), async *run() { yield { type: 'result', text: 'OK' } } }
} }))

import { chosenTier, claudeTiers, tierPurpose } from '../src/main/engine-claude.js'
import { trimSessions } from '../src/main/engine-sessions.js'
import { CODEX_TIER } from '../src/main/engine-codex.js'
import { sessionRules } from '../../../packages/core/test/rules.js'
import { claudeEngine, claudeInputs, closeClaudeSessions } from '../src/main/engine-cloud.js'
import { signatureOf } from '../src/main/engine-claude-session.js'
import { withModelCallContext } from '../src/main/model-call-metrics.js'
import { botNativeTools, commandSandbox, nativeDecision, type NativePolicy } from '../src/main/native-tools.js'
import { liveCap, workerPool } from '../src/main/worker-pool.js'
import { refreshEngines, resolveEngines } from '../src/main/vault.js'
import { checkAISelection } from '../src/main/check-ai.js'

const WORKDIR = 'C:/tmp' as EngineCwd
const source = (name: string): string => readFileSync(resolve(__dirname, '../src/main', name), 'utf8')
const tiers = (): { purpose: string; tier: string; model: string }[] => fixture.flog.mock.calls.filter(call => call[0] === 'model-tier').map(call => JSON.parse(call[1] as string))
const drain = async (events: AsyncIterable<unknown>): Promise<void> => { for await (const event of events) void event }

beforeEach(() => {
  vi.clearAllMocks(); fixture.created = []; fixture.signedOut = []; fixture.settings.defaultEngine = 'codex'
  vi.stubEnv('ENGRAM_CLAUDE_MODEL', ''); vi.stubEnv('ENGRAM_ENGINE', 'auto')
  fixture.binary.mockReturnValue('fixture-claude')
  fixture.query.mockImplementation(async function* () { yield { type: 'result', subtype: 'success', result: 'fixture answer' } })
})
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); closeClaudeSessions() })

describe('two tiers', () => {
  it('maps every role to the small tier except the build step, in one table for both vendors', () => {
    expect(MODEL_TIER).toEqual({ lead: 'small', teammate: 'small', helper: 'small', answer: 'small', chore: 'small', hands: 'small', build: 'big' })
  })

  it('each vendor maps exactly small and big to a model and an effort, and names no role', () => {
    expect(claudeTiers('0.3.272')).toEqual({ small: { model: 'claude-haiku-5-5', effort: 'none' }, big: { model: 'opus', effort: 'high' } })
    expect(claudeTiers('0.3.299').big.model).toBe('claude-opus-5-5')
    expect(CODEX_TIER).toEqual({ small: { model: 'gpt-6-luna', effort: 'low' }, big: { model: 'gpt-6.2-astra', effort: 'high' } })
    expect(Object.keys(claudeTiers()).sort()).toEqual(Object.keys(CODEX_TIER).sort())
    for (const file of ['engine-claude.ts', 'engine-codex.ts']) expect(source(file), file).not.toMatch(/MODEL_TIER|'(lead|teammate|helper|answer|chore|build)'/)
  })

  it('picks the small model when no tier is named, and the dev variable comes before every other Claude model', () => {
    expect(chosenTier()).toEqual(chosenTier('small'))
    expect(chosenTier('big', '0.3.299')).toEqual({ model: 'claude-opus-5-5', effort: 'high' })
    vi.stubEnv('ENGRAM_CLAUDE_MODEL', 'forced')
    expect([chosenTier('small').model, chosenTier('big').model]).toEqual(['forced', 'forced'])
  })

  it('runs a chosen model at the tier\'s effort and logs each call purpose with its tier and resolved model', async () => {
    const engine = claudeEngine('system')
    await drain(engine.run({ prompt: 'file this', workdir: WORKDIR, model: 'stored', tier: 'big' }))
    expect(fixture.query.mock.calls[0]![0].options).toMatchObject({ model: 'stored', effort: 'high' })
    await drain(engine.run({ prompt: 'file this', workdir: WORKDIR }))
    expect(fixture.query.mock.calls[1]![0].options).toMatchObject({ model: 'claude-haiku-5-5', thinking: { type: 'disabled' } })
    await tierPurpose.run('memory', () => drain(engine.run({ prompt: 'remember', workdir: WORKDIR })))
    await withModelCallContext({ channel: 'background', purpose: 'bot-title' }, () => drain(engine.run({ prompt: 'title', workdir: WORKDIR, effort: 'low' })))
    await withModelCallContext({ channel: 'background', purpose: 'memory-maintenance' }, () => drain(engine.run({ prompt: 'absorb', workdir: WORKDIR })))
    expect(tiers()).toEqual([
      { purpose: 'librarian', tier: 'big', model: 'stored' },
      { purpose: 'librarian', tier: 'small', model: 'claude-haiku-5-5' },
      { purpose: 'memory', tier: 'small', model: 'claude-haiku-5-5' },
      { purpose: 'title', tier: 'small', model: 'claude-haiku-5-5' },
      { purpose: 'librarian', tier: 'small', model: 'claude-haiku-5-5' },
    ])
    expect(source('ipc.ts')).toContain("tierPurpose.run('memory', () => rememberTurn(")
  })

  it('keeps the warm runtimes within the machine\'s live cap, with no voice lanes beside it', () => {
    const held = (claudeInputs.sessions as unknown as { table: { held: Map<string, unknown> } }).table.held
    const cap = liveCap(workerPool)
    for (let at = 0; at <= cap; at++) held.set(`p:room-${at}`, { busy: false, lastUsed: at, close: vi.fn() })
    trimSessions()
    expect([...held.keys()]).toEqual(Array.from({ length: cap }, (_, at) => `p:room-${at + 1}`))
    held.clear()
  })
})

describe('no host first line', () => {
  it('has no first-line module, safety line, fallback timer, quick call or quick voice', () => {
    for (const gone of ['first-line.ts', 'voice-line.ts', 'engine-claude-voice.ts']) expect(existsSync(resolve(__dirname, '../src/main', gone)), gone).toBe(false)
    for (const file of ['answer.ts', 'ipc.ts', 'index.ts', 'runner.ts', 'engine-claude.ts', 'engine-codex.ts', 'engine-codex-voice.ts', 'model-call-gate.ts']) expect(source(file), file).not.toMatch(/SAFETY_LINE|FALLBACK|first-line|warmQuick|\.quick\b|QUICK_BASE|hand_off|handsOff/)
    for (const name of ['QUICK_BASE', 'HAND_OFF_TOOL', 'decision', 'ESCALATE_TOOL']) expect(Object.keys(core), name).not.toContain(name)
    expect('quick' in claudeEngine('system')).toBe(false)
  })

  it('streams the lead\'s own words as they come: no token is held back for a line', () => {
    const answer = source('answer.ts'), ipc = source('ipc.ts')
    expect(answer).toContain('onToken?.(text)')
    expect(ipc).not.toMatch(/held/)
    expect(ipc).not.toMatch(/drop: true/)
  })
})

describe('in-app paths run on the stored engine', () => {
  it('builds background engines from the stored choice, and on the other signed-in vendor when the stored one is signed out', async () => {
    expect((await resolveEngines()).map(engine => engine.id)).toEqual(['codex'])
    const ctx = { engines: [] } as unknown as Parameters<typeof refreshEngines>[0]
    expect((await refreshEngines(ctx, true)).map(engine => engine.id)).toEqual(['codex'])
    expect((await refreshEngines(ctx, true)).map(engine => engine.id)).toEqual(['codex'])
    await checkAISelection()
    expect(new Set(fixture.created)).toEqual(new Set(['codex']))
    fixture.settings.defaultEngine = 'claude'; fixture.signedOut = ['claude']
    expect((await resolveEngines()).map(engine => engine.id)).toEqual(['codex'])
    fixture.signedOut = ['claude', 'codex']
    expect(await resolveEngines()).toEqual([])
  })

})

describe('Claude command sandbox', () => {
  let root: string, cwd: string
  const policy = (patch: Partial<NativePolicy>): NativePolicy => ({ cwd, roots: [cwd], privateDir: join(root, 'private'), commands: { allowed: false }, ...patch })
  beforeEach(async () => {
    await mkdir(resolve('tmp'), { recursive: true })
    root = await mkdtemp(resolve('tmp/model-tiers-'))
    cwd = join(root, '.engram', 'work', 'bot-1')
    await mkdir(cwd, { recursive: true })
  })
  afterEach(async () => { vi.unstubAllGlobals(); await rm(root, { recursive: true, force: true }) })

  it('is on for Claude on macOS without any switch, and off elsewhere', () => {
    const platform = (value: string) => vi.stubGlobal('process', Object.create(process, { platform: { value } }))
    platform('darwin')
    expect([commandSandbox('claude'), commandSandbox('codex'), commandSandbox('mock')]).toEqual(['sandboxed-ask', 'sandboxed', 'open'])
    vi.stubEnv('ENGRAM_CLAUDE_SANDBOX', '0')
    expect(commandSandbox('claude')).toBe('open')
    vi.stubEnv('ENGRAM_CLAUDE_SANDBOX', '')
    platform('win32')
    expect([commandSandbox('claude'), commandSandbox('codex')]).toEqual(['open', 'sandboxed'])
    expect(source('ipc.ts')).not.toMatch(/sandboxed: \w+\.id === 'codex'/)
  })

  it('runs sandboxed commands without a card and asks for every command that leaves the sandbox', async () => {
    const ask = vi.fn(async () => 'approve' as const)
    expect((await nativeDecision(policy({ mode: 'auto', sandboxed: true, ask }), 'Bash', { command: 'ls' })).behavior).toBe('allow')
    expect(ask).not.toHaveBeenCalled()
    expect((await nativeDecision(policy({ mode: 'auto', sandboxed: true, ask }), 'Bash', { command: 'curl example.com', dangerouslyDisableSandbox: true })).behavior).toBe('allow')
    expect(ask).toHaveBeenCalledOnce()
    expect(ask.mock.calls[0]![0].words).toBe('Run this command outside the sandbox?\ncurl example.com')
    const granted = policy({ mode: 'once', sandboxed: true, commands: { allowed: true }, ask: vi.fn(async () => 'deny' as const) })
    expect((await nativeDecision(granted, 'Bash', { command: 'curl example.com', dangerouslyDisableSandbox: true })).behavior).toBe('deny')
    expect(granted.ask).toHaveBeenCalledOnce()
    expect((await nativeDecision(policy({ mode: 'auto', sandboxed: true }), 'Bash', { command: 'rm -rf /', dangerouslyDisableSandbox: true })).behavior).toBe('deny')
  })

  it('confines the session: no network, private folder unreadable, writes only in the task folder', async () => {
    const paths = vaultPaths(root)
    const options = { paths, channel: 'bot-1', home: [join('C:/home', 'documents')], cwd: join(paths.cache, 'work', 'bot-1'), mode: 'auto' as const, onStep: () => undefined, audit: () => undefined }
    await mkdir(options.cwd, { recursive: true })
    const boxed = await botNativeTools({ ...options, commands: 'sandboxed-ask' }), open = await botNativeTools({ ...options, commands: 'open' })
    expect([boxed.commands, open.commands, (await botNativeTools({ ...options, commands: 'sandboxed' })).commands]).toEqual(['sandboxed-ask', 'open', 'sandboxed'])
    expect(boxed.sandbox).toMatchObject({ enabled: true, failIfUnavailable: true, autoAllowBashIfSandboxed: true, network: { allowedDomains: [], strictAllowlist: true }, filesystem: { denyRead: [paths.privateDir] } })
    expect((boxed.sandbox!['filesystem'] as { denyWrite: string[] }).denyWrite).not.toContain(boxed.cwd)
    expect('sandbox' in open).toBe(false)
    const job = (native: typeof boxed): ToolSessionJob => ({ system: 'Rules. Commands are not sandboxed: use only the files and network access needed for this request.', prompt: 'go', tools: [], workdir: WORKDIR, native })
    expect(signatureOf(job(boxed))).not.toBe(signatureOf(job(open)))
    const flags = (native: typeof boxed) => ({ desktop: false, native })
    const rules = (native: typeof boxed): string => sessionRules(flags(native))
    expect(rules(boxed)).toContain('Commands run sandboxed to that folder with no network.')
    expect(rules(boxed)).toBe(rules({ ...boxed, commands: 'sandboxed' }))
    expect(rules(boxed)).not.toContain('Commands are not sandboxed')
    expect(rules(open)).toContain('Commands are not sandboxed: touch only what this request needs.')
    expect(source('engine-claude.ts')).not.toMatch(/system\.replace\(/)
    expect(source('engine-claude-session.ts')).toContain("'sandbox' in job.native ? { sandbox: job.native.sandbox }")
  })
})

describe('stack-5: low effort stays on the turns it was given to', () => {
  it('no chat turn is low effort, the result step from hand-backs is a lead step like any other, and no desk turn sets its own model or effort', () => {
    const ipc = source('ipc.ts')
    expect(ipc).not.toMatch(/reportTurn \? \{ role:/)
    expect(ipc).not.toMatch(/light: true/)
    expect(readFileSync(new URL('../src/main/answer.ts', import.meta.url), 'utf8')).not.toMatch(/modelHint|light: true|deskKind|deskLane/)
    expect(ipc).not.toContain('koreanLead(')
    expect(ipc.slice(ipc.indexOf('const ran = await answer({'), ipc.indexOf('afterAnswer = async () => {')).match(/result\.answer = \w+/g)).toBeNull()
    expect(sessionRules({ desktop: false })).toContain(SPEAK_RULE)
  })
})

describe('s1a: the team lane\'s model does the team\'s work', () => {
  const ipc = source('ipc.ts')
  const chat = ipc.slice(ipc.indexOf('async function handleChatSend('), ipc.indexOf('afterAnswer = async () => {'))
  const imported = ipc.slice(0, ipc.indexOf('\nconst '))
  it('the host runs no team tool and writes no team answer from a chat message', () => {
    expect(chat.length).toBeGreaterThan(1000)
    for (const host of [/tool\.name === direct\.tool/, /const (direct|handed|summing) =/, /companyStatus\(/, /dutyList\(/, /teamSummary\(/, /aboutEmployee\(/, /removeScheduled\(/]) expect(chat, String(host)).not.toMatch(host)
    for (const name of ['answersItself', 'plainHandoff', 'plainSplit', 'plainChange', 'plainHire', 'aboutEmployee', 'dutyList', 'dutyToCancel', 'isDutyListAsk', 'isStatusAsk', 'teamSummary', 'plainSchedule', 'SUMMARY_WRITER_MS', 'companyStatus,']) expect(imported, name).not.toContain(name)
    expect(ipc.match(/removeScheduled\(/g)).toEqual(['removeScheduled('])
    expect(ipc).toContain('remove: (id) => removeScheduled(paths, id),')
  })
  it('no wording picks a lane: every chat turn of a bot gets the whole menu, team tools included, and the live team comes in the turn context', () => {
    expect(chat).not.toMatch(/takesCompanyLane|COMPANY_LANE_TOOLS|companyNote|lastReplyOf/)
    expect(chat).toContain("audit, primary: bot.primary === true, named, said: [withAttached(request.message, request.attachments), ...attachments.codes].join('\\n'), ...(quoted ? { re: quoted.text } : {}) }))\n")
    expect(source('answer.ts')).toContain('const jobs = await listTasks(paths)\n')
    expect(source('answer.ts')).toContain('const roster = [await teamContext(paths, botId, jobs, true, members), ')
    expect(source('tool-kit.ts')).toContain('team: bot ? [scheduleTool(bot.schedule), teamTool(paths, (created, removed) => { bot.changed(created); if (removed.length) void inputs.team?.runner.gone(removed).catch((error: unknown) => inputs.log(\'team\', error)) }, bot.picture), roomTool(paths, bot.here, bot.rooms)] : [],')
  })
  it('the tier is set by the step, never its words: the report turn is a lead step on the small tier for every bot alike, and no turn gets a model or effort of its own', () => {
    expect(ipc).not.toMatch(/role: 'build'|tier: 'big'/)
    expect(source('answer.ts')).toContain("{ internal: true, role: 'build', language: spokenIn(world.history, message), tools, ")
    expect(readFileSync(new URL('../src/main/answer.ts', import.meta.url), 'utf8')).not.toMatch(/modelHint|light: true|deskKind|deskLane/)
    expect(chat).toContain("const reportTurn = turn?.report === true && !guided && !recovery && !savedRoutine && !attachments.paths.length\n")
    expect(chat).not.toMatch(/bot\.label\)|chief/)
  })
})
