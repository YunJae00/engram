import { expect, it, vi } from 'vitest'
import type { NativeTools, ToolSessionJob } from 'core'
const state = vi.hoisted(() => ({ decision: { available: true, reason: 'ready', model: 'jev-1.13.0' }, log: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => 'C:/home' } }))
vi.mock('../src/main/brain-connections.js', () => ({ decisionConnectionState: () => state.decision }))
vi.mock('../src/main/flog.js', () => ({ flog: state.log }))
import { logSessionTools } from '../src/main/session-diagnostics.js'
import { closeCodexSessions, runCodexNative, type CodexRpcFactory } from '../src/main/codex-native.js'

type Data = Record<string, unknown>
const sessionLines = () => state.log.mock.calls.filter(([tag]) => tag === 'session-tools').map(([, line]) => JSON.parse(line as string) as Data)

it('logs the actual session menu and a decision registration gap without prompt contents', () => {
  logSessionTools('codex', { tools: [{ name: 'page_steps' }], prompt: 'private prompt', system: 'private system' } as ToolSessionJob)
  const result = JSON.parse(state.log.mock.calls.at(-1)![1])
  expect(result).toMatchObject({ tools: ['page_steps'], decision: { available: true, model: 'jev-1.13.0' }, decisionMenu: 'configured-but-not-offered' })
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
    await runCodexNative(job, { rpc, env: {}, config: [], instructions: 'rules' })
    await runCodexNative(job, { rpc, env: {}, config: [], instructions: 'rules' })
  } finally { closeCodexSessions() }
  expect(sessionLines()).toEqual([{ engine: 'codex', firstCallInput: 9_412 }])
})
