import { mkdir, mkdtemp, readFile, readdir } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MockEngine, TEAM_ANSWER_MS, createBot, createTask, listTasks, updateTask, type AgentTool, type Engine, type EngineCwd, type ToolSessionJob, type VaultPaths } from 'core'
import { updateBot } from 'core/src/bots'

const fixture = vi.hoisted(() => {
  const slow: Record<string, number> = {}, log: string[] = []
  const world = { slow, log, mute: 0, handed: 0, firstMs: 0 }
  const step = async (name: string): Promise<void> => { if (slow[name]) await new Promise(done => setTimeout(done, slow[name])); log.push(name) }
  return { world, step }
})
type Data = Record<string, unknown>
vi.mock('electron', () => ({ app: { getPath: () => 'C:/home' } }))
vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))
vi.mock('../src/main/settings.js', () => ({ loadSettings: async () => ({}) }))
vi.mock('../src/main/brain-connections.js', () => ({ connectionFetch: vi.fn(), loadBrainConnections: () => fixture.step('connections'), hasBrainConnection: () => false, probeConnection: vi.fn(), clearBrainConnection: vi.fn(), brainConnection: () => null, codexProviderOverrides: () => [], connectionEnvironment: () => ({}) }))
vi.mock('../src/main/claude-runtime.js', () => ({ afterFirstClaudeSession: async () => undefined, claudeSessionStarted: () => {}, installedClaudeBinary: () => 'harbor-runtime', loadClaudeSdk: async () => ({}) }))
vi.mock('../src/main/engine-cloud.js', async original => ({ ...await original<typeof import('../src/main/engine-cloud.js')>(), codexBinary: () => 'harbor-runtime', withHelpersOnPath: () => ({ PATH: 'harbor-path' }) }))
vi.mock('../src/main/run-text.js', async original => ({ ...await original<typeof import('../src/main/run-text.js')>(), runText: async () => { await fixture.step('catalog'); return { code: 0, out: '[]' } } }))
vi.mock('../src/main/codex-tool-server.js', async original => ({ ...await original<typeof import('../src/main/codex-tool-server.js')>(), startToolServer: async () => { await fixture.step('tool-server'); return { url: 'http://127.0.0.1:1/mcp', token: 'harbor', setTools: () => {}, serve: () => {}, close: async () => {} } } }))
vi.mock('../src/main/codex-native.js', async original => ({ ...await original<typeof import('../src/main/codex-native.js')>(), appServer: () => (_options: unknown, notify: (method: string, params: Data) => void) => ({
  initialize: () => fixture.step('initialize'),
  shutdown: async () => {},
  send: async (method: string) => {
    if (method === 'thread/start') { await fixture.step('thread'); return { thread: { id: 't1' } } }
    if (method !== 'turn/start') return {}
    fixture.world.log.push('handed')
    if (++fixture.world.handed > fixture.world.mute) setTimeout(() => {
      notify('item/completed', { threadId: 't1', turnId: 'u1', item: { id: 'm1', type: 'agentMessage', text: '오전 아홉 시부터 문을 열어요.' } })
      notify('turn/completed', { threadId: 't1', turnId: 'u1', turn: { status: 'completed' } })
    }, fixture.world.firstMs)
    return { turn: { id: 'u1' } }
  },
}) }))
import { ClaudeEngine, type ClaudeInputs } from '../src/main/engine-claude.js'
import { SessionPool } from '../src/main/engine-claude-session.js'
import { CodexEngine, closeCodexSessions, forgetCodexCatalog } from '../src/main/engine-codex.js'
import { type TurnKit } from '../src/main/team-runner.js'
import { teamRunner } from './peer-room.js'
import { PART_WATCH_MS } from '../src/main/stall-watch.js'
import { fakeClock } from './helpers/fake-clock.js'

const world = fixture.world
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const ANSWER_MS = 120_000, WINDOW = Math.ceil(PART_WATCH_MS.start * ANSWER_MS / TEAM_ANSWER_MS), SLOW = WINDOW + 1_000
let pool: SessionPool

function claude(): Engine {
  const loop = {
    createSdkMcpServer: (options: unknown) => options,
    tool: (name: string, description: string, shape: unknown, handler: unknown) => ({ name, description, shape, handler }),
    query: (params: { prompt: AsyncIterable<unknown> }) => {
      async function* run(): AsyncGenerator<Data> {
        await fixture.step('session')
        yield { type: 'system', subtype: 'init', model: 'harbor-model' }
        const briefs = params.prompt[Symbol.asyncIterator]()
        while (!(await briefs.next()).done) {
          world.log.push('handed')
          if (++world.handed <= world.mute) await new Promise(() => {})
          await wait(world.firstMs)
          yield { type: 'result', subtype: 'success', result: '오전 아홉 시부터 문을 열어요.' }
        }
      }
      return Object.assign(run(), { interrupt: async () => undefined, supportedModels: async () => [] })
    },
  }
  pool = new SessionPool()
  const inputs: ClaudeInputs = {
    binary: () => 'harbor-runtime', sdk: async () => { await fixture.step('sdk'); return loop }, env: () => ({}), loadConnections: () => fixture.step('connections'),
    hasConnection: () => false, connection: () => null, fetch, clearConnection: async () => undefined, probeConnection: async () => ({ ok: true, status: 200 }), logTools: () => {}, started: () => {}, afterFirstSession: async () => undefined, sessions: pool,
  }
  return new ClaudeEngine(inputs, 'harbor')
}

const ADAPTERS = [
  { name: 'claude', files: ['apps/desktop/src/main/engine-claude.ts'], signal: 'apps/desktop/src/main/engine-claude-session.ts', handOff: /\.onStart\?\.\(\)[^\n]*\n\s*yield next\n/, make: claude, setup: ['connections', 'sdk', 'session'] },
  { name: 'codex', files: ['apps/desktop/src/main/engine-codex.ts'], signal: 'apps/desktop/src/main/codex-native.ts', handOff: /\.onStart\?\.\(\)\n\s*const started = await this\.rpc\.send\('turn\/start'/, make: () => new CodexEngine(), setup: ['connections', 'catalog', 'tool-server', 'initialize', 'thread'] },
] as const

beforeEach(() => {
  fakeClock()
  for (const name of Object.keys(world.slow)) delete world.slow[name]
  world.log.length = 0
  world.mute = 0; world.handed = 0; world.firstMs = WINDOW / 4
  forgetCodexCatalog()
  closeCodexSessions()
  pool?.closeAll()
})

type Run = NonNullable<Parameters<typeof teamRunner>[0]['run']>
const page = 'https://tide.example/harbor'

async function desk(tag: string, engine: Engine, chained = false) {
  const root = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(root, { recursive: true })
  const paths = { cache: join(await mkdtemp(join(root, `engram-dispatch-${tag}-`)), '.engram') } as unknown as VaultPaths
  for (const name of ['오픈어스', '하람', '이든']) await updateBot(paths, (await createBot(paths, { name })).id, name === '오픈어스' ? {} : { label: '팀원' })
  const created = await createTask(paths, '거문도 등대 개방 시간 알아봐줘', 'b1')
  await updateTask(paths, created.id, t => { t.state = 'running'; t.turns = 1 })
  let runs = 0
  const run: Run = async (deps, prompt, options = {}) => {
    if (/하람|이든/.test(options.persona?.who ?? '')) { await deps.tools.find(t => t.name === 'hand_back')!.run({ items: [{ text: '첫 배는 아침 일곱 시예요.', sources: [page] }], status: 'done' }, { task: '' }); return { answer: '', steps: [], fellBack: false } }
    runs++
    const job: ToolSessionJob = { workdir: 'C:/harbor' as EngineCwd, system: 'You look up opening hours.', prompt, tools: [], maxCalls: 3, ...(options.signal ? { signal: options.signal } : {}), onStart: () => { world.log.push('signal'); options.onStart?.() }, onToken: text => options.onToken?.(text), onUsage: tokens => options.onUsage?.(tokens) }
    const result = await engine.runTools!(job)
    if (result.error) throw new Error(result.error)
    await deps.tools.find(t => t.name === 'hand_back')!.run({ items: [{ text: result.answer, sources: [page] }], status: 'done' }, { task: '' })
    return { answer: '', steps: [], fellBack: false }
  }
  const team = teamRunner({ paths, askFor: () => undefined, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, run, answerMs: ANSWER_MS })
  const kit: TurnKit = { engine: {} as TurnKit['engine'], workdir: {} as TurnKit['workdir'], guided: false, said: () => '', toolsFor: async lane => [...team.tools(lane, kit, () => undefined)] as AgentTool[] }
  const reported: string[] = []
  team.reportTo(channel => { reported.push(channel) })
  const members = async () => (await listTasks(paths)).find(t => t.id === created.id)!.team?.members ?? []
  const at = Date.now()
  await team.tools('bot-b1', kit, () => undefined).find(t => t.name === 'assign')!.run({ ask: '거문도 등대', parts: [...(chained ? [{ who: '하람', brief: '하람: 거문도 가는 첫 배 시간' }] : []), { brief: '거문도 등대 개방 시간' }], ...(chained ? { then: { who: '이든', brief: '그 시간에 맞춰 하루 일정 짜기' } } : {}) }, { task: '' })
  await vi.waitFor(() => expect(reported.length).toBeGreaterThan(0))
  return { one: (await members()).find(m => m.role === 'helper')!, runs: () => runs, spent: Date.now() - at }
}

describe.each(ADAPTERS)('the $name adapter sends the dispatch signal only when the brief is handed to the model runtime', adapter => {
  it.each(adapter.setup)('setup step "%s" slower than the start window, then a first response on time: the watch is not armed during setup, and the attempt is neither never-started nor retried', async slowStep => {
    world.slow[slowStep] = SLOW
    const w = await desk(`${adapter.name}-slow`, adapter.make())
    expect(w.runs()).toBe(1)
    expect(w.one).toMatchObject({ state: 'done' })
    expect(w.one).not.toHaveProperty('attempts')
    expect(w.one).not.toHaveProperty('ended')
    expect(w.spent).toBeGreaterThanOrEqual(SLOW)
    expect(world.log.filter(entry => entry === 'signal')).toHaveLength(1)
    expect(world.log.slice(-2)).toEqual(['signal', 'handed'])
    expect([...world.log.slice(0, -2)].sort()).toEqual([...adapter.setup].sort())
  })

  it('every setup step slow at once: one signal, after the last setup step and as the brief is handed over', async () => {
    for (const name of adapter.setup) world.slow[name] = SLOW / adapter.setup.length + 500
    const w = await desk(`${adapter.name}-all`, adapter.make())
    expect(w.runs()).toBe(1)
    expect(w.one).toMatchObject({ state: 'done' })
    expect(w.one).not.toHaveProperty('attempts')
    expect(world.log.filter(entry => entry === 'signal')).toHaveLength(1)
    expect(world.log.slice(-2)).toEqual(['signal', 'handed'])
  })

  it('a model that never responds after dispatch is still ended as never-started one start window after the signal, and the brief runs once more', async () => {
    world.slow[adapter.setup[0]] = 1_000
    world.mute = 1
    const w = await desk(`${adapter.name}-mute`, adapter.make(), true)
    expect(w.runs()).toBe(2)
    expect(w.one).toMatchObject({ state: 'done', attempts: [{ by: '거문도 등대 개방 시간', ended: 'never-started' }] })
    expect(w.spent).toBeGreaterThanOrEqual(1_000 + Math.floor(WINDOW))
    expect(world.log.filter(entry => entry === 'signal')).toHaveLength(2)
    expect(world.log.filter(entry => entry === 'handed')).toHaveLength(2)
  })
})

it('the mock engine sends the dispatch signal after its scripted setup and before its scripted response delay', async () => {
  const engine = new MockEngine({ script: JSON.stringify({ part: [{ setup: SLOW }, { wait: 2_000, say: '오전 아홉 시부터 문을 열어요.' }] }) })
  const seen: [string, number][] = [], at = Date.now()
  const result = await engine.runTools!({ workdir: 'C:/harbor' as EngineCwd, system: '', prompt: '', tools: [], sessionKey: 'team-harbor', onStart: () => seen.push(['signal', Date.now() - at]), onToken: () => seen.push(['said', Date.now() - at]) })
  expect(result.answer).toBe('오전 아홉 시부터 문을 열어요.')
  expect(seen).toEqual([['signal', SLOW], ['said', SLOW + 2_000]])
})

describe('where the dispatch signal may be sent and what may arm the start watch', () => {
  const repo = fileURLToPath(new URL('../../../', import.meta.url))
  async function sources(dir: string): Promise<{ file: string; text: string }[]> {
    const out: { file: string; text: string }[] = []
    for (const entry of await readdir(join(repo, dir), { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) out.push(...await sources(path))
      else if (/\.tsx?$/.test(entry.name)) out.push({ file: relative(repo, join(repo, path)).replaceAll('\\', '/'), text: await readFile(join(repo, path), 'utf8') })
    }
    return out
  }
  const count = (text: string, pattern: RegExp): number => [...text.matchAll(pattern)].length
  const all = async () => [...await sources('apps/desktop/src/main'), ...await sources('packages/core/src')]

  it('only the module that hands the brief to the runtime calls the signal, once, directly before the hand-off; the adapter front that does the setup never touches it', async () => {
    const files = await all()
    const callers = files.filter(one => /\bonStart\?\.\(\)/.test(one.text)).map(one => one.file).sort()
    expect(callers).toEqual([...ADAPTERS.map(one => one.signal), 'packages/core/src/agent-session.ts', 'packages/core/src/engine/mock.ts'].sort())
    for (const adapter of ADAPTERS) {
      const signal = files.find(one => one.file === adapter.signal)!.text
      expect(count(signal, /\bonStart\b/g), adapter.signal).toBe(1)
      expect(signal, adapter.signal).toMatch(adapter.handOff)
      for (const front of adapter.files) expect(files.find(one => one.file === front)!.text, front).not.toMatch(/\bonStart\b/)
    }
    expect(count(files.find(one => one.file === 'packages/core/src/agent-session.ts')!.text, /\bonStart\b/g)).toBe(2)
    expect(files.find(one => one.file === 'packages/core/src/agent-session.ts')!.text).toContain('onStart: () => { working = Date.now(); options.onStart?.() },')
  })

  it('every engine that runs tool sessions is in the contract table above', async () => {
    const engines = (await all()).filter(one => /^\s*(?:async )?runTools\(job: ToolSessionJob\)/m.test(one.text)).map(one => one.file).sort()
    expect(engines).toEqual(ADAPTERS.flatMap(one => [...one.files]).sort())
  })

  it('the supervisor enters the start window from the dispatch signal and from nothing else', async () => {
    const files = await all()
    expect(files.filter(one => /\.dispatched\(\)/.test(one.text)).map(one => one.file)).toEqual(['apps/desktop/src/main/team-runner.ts'])
    const runner = files.find(one => one.file === 'apps/desktop/src/main/team-runner.ts')!.text
    expect(count(runner, /\.dispatched\(\)/g)).toBe(1)
    expect(runner).toContain('const sent = (): void => { watch.dispatched() }')
    expect([...runner.matchAll(/^.*\bsent(?:\(\)|,).*$/gm)].map(line => line[0].trim())).toEqual(['onStart: sent,', 'onStart: () => { sent(); begun() },'])
    expect(runner.slice(runner.indexOf('async function runOne('), runner.indexOf('const chained = '))).toContain('watch.dispatched()')
    expect(runner.slice(runner.indexOf('async function waitPeer('))).not.toMatch(/stallWatch|\.dispatched\(\)/)
    expect(files.filter(one => /stallWatch\(/.test(one.text)).map(one => one.file).sort()).toEqual(['apps/desktop/src/main/stall-watch.ts', 'apps/desktop/src/main/team-runner.ts'])
  })
})
