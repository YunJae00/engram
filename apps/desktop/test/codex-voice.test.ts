import { afterEach, expect, it, vi } from 'vitest'
import { UTILITY_BASE } from 'core'
import { CodexVoice, VoiceLost } from '../src/main/engine-codex-voice.js'
import { countLive, trimSessions } from '../src/main/engine-sessions.js'
import type { CodexRpcFactory } from '../src/main/codex-native.js'
import { fakeClockEach } from './helpers/fake-clock.js'
fakeClockEach()

type Data = Record<string, unknown>
type Sent = { method: string; params: Data }
type Reply = (turn: { threadId: string; turnId: string; words: string; notify(method: string, params: Data): void }) => void

function runtime(reply: Reply, options: { initialize?: () => Promise<void>; threadStart?: () => Promise<void> } = {}) {
  const sent: Sent[] = []
  let threads = 0, turns = 0, ended: ((error: Error) => void) | undefined, request: ((method: string, params: Data) => Promise<unknown>) | undefined
  const shutdown = vi.fn(async () => {})
  const rpc: CodexRpcFactory = (_options, notify, ask, end) => {
    ended = end
    request = ask
    return {
      initialize: options.initialize ?? (async () => {}),
      shutdown,
      send: async (method, params) => {
        sent.push({ method, params })
        if (method === 'thread/start') { await options.threadStart?.(); return { thread: { id: `thread-${++threads}` } } }
        if (method === 'turn/start') {
          const turnId = `turn-${++turns}`, threadId = String(params['threadId'])
          const words = String((params['input'] as Data[])[0]!['text'])
          setTimeout(() => reply({ threadId, turnId, words, notify: (m, p) => notify(m, { threadId, turnId, ...p }) }), 0)
          return { turn: { id: turnId } }
        }
        return {}
      },
    }
  }
  return { rpc, sent, shutdown, crash: (error: Error) => ended?.(error), request: (method: string, params: Data) => request!(method, params) }
}
const says = (text: string): Reply => ({ notify }) => {
  notify('item/agentMessage/delta', { delta: text })
  notify('item/completed', { item: { type: 'agentMessage', text } })
  notify('turn/completed', { turn: { status: 'completed' } })
}
const echo: Reply = turn => says(`heard: ${turn.words}`)(turn)
const spec = (rpc: CodexRpcFactory) => ({ rpc, env: {}, config: [], cwd: '/work' })
const tick = () => new Promise(resolve => setTimeout(resolve, 0))

let voice: CodexVoice | undefined
afterEach(() => { voice?.close(); voice = undefined; vi.useRealTimers() })

it('opens a new thread for every ask with one more opened ahead, so no ask ever sees an earlier one', async () => {
  const server = runtime(echo)
  voice = new CodexVoice(spec(server.rpc))
  await tick()
  expect(server.sent.map(one => one.method)).toEqual(['thread/start'])
  expect(await voice.ask('ferry timetable for Saturday')).toEqual({ text: 'heard: ferry timetable for Saturday' })
  expect(await voice.ask('warehouse key rules')).toEqual({ text: 'heard: warehouse key rules' })
  const started = server.sent.filter(one => one.method === 'turn/start').map(one => one.params['threadId'])
  expect(started).toEqual(['thread-1', 'thread-2'])
  expect(server.sent.filter(one => one.method === 'thread/start')).toHaveLength(3)
})

it('replaces the coding base prompt with the utility base for every one-shot, and keeps the runtime read-only', async () => {
  const server = runtime(echo)
  voice = new CodexVoice(spec(server.rpc))
  await voice.ask('lighthouse hours', { effort: 'low', model: 'picked', outputSchema: { type: 'object' } })
  const thread = server.sent.find(one => one.method === 'thread/start')!.params, turn = server.sent.find(one => one.method === 'turn/start')!.params
  expect(thread).toEqual({ cwd: '/work', approvalPolicy: 'never', sandbox: 'read-only', ephemeral: true, baseInstructions: UTILITY_BASE })
  expect(thread).not.toHaveProperty('developerInstructions')
  expect(turn).toMatchObject({ approvalPolicy: 'never', sandboxPolicy: { type: 'readOnly' }, effort: 'low', model: 'picked', outputSchema: { type: 'object' } })
  expect(turn['input']).toEqual([{ type: 'text', text: 'lighthouse hours', text_elements: [] }])
  expect(await server.request('item/commandExecution/requestApproval', { threadId: 'thread-1' })).toEqual({ decision: 'decline' })
})

it('runs asks made at the same time on their own threads and tells their answers apart', async () => {
  const server = runtime(turn => setTimeout(() => echo(turn), turn.words === 'slow' ? 20 : 0))
  voice = new CodexVoice(spec(server.rpc))
  const [slow, fast] = await Promise.all([voice.ask('slow'), voice.ask('fast')])
  expect([slow.text, fast.text]).toEqual(['heard: slow', 'heard: fast'])
})

it('streams text as it comes and accepts events that arrive before the start reply', async () => {
  const server = runtime(says('Tide tables are up.'))
  voice = new CodexVoice(spec(server.rpc))
  const seen: string[] = []
  expect(await voice.ask('tides', { onText: delta => seen.push(delta) })).toEqual({ text: 'Tide tables are up.' })
  expect(seen).toEqual(['Tide tables are up.'])
})

it('has no hand-off voice: the answer is the text as written, a structured answer only when the caller gives a schema', async () => {
  const decided = JSON.stringify({ text: 'Pier 3.', hand_off: { brief: 'pier' } })
  const server = runtime(says(decided))
  voice = new CodexVoice(spec(server.rpc))
  expect(await voice.ask('pier number')).toEqual({ text: decided })
  expect(server.sent.find(one => one.method === 'turn/start')!.params).not.toHaveProperty('outputSchema')
  expect(server.sent.filter(one => one.method === 'turn/interrupt')).toEqual([])
})

it('streams the whole answer of a plain ask to the caller, with no hand-off call to wait for', async () => {
  const server = runtime(says('The allotment plots open on 1 March.'))
  voice = new CodexVoice(spec(server.rpc))
  const seen: string[] = []
  expect(await voice.ask('when do the allotment plots open', { onText: delta => seen.push(delta) })).toEqual({ text: 'The allotment plots open on 1 March.' })
  expect(seen.join('')).toBe('The allotment plots open on 1 March.')
})

it('takes a preamble as plain text where nothing can be handed off', async () => {
  const server = runtime(({ notify }) => {
    notify('item/completed', { item: { type: 'agentMessage', phase: 'commentary', text: 'Looking.' } })
    notify('item/completed', { item: { type: 'agentMessage', phase: 'final_answer', text: 'Gate 4.' } })
    notify('turn/completed', { turn: { status: 'completed' } })
  })
  voice = new CodexVoice(spec(server.rpc))
  expect(await voice.ask('which gate')).toEqual({ text: 'Gate 4.' })
})

it('times out or stops one ask by interrupting its turn, and keeps the voice for the next', async () => {
  const server = runtime(turn => { if (turn.words !== 'never') echo(turn) })
  voice = new CodexVoice(spec(server.rpc))
  await expect(voice.ask('never', { timeoutMs: 20 })).rejects.toThrow('too long')
  expect(server.sent.filter(one => one.method === 'turn/interrupt')).toHaveLength(1)
  const stop = new AbortController()
  const stopped = voice.ask('never', { signal: stop.signal })
  await tick(); await tick()
  stop.abort()
  await expect(stopped).rejects.toThrow('canceled')
  expect(server.sent.filter(one => one.method === 'turn/interrupt')).toHaveLength(2)
  expect(await voice.ask('again')).toEqual({ text: 'heard: again' })
  expect(voice.closed).toBe(false)
})

it('marks an ask that had said nothing when the runtime died, so it can be sent again, and fails one that had', async () => {
  const server = runtime(({ words, notify }) => { if (words === 'half') notify('item/agentMessage/delta', { delta: 'The bus' }) })
  voice = new CodexVoice(spec(server.rpc))
  const quiet = voice.ask('quiet'), half = voice.ask('half')
  await tick(); await tick(); await tick()
  server.crash(new Error('runtime exited'))
  await expect(quiet).rejects.toBeInstanceOf(VoiceLost)
  await expect(half).rejects.not.toBeInstanceOf(VoiceLost)
  expect(voice.closed).toBe(true)
  await expect(voice.ask('later')).rejects.toBeInstanceOf(VoiceLost)
})

it('fails an ask made while the runtime cannot start without starting a late turn', async () => {
  const server = runtime(echo, { initialize: async () => { throw new Error('no runtime') } })
  voice = new CodexVoice(spec(server.rpc))
  await expect(voice.ask('hello', { timeoutMs: 1000 })).rejects.toBeInstanceOf(VoiceLost)
  expect(voice.closed).toBe(true)
  expect(server.sent.map(one => one.method)).not.toContain('turn/start')
})

it('closes after an hour without asks', async () => {
  vi.useFakeTimers()
  const server = runtime(echo)
  voice = new CodexVoice(spec(server.rpc))
  await vi.advanceTimersByTimeAsync(60 * 60_000 + 1)
  expect(voice.closed).toBe(true)
  expect(server.shutdown).toHaveBeenCalledOnce()
})

it('counts an ask as busy from the moment it is made, so a low-memory trim cannot close the voice while its thread is still opening', async () => {
  let open!: () => void
  const opening = new Promise<void>(resolve => { open = resolve })
  const server = runtime(says('the archive closes at six'), { threadStart: () => opening })
  const live = voice = new CodexVoice(spec(server.rpc))
  countLive(() => live.closed ? [] : [{ process: live, close: () => live.close() }])
  expect(live.busy).toBe(false)
  const answer = live.ask('when does the archive close')
  expect(live.busy).toBe(true)
  trimSessions(0)
  await tick()
  expect(live.closed).toBe(false)
  open()
  expect(await answer).toEqual({ text: 'the archive closes at six' })
  expect(live.busy).toBe(false)
  trimSessions(0)
  expect(live.closed).toBe(true)
})

it('counts an ask as idle again once its thread fails to open or it is stopped before it starts', async () => {
  let fail!: (error: Error) => void
  const opening = new Promise<void>((_resolve, reject) => { fail = reject })
  const server = runtime(echo, { threadStart: () => opening })
  voice = new CodexVoice(spec(server.rpc))
  const failed = voice.ask('list the parcel lockers').catch((error: Error) => error)
  const stopper = new AbortController()
  const stopped = voice.ask('count the parcel lockers', { signal: stopper.signal }).catch((error: Error) => error)
  stopper.abort()
  expect((await stopped).message).toBe('canceled')
  expect(voice.busy).toBe(true)
  fail(new Error('no thread'))
  expect((await failed).message).toBe('no thread')
  expect(voice.busy).toBe(false)
  expect(voice.closed).toBe(false)
})
