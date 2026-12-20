import { afterEach, describe, expect, it, vi } from 'vitest'
import { RETRY_STEP, type EngineCwd, type ToolSessionJob, type ToolSessionResult } from 'core'
vi.mock('electron', () => ({ app: { getPath: () => '/home' } }))
vi.mock('../src/main/flog.js', () => ({ flog: () => undefined }))
import { SessionPool, type SessionSdk } from '../src/main/engine-claude-session.js'
import { closeCodexSessions, runCodexNative, type CodexRpcFactory } from '../src/main/codex-native.js'

type Data = Record<string, unknown>
type Seen = { sent: string[]; reads: number; result: ToolSessionResult | 'still running' }
const ANSWER = 'The museum opens at 10 and closes on Mondays.'
const RATE = 'API Error: 429 rate_limit_error: slow down'
const USED_UP = "You've hit your usage limit. Try again at 6:10 PM."

function job(signal: AbortSignal, seen: Seen): ToolSessionJob {
  return { workdir: '/w' as EngineCwd, system: 'rules', prompt: 'When is the city museum open this week?', maxCalls: 6, sessionKey: 'rate', signal,
    tools: [{ name: 'open_page', description: 'Open a page.', argsSchema: {}, run: async () => { seen.reads++; return 'Hours: 10:00-18:00, closed Mondays.' } }] }
}

function claudeSdk(failures: string[], toolFirst: boolean): SessionSdk {
  return {
    createSdkMcpServer: options => options,
    tool: (name, description, shape, handler) => ({ name, description, shape, handler }),
    query: ({ prompt, options }) => {
      const server = (options as { mcpServers: Record<string, { tools: { handler: (args: unknown) => Promise<unknown> }[] }> }).mcpServers
      async function* run(): AsyncGenerator<{ type: string; [key: string]: unknown }> {
        const turns: unknown[] = []
        for await (const message of prompt) {
          turns.push(message)
          if (turns.length === 1 && toolFirst) await Object.values(server)[0]!.tools[0]!.handler({})
          const failure = failures.shift()
          if (failure !== undefined) { yield { type: 'result', subtype: 'error_during_execution', is_error: true, errors: [failure], api_error_status: failure === RATE ? 429 : undefined }; continue }
          yield { type: 'assistant', message: { content: [{ type: 'text', text: ANSWER }] } }
          yield { type: 'result', subtype: 'success', result: ANSWER }
        }
      }
      return Object.assign(run(), { interrupt: async () => undefined, supportedModels: async () => [] }) as never
    },
  }
}

function codexRpc(failures: string[], toolFirst: boolean, seen: Seen): CodexRpcFactory {
  return (_options, notify) => {
    let turns = 0
    return {
      initialize: async () => undefined,
      shutdown: async () => undefined,
      send: async (method: string, params: Data) => {
        if (method === 'thread/start') return { thread: { id: 't1' } }
        if (method !== 'turn/start') return {}
        const turnId = `u${++turns}`, first = turns === 1
        seen.sent.push((params['input'] as { text: string }[])[0]!.text)
        setTimeout(() => {
          if (first && toolFirst) {
            notify('item/started', { threadId: 't1', turnId, item: { id: 'c1', type: 'mcpToolCall', tool: 'open_page' } })
            seen.reads++
            notify('item/completed', { threadId: 't1', turnId, item: { id: 'c1', type: 'mcpToolCall', tool: 'open_page' } })
          }
          const failure = failures.shift()
          if (failure !== undefined) {
            notify('error', { threadId: 't1', turnId, willRetry: false, error: { message: failure, codexErrorInfo: failure === RATE ? { responseTooManyFailedAttempts: { httpStatusCode: 429 } } : 'usageLimitExceeded' } })
            notify('turn/completed', { threadId: 't1', turnId, turn: { id: turnId, status: 'failed', error: { message: failure, codexErrorInfo: failure === RATE ? { responseTooManyFailedAttempts: { httpStatusCode: 429 } } : 'usageLimitExceeded' } } })
            return
          }
          notify('item/completed', { threadId: 't1', turnId, item: { id: 'm1', type: 'agentMessage', text: ANSWER } })
          notify('turn/completed', { threadId: 't1', turnId, turn: { id: turnId, status: 'completed' } })
        }, 0)
        return { turn: { id: turnId } }
      },
    }
  }
}

async function run(engine: 'claude' | 'codex', failures: string[], toolFirst = true): Promise<Seen> {
  const seen: Seen = { sent: [], reads: 0, result: 'still running' }
  const stop = new AbortController(), pool = new SessionPool(), one = job(stop.signal, seen)
  const sdk = claudeSdk(failures, toolFirst)
  const running = engine === 'claude'
    ? pool.run({ ...one, give: (_row, text) => { seen.sent.push(text); return text } }, { sdk, binary: 'claude', workdir: '/w', model: 'fixture' })
    : runCodexNative(one, { rpc: codexRpc(failures, toolFirst, seen), env: {}, config: [], instructions: 'rules', serve: () => {} })
  void running.then(result => { seen.result = result })
  await vi.advanceTimersByTimeAsync(60_000)
  const outcome = { ...seen, sent: seen.sent.map(text => text.replace(/^rules\n\n/, '')) }
  stop.abort()
  await running
  pool.closeAll()
  closeCodexSessions()
  return outcome
}

describe('a rate limit after the step already read a page', () => {
  afterEach(() => { vi.useRealTimers(); closeCodexSessions() })

  it('both engines wait and ask the model again in the same session, so the page is read once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    for (const engine of ['claude', 'codex'] as const) {
      const seen = await run(engine, [RATE, RATE])
      expect(seen.result, engine).toEqual({ answer: ANSWER })
      expect(seen.reads, engine).toBe(1)
      expect(seen.sent.filter(text => text === RETRY_STEP), engine).toHaveLength(2)
    }
  })

  it('a used-up plan is not retried, and a rate limit before any tool is left to the opening pace', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    for (const engine of ['claude', 'codex'] as const) {
      const used = await run(engine, [USED_UP])
      expect(used.result, engine).toMatchObject({ errorKind: 'quota' })
      expect(used.sent, engine).not.toContain(RETRY_STEP)
      const early = await run(engine, [RATE], false)
      expect(early.result, engine).toMatchObject({ errorKind: 'rate' })
      expect(early.sent, engine).not.toContain(RETRY_STEP)
    }
  })

  it('gives up after the last try and hands the rate error on as a rate error', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    for (const engine of ['claude', 'codex'] as const) {
      const seen = await run(engine, [RATE, RATE, RATE, RATE, RATE])
      expect(seen.result, engine).toMatchObject({ errorKind: 'rate' })
      expect(seen.reads, engine).toBe(1)
    }
  })
})
