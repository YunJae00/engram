import { expect, it, vi } from 'vitest'
import type { NativeTools, ToolSessionJob } from 'core'
const state = vi.hoisted(() => ({ log: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => 'C:/home' } }))
vi.mock('../src/main/flog.js', () => ({ flog: state.log }))
import { logSessionTools } from '../src/main/session-diagnostics.js'
import { closeCodexSessions, runCodexNative, type CodexRpcFactory } from '../src/main/codex-native.js'
import { SessionPool, type SessionSdk } from '../src/main/engine-claude-session.js'

type Data = Record<string, unknown>
const sessionLines = () => state.log.mock.calls.filter(([tag]) => tag === 'session-tools').map(([, line]) => JSON.parse(line as string) as Data).filter(line => !('maxCallInput' in line))

it('logs the actual session menu and its sizes without prompt contents or any second-model field', () => {
  const tools = [
    { name: 'page_steps', description: 'Make moves on the open timetable page.', argsSchema: { type: 'object', properties: { steps: { type: 'array' } } } },
    { name: 'app_set', description: 'Put text into a notes app field.', argsSchema: { type: 'object' } },
  ]
  logSessionTools('codex', { tools, prompt: 'private prompt', system: 'private system' } as unknown as ToolSessionJob)
  const result = JSON.parse(state.log.mock.calls.at(-1)![1])
  expect(result).toEqual({
    engine: 'codex', tools: ['page_steps', 'app_set'], toolCount: 2, promptChars: 'private prompt'.length + 'private system'.length,
    systemChars: 'private system'.length,
    toolChars: tools.reduce((sum, one) => sum + one.name.length + one.description.length + JSON.stringify(one.argsSchema).length, 0),
    toolDescChars: [38, 32],
  })
  expect(result.toolChars).toBe(10 + 38 + 57 + 7 + 32 + 17)
  expect(JSON.stringify(result)).not.toContain('private')
})

it('a ChatGPT session logs the whole input of its first model call once, cached tokens included, and never again on later calls or turns', async () => {
  state.log.mockClear()
  const usage = [
    { last: { inputTokens: 9_412, cachedInputTokens: 6_144, outputTokens: 37 }, total: { inputTokens: 9_412, cachedInputTokens: 6_144, outputTokens: 37, totalTokens: 9_449 } },
    { last: { inputTokens: 9_870, cachedInputTokens: 9_400, outputTokens: 12 }, total: { inputTokens: 19_282, cachedInputTokens: 15_544, outputTokens: 49, totalTokens: 19_331 } },
  ]
  const rpc: CodexRpcFactory = (_options, notify) => {
    let turns = 0
    return {
      initialize: async () => {},
      shutdown: async () => {},
      send: async method => {
        if (method === 'thread/start') return { thread: { id: 't1' } }
        if (method !== 'turn/start') return {}
        const turnId = `u${++turns}`
        setTimeout(() => {
          for (const tokenUsage of usage) notify('thread/tokenUsage/updated', { threadId: 't1', turnId, tokenUsage })
          notify('item/completed', { threadId: 't1', turnId, item: { id: 'm1', type: 'agentMessage', text: 'Tuesday works' } })
          notify('turn/completed', { threadId: 't1', turnId, turn: { status: 'completed' } })
        }, 0)
        return { turn: { id: turnId } }
      },
    }
  }
  const hands: NativeTools = { cwd: 'C:/work/bot-1', readRoots: [], decide: async () => ({ behavior: 'allow' }) }
  const job: ToolSessionJob = { workdir: 'C:/vault' as ToolSessionJob['workdir'], system: 'system', prompt: 'Which weekday suits the review?', tools: [], maxCalls: 10, native: hands, sessionKey: 'first-call-input' }
  try {
    await runCodexNative(job, { rpc, env: {}, config: [], instructions: 'rules', serve: () => {} })
    await runCodexNative(job, { rpc, env: {}, config: [], instructions: 'rules', serve: () => {} })
  } finally { closeCodexSessions() }
  expect(sessionLines()).toEqual([{ engine: 'codex', firstCallInput: 9_412 }])
})

it('each adapter reports a response start and the input of the response last started, from its recorded usage events, with no end event', async () => {
  const seen: string[] = []
  const events = { onResponseStart: () => { seen.push('start') }, onCallInput: (tokens: number) => { seen.push(`input ${tokens}`) } }
  const recorded = [
    { last: { inputTokens: 11_946, cachedInputTokens: 7_552, outputTokens: 63 }, total: { inputTokens: 11_946, cachedInputTokens: 7_552, outputTokens: 63, totalTokens: 12_009 } },
    { last: { inputTokens: 12_912, cachedInputTokens: 7_552, outputTokens: 90 }, total: { inputTokens: 24_858, cachedInputTokens: 15_104, outputTokens: 153, totalTokens: 25_011 } },
    { last: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 }, total: { inputTokens: 24_858, cachedInputTokens: 15_104, outputTokens: 153, totalTokens: 25_011 } },
  ]
  const rpc: CodexRpcFactory = (_options, notify) => ({
    initialize: async () => {},
    shutdown: async () => {},
    send: async method => {
      if (method === 'thread/start') return { thread: { id: 't1' } }
      if (method !== 'turn/start') return {}
      setTimeout(() => {
        for (const tokenUsage of recorded) notify('thread/tokenUsage/updated', { threadId: 't1', turnId: 'u1', tokenUsage })
        notify('item/completed', { threadId: 't1', turnId: 'u1', item: { id: 'm1', type: 'agentMessage', text: 'The ferry leaves at nine' } })
        notify('turn/completed', { threadId: 't1', turnId: 'u1', turn: { status: 'completed' } })
      }, 0)
      return { turn: { id: 'u1' } }
    },
  })
  const job: ToolSessionJob = { workdir: 'C:/vault' as ToolSessionJob['workdir'], system: 'system', prompt: 'When does the ferry leave?', tools: [], maxCalls: 10, sessionKey: 'events', firstCallCount: 61_000, ...events }
  try { await runCodexNative(job, { rpc, env: {}, config: [], instructions: 'rules', serve: () => {} }) } finally { closeCodexSessions() }
  expect(seen).toEqual(['start', 'input 11946', 'start', 'input 12912', 'start', 'start'])
  const maxLines = () => state.log.mock.calls.filter(([tag]) => tag === 'session-tools').map(([, line]) => JSON.parse(line as string) as Data).filter(line => 'maxCallInput' in line)
  expect(maxLines().at(-1)).toEqual({ engine: 'codex', session: 'events', firstCallCount: 61_000, maxCallInput: 12_912 })

  seen.length = 0
  const stream = [
    { type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_start', message: { id: 'a', usage: { input_tokens: 5, cache_creation_input_tokens: 2_100, cache_read_input_tokens: 13_869, output_tokens: 1 } } } },
    { type: 'stream_event', parent_tool_use_id: 'toolu_1', event: { type: 'message_start', message: { id: 'b', usage: { input_tokens: 900, output_tokens: 1 } } } },
    { type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_delta', usage: { output_tokens: 40 } } },
    { type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_start', message: { id: 'c', usage: { input_tokens: 0, output_tokens: 1 } } } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'The ferry leaves at nine' }] } },
    { type: 'result', subtype: 'success', result: 'The ferry leaves at nine' },
  ]
  const sdk: SessionSdk = {
    createSdkMcpServer: () => ({}),
    tool: () => ({}),
    query: ({ prompt }) => {
      const run = async function* () { const said = prompt[Symbol.asyncIterator](); await said.next(); yield* stream }
      return Object.assign(run(), { interrupt: async () => undefined, supportedModels: async () => [] })
    },
  }
  const pool = new SessionPool()
  try { await pool.run({ ...job, sessionKey: 'events-claude' }, { sdk, binary: 'claude', workdir: 'C:/tmp', model: 'fixture' }) } finally { pool.closeAll() }
  expect(seen).toEqual(['start', 'input 15974', 'start'])
  expect(maxLines().at(-1)).toEqual({ engine: 'claude', session: 'events-claude', firstCallCount: 61_000, maxCallInput: 15_974 })
})
