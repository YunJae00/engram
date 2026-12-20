import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { COMMANDS_ALLOWED, RETRY_STEP, stalledEnd, type EngineCwd, type ToolSessionJob, type ToolSessionResult } from 'core'
vi.mock('electron', () => ({ app: { getPath: () => '/home' } }))
vi.mock('../src/main/flog.js', () => ({ flog: () => undefined }))
import { SessionPool, type SessionSdk } from '../src/main/engine-claude-session.js'
import { closeCodexSessions, runCodexNative, type CodexRpcFactory } from '../src/main/codex-native.js'

type Data = Record<string, unknown>
type Seen = { sent: string[]; interrupts: number; result: ToolSessionResult | 'still running' }
const ANSWER = 'The first ferry leaves at 9:10.'
const job = (signal: AbortSignal): ToolSessionJob => ({ workdir: '/w' as EngineCwd, system: 'rules', prompt: 'When does the first ferry to the island leave tomorrow?', tools: [], maxCalls: 4, sessionKey: 'stall', signal })

function claudeSdk(stalls: number, seen: Seen): SessionSdk {
  return {
    createSdkMcpServer: options => options,
    tool: (name, description, shape) => ({ name, description, shape }),
    query: ({ prompt }) => {
      let interrupted: () => void = () => undefined
      async function* run(): AsyncGenerator<{ type: string; [key: string]: unknown }> {
        for await (const message of prompt) {
          seen.sent.push(message.message.content)
          if (seen.sent.length <= stalls) {
            await new Promise<void>(resolve => { interrupted = resolve })
            yield { type: 'result', subtype: 'error_during_execution' }
            continue
          }
          yield { type: 'assistant', message: { content: [{ type: 'text', text: ANSWER }] } }
          yield { type: 'result', subtype: 'success', result: ANSWER }
        }
      }
      return Object.assign(run(), { interrupt: async () => { seen.interrupts++; interrupted() }, supportedModels: async () => [] }) as never
    },
  }
}

function codexRpc(stalls: number, seen: Seen): CodexRpcFactory {
  return (_options, notify) => {
    let turns = 0
    return {
      initialize: async () => undefined,
      shutdown: async () => undefined,
      send: async (method: string, params: Data) => {
        if (method === 'thread/start') return { thread: { id: 't1' } }
        if (method === 'turn/interrupt') {
          seen.interrupts++
          const turnId = String(params['turnId'])
          setTimeout(() => notify('turn/completed', { threadId: 't1', turnId, turn: { id: turnId, status: 'interrupted' } }), 0)
          return {}
        }
        if (method !== 'turn/start') return {}
        const turnId = `u${++turns}`
        seen.sent.push((params['input'] as { text: string }[])[0]!.text)
        if (seen.sent.length > stalls) setTimeout(() => {
          notify('item/completed', { threadId: 't1', turnId, item: { id: 'm1', type: 'agentMessage', text: ANSWER } })
          notify('turn/completed', { threadId: 't1', turnId, turn: { id: turnId, status: 'completed' } })
        }, 0)
        return { turn: { id: turnId } }
      },
    }
  }
}

async function stalled(engine: 'claude' | 'codex', stalls: number): Promise<Seen> {
  const seen: Seen = { sent: [], interrupts: 0, result: 'still running' }
  const stop = new AbortController(), pool = new SessionPool()
  const running = engine === 'claude'
    ? pool.run(job(stop.signal), { sdk: claudeSdk(stalls, seen), binary: 'claude', workdir: '/w', model: 'fixture' })
    : runCodexNative(job(stop.signal), { rpc: codexRpc(stalls, seen), env: {}, config: [], instructions: 'rules', serve: () => {} })
  void running.then(result => { seen.result = result })
  await vi.advanceTimersByTimeAsync(120_000)
  const outcome = { ...seen, sent: seen.sent.map((text, at) => at === 0 ? text.replace(/^rules\n\n/, '') : text) }
  stop.abort()
  await running
  pool.closeAll()
  closeCodexSessions()
  return outcome
}

describe('a step that gets no reply in time', () => {
  afterEach(() => { vi.useRealTimers(); closeCodexSessions() })

  it('both engines resume it once with the same text, and end the turn the same way when the resumed step stalls too', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const prompt = job(new AbortController().signal).prompt
    for (const engine of ['claude', 'codex'] as const) {
      expect(await stalled(engine, 1), engine).toEqual({ sent: [prompt, RETRY_STEP], interrupts: 1, result: { answer: ANSWER } })
      expect(await stalled(engine, 2), engine).toEqual({ sent: [prompt, RETRY_STEP], interrupts: 2, result: stalledEnd('') })
    }
    expect(RETRY_STEP).toHaveLength(154)
  })

  it('neither carrier file holds a retry or commands-allowed sentence of its own', () => {
    for (const file of ['engine-claude-session.ts', 'codex-native.ts']) {
      const source = readFileSync(new URL(`../src/main/${file}`, import.meta.url), 'utf8')
      expect(source, file).not.toMatch(/no reply in time|allowed commands|Carry on from/)
    }
    expect(COMMANDS_ALLOWED).toHaveLength(95)
  })
})
