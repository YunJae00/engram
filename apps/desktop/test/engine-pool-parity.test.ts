import { readFile } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EngineCwd, ToolSessionJob } from 'core'

vi.mock('electron', () => ({ app: { getPath: () => `${process.cwd()}/tmp/engine-pool-parity-missing`, isPackaged: false }, net: {}, safeStorage: {} }))
vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))
vi.mock('../src/main/account-profiles.js', () => ({ activeAccountProfile: () => 'p', accountEnvironment: () => ({}) }))
vi.mock('../src/main/brain-connections.js', () => ({ connectionFetch: vi.fn(), brainConnection: () => null, loadBrainConnections: async () => ({}), hasBrainConnection: () => false, probeConnection: vi.fn(), clearBrainConnection: vi.fn(), connectionEnvironment: () => ({}) }))
vi.mock('../src/main/claude-runtime.js', () => ({ afterFirstClaudeSession: async () => undefined, claudeSessionStarted: () => {}, installedClaudeBinary: () => 'claude', loadClaudeSdk: async () => ({}) }))

const { claudeInputs, closeClaudeSessions, closeEngineSession } = await import('../src/main/engine-cloud.js')
const { closeCodexSessions, runCodexNative } = await import('../src/main/codex-native.js')
const { sweepSessions, trimSessions } = await import('../src/main/engine-sessions.js')
const { liveCap, workerPool } = await import('../src/main/worker-pool.js')
const { fakeClockEach } = await import('./helpers/fake-clock.js')
type CodexRpcFactory = import('../src/main/codex-native.js').CodexRpcFactory
type SessionSdk = import('../src/main/engine-claude-session.js').SessionSdk
fakeClockEach()

const ENGINES = ['apps/desktop/src/main/engine-claude.ts', 'apps/desktop/src/main/engine-codex.ts']
const method = (text: string, head: RegExp): string => { const at = text.search(head); const next = text.slice(at + 1).search(/\n {2}(?:async \*?)?[a-zA-Z]+\(/); return text.slice(at, next < 0 ? undefined : at + 1 + next) }

it('every vendor takes its turns through the same worker pool, so the same team runs the same number of bots side by side on Claude and on Codex', async () => {
  for (const file of ENGINES) {
    const text = await readFile(file, 'utf8')
    for (const head of [/\n {2}async runTools\(job: ToolSessionJob\)/, /\n {2}async \*run\(job: EngineJobInput\)/]) {
      const body = method(text, head)
      expect(body, `${file} ${head}`).toContain('await workerPool.lease(job.signal)')
      expect(body, `${file} ${head}`).toContain('lease.end()')
    }
  }
  const codex = await readFile(ENGINES[1]!, 'utf8')
  expect(method(codex, /\n {2}async runTools\(job: ToolSessionJob\)/)).toContain('job = slotted(job, lease)')
})

interface Turn { key: string; prompt: string; system?: string; hold?: Promise<void> }
interface Adapter { run(turn: Turn): Promise<string>; opened(): number; alive(): number; closeAll(): void }

const holds = new Map<string, Promise<void>>()
const held = (prompt: string): Promise<void> => holds.get(prompt) ?? Promise.resolve()

function claude(): Adapter {
  let opened = 0, ended = 0
  const sdk: SessionSdk = {
    createSdkMcpServer: options => options,
    tool: (name, description, shape, handler) => ({ name, description, shape, handler }),
    query: ({ prompt }) => {
      opened++
      async function* run(): AsyncGenerator<{ type: string; [key: string]: unknown }> {
        try {
          await held('opening')
          for await (const message of prompt) {
            await held(message.message.content)
            yield { type: 'result', subtype: 'success', result: `answered ${message.message.content}` }
          }
        } finally { ended++ }
      }
      return Object.assign(run(), { interrupt: async () => undefined, supportedModels: async () => [] })
    },
  }
  const job = (turn: Turn): ToolSessionJob => ({ workdir: '/harbor' as EngineCwd, system: turn.system ?? 'harbor rules', prompt: turn.prompt, tools: [], maxCalls: 4, sessionKey: `p:${turn.key}` })
  return {
    run: async turn => (await claudeInputs.sessions.run(job(turn), { sdk, binary: 'claude', workdir: '/harbor', model: 'fixture' })).answer,
    opened: () => opened,
    alive: () => opened - ended,
    closeAll: closeClaudeSessions,
  }
}

function codex(): Adapter {
  let opened = 0, ended = 0
  const rpc: CodexRpcFactory = (_options, notify) => {
    opened++
    let turns = 0, shut = false
    return {
      initialize: () => held('opening'),
      shutdown: async () => { if (!shut) { shut = true; ended++ } },
      send: async (name, params) => {
        if (name === 'thread/start') return { thread: { id: 'thread' } }
        if (name !== 'turn/start') return {}
        const turnId = `turn-${++turns}`, words = String((params['input'] as { text: string }[])[0]!.text).split('\n\n').at(-1)!
        setTimeout(() => void held(words).then(() => {
          notify('item/completed', { threadId: 'thread', turnId, item: { id: 'm', type: 'agentMessage', text: `answered ${words}` } })
          notify('turn/completed', { threadId: 'thread', turnId, turn: { status: 'completed' } })
        }), 0)
        return { turn: { id: turnId } }
      },
    }
  }
  return {
    run: async turn => (await runCodexNative({ workdir: '/harbor' as EngineCwd, system: 'system', prompt: turn.prompt, tools: [], maxCalls: 4, sessionKey: `p:${turn.key}` }, { rpc, env: {}, config: [], instructions: turn.system ?? 'harbor rules', serve: () => undefined })).answer,
    opened: () => opened,
    alive: () => opened - ended,
    closeAll: closeCodexSessions,
  }
}

const gate = (prompt: string): () => void => {
  let open = () => {}
  holds.set(prompt, new Promise<void>(go => { open = go }))
  return open
}

describe.each([['Claude', claude], ['Codex', codex]] as const)('one session table on %s', (_name, make) => {
  let adapter: Adapter
  afterEach(() => { adapter.closeAll(); holds.clear() })

  it('a second turn for a key that is still working gets a session of its own, and the working turn keeps running to its answer', async () => {
    adapter = make()
    const release = gate('Count the crates on pier 2')
    const first = adapter.run({ key: 'dock', prompt: 'Count the crates on pier 2' })
    await vi.waitFor(() => expect(adapter.opened()).toBe(1))
    expect(await adapter.run({ key: 'dock', prompt: 'When does the ferry leave?' })).toBe('answered When does the ferry leave?')
    expect(adapter.opened()).toBe(2)
    await vi.waitFor(() => expect(adapter.alive()).toBe(1))
    release()
    expect(await first).toBe('answered Count the crates on pier 2')
    expect(await adapter.run({ key: 'dock', prompt: 'And pier 3?' })).toBe('answered And pier 3?')
    expect(adapter.opened()).toBe(2)
  })

  it('new rules for a key replace its session', async () => {
    adapter = make()
    await adapter.run({ key: 'dock', prompt: 'Which pier?' })
    await adapter.run({ key: 'dock', prompt: 'Which pier now?', system: 'warehouse rules' })
    expect(adapter.opened()).toBe(2)
    await vi.waitFor(() => expect(adapter.alive()).toBe(1))
  })

  it('busy and idle sessions together stay within the live cap, idle ones close least recently used first, and a working one is never closed', async () => {
    adapter = make()
    const cap = liveCap(workerPool)
    const release = gate('Hold the oldest line')
    const working = adapter.run({ key: 'busy', prompt: 'Hold the oldest line' })
    for (let room = 0; room < cap + 2; room++) {
      vi.setSystemTime(Date.now() + 1_000)
      await adapter.run({ key: `room-${room}`, prompt: `Weather in room ${room}?` })
    }
    sweepSessions()
    await vi.waitFor(() => expect(adapter.alive()).toBe(cap))
    expect(await adapter.run({ key: `room-${cap + 1}`, prompt: 'Still there?' })).toBe('answered Still there?')
    expect(await adapter.run({ key: 'room-0', prompt: 'Back again?' })).toBe('answered Back again?')
    expect(adapter.opened()).toBe(cap + 4)
    release()
    expect(await working).toBe('answered Hold the oldest line')
  })

  it('a low-memory trim while two sessions are still opening leaves both open for their turns, and closes the idle one once the turns are done', async () => {
    adapter = make()
    const open = gate('opening')
    const north = adapter.run({ key: 'north', prompt: 'Wind at the north pier?' })
    const south = adapter.run({ key: 'south', prompt: 'Wind at the south pier?' })
    await vi.waitFor(() => expect(adapter.opened()).toBe(2))
    trimSessions(1)
    open()
    expect(await north).toBe('answered Wind at the north pier?')
    expect(await south).toBe('answered Wind at the south pier?')
    expect(adapter.alive()).toBe(2)
    trimSessions(1)
    await vi.waitFor(() => expect(adapter.alive()).toBe(1))
  })

  it('an idle session past its lifetime is closed by the sweep timer with no new call', async () => {
    adapter = make()
    await adapter.run({ key: 'dock', prompt: 'Which pier?' })
    expect(adapter.alive()).toBe(1)
    vi.setSystemTime(Date.now() + 61 * 60_000)
    sweepSessions()
    await vi.waitFor(() => expect(adapter.alive()).toBe(0))
  })

  it('closing a part\'s session by its key closes it on whichever engine holds it', async () => {
    adapter = make()
    await adapter.run({ key: 'team-x-m1', prompt: 'Which pier?' })
    await adapter.run({ key: 'team-x-m2', prompt: 'Which gate?' })
    closeEngineSession('team-x-m1')
    await vi.waitFor(() => expect(adapter.alive()).toBe(1))
    await adapter.run({ key: 'team-x-m2', prompt: 'And the time?' })
    expect(adapter.opened()).toBe(2)
  })
})
