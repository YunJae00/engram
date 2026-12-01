import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EngineCwd, ToolSessionJob } from 'core'
vi.mock('../src/main/flog.js', () => ({ flog: () => {} }))
import { closeCodexSessions, runCodexNative, type CodexRpcFactory } from '../src/main/codex-native.js'
import { CodexVoice } from '../src/main/engine-codex-voice.js'
import { SessionPool, type SessionSdk } from '../src/main/engine-claude-session.js'
import { VoiceSession } from '../src/main/engine-claude-voice.js'

type Data = Record<string, unknown>
const FIRST_MS = 300, FINAL_MS = 900

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { closeCodexSessions(); vi.useRealTimers() })

function codexRuntime() {
  let processes = 0
  const rpc: CodexRpcFactory = (_options, notify) => {
    processes++
    let turns = 0
    return {
      initialize: async () => {},
      shutdown: async () => {},
      send: async (method, params) => {
        if (method === 'thread/start') return { thread: { id: `thread-${processes}-${turns}` } }
        if (method !== 'turn/start') return {}
        const threadId = String(params['threadId']), turnId = `turn-${++turns}`
        const say = (m: string, p: Data) => notify(m, { threadId, turnId, ...p })
        setTimeout(() => say('item/agentMessage/delta', { delta: 'The last ferry ' }), FIRST_MS)
        setTimeout(() => {
          say('item/agentMessage/delta', { delta: 'leaves at nine.' })
          say('item/completed', { item: { id: 'm', type: 'agentMessage', text: 'The last ferry leaves at nine.' } })
          say('turn/completed', { turn: { status: 'completed' } })
        }, FINAL_MS)
        return { turn: { id: turnId } }
      },
    }
  }
  return { rpc, processes: () => processes }
}

function claudeRuntime() {
  let processes = 0
  const sdk: SessionSdk = {
    createSdkMcpServer: options => options,
    tool: (name, description, shape, handler) => ({ name, description, shape, handler }),
    query: ({ prompt }) => {
      processes++
      async function* run(): AsyncGenerator<{ type: string; [key: string]: unknown }> {
        for await (const message of prompt) {
          await new Promise(resolve => setTimeout(resolve, FIRST_MS))
          yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'The warehouse key ' } } }
          await new Promise(resolve => setTimeout(resolve, FINAL_MS - FIRST_MS))
          const text = `The warehouse key is in drawer two (${String(message.message.content).length}).`
          yield { type: 'assistant', message: { content: [{ type: 'text', text }] } }
          yield { type: 'result', subtype: 'success', result: text }
        }
      }
      return Object.assign(run(), { interrupt: async () => undefined, supportedModels: async () => [] })
    },
  }
  return { sdk, processes: () => processes }
}

const turn = (prompt: string, onToken: (text: string) => void): ToolSessionJob => ({ workdir: '/harbor' as EngineCwd, system: 'rules', prompt, tools: [], maxCalls: 4, sessionKey: 'bot-harbor', onToken })

async function timed<T>(run: (mark: () => void) => Promise<T>): Promise<{ first: number; final: number; result: T }> {
  const started = Date.now()
  let first = -1
  const pending = run(() => { if (first < 0) first = Date.now() - started })
  await vi.advanceTimersByTimeAsync(FINAL_MS + 100)
  const result = await pending
  return { first, final: Date.now() - started, result }
}

describe('the first words come before the answer ends, and a second turn starts no process', () => {
  it('ChatGPT tool turn on a kept runtime', async () => {
    const runtime = codexRuntime()
    const spec = { rpc: runtime.rpc, env: {}, config: [], instructions: 'harbor rules' }
    const one = await timed(mark => runCodexNative(turn('Last ferry?', mark), spec))
    expect(one.result).toEqual({ answer: 'The last ferry leaves at nine.' })
    expect(one.first).toBeGreaterThanOrEqual(FIRST_MS)
    expect(one.first).toBeLessThan(FINAL_MS)
    const two = await timed(mark => runCodexNative(turn('And on Sunday?', mark), spec))
    expect(two.first).toBeLessThan(FINAL_MS)
    expect(runtime.processes()).toBe(1)
  })

  it('ChatGPT simple chat: the quick voice streams its line, then the lead writes the final on its kept runtime', async () => {
    const runtime = codexRuntime()
    const voice = new CodexVoice({ rpc: runtime.rpc, env: {}, config: [], cwd: '/harbor' })
    const spec = { rpc: runtime.rpc, env: {}, config: [], instructions: 'harbor rules' }
    try {
      for (const words of ['Good morning', 'Thanks!']) {
        const quick = await timed(mark => voice.ask(words, { onText: mark }))
        expect(quick.first).toBeLessThan(FINAL_MS)
        const lead = await timed(mark => runCodexNative(turn(words, mark), spec))
        expect(lead.first).toBeLessThan(lead.final)
        expect(lead.result).toEqual({ answer: 'The last ferry leaves at nine.' })
      }
      expect(runtime.processes()).toBe(2)
    } finally { voice.close() }
  })

  it('Claude tool turn on a kept session', async () => {
    const runtime = claudeRuntime()
    const pool = new SessionPool(), spec = { sdk: runtime.sdk, binary: 'claude', workdir: '/harbor', model: 'fixture' }
    try {
      const one = await timed(mark => pool.run(turn('Where is the key?', mark), spec))
      expect(one.result.answer).toContain('drawer two')
      expect(one.first).toBeGreaterThanOrEqual(FIRST_MS)
      expect(one.first).toBeLessThan(one.final)
      const two = await timed(mark => pool.run(turn('And the spare?', mark), spec))
      expect(two.first).toBeLessThan(two.final)
      expect(runtime.processes()).toBe(1)
    } finally { pool.closeAll() }
  })

  it('Claude simple chat: the quick voice ends within its budget, then the lead writes the final on its kept session', async () => {
    const runtime = claudeRuntime()
    const voice = new VoiceSession({ sdk: runtime.sdk, binary: 'claude', workdir: '/harbor', model: 'fixture' })
    const pool = new SessionPool(), spec = { sdk: runtime.sdk, binary: 'claude', workdir: '/harbor', model: 'fixture' }
    try {
      const quick = await timed(() => voice.ask('Good morning', 5_000))
      expect(quick.final).toBeLessThanOrEqual(FINAL_MS + 100)
      const lead = await timed(mark => pool.run(turn('Good morning', mark), spec))
      expect(lead.first).toBeLessThan(lead.final)
      expect(lead.result.answer).toContain('drawer two')
      const again = await timed(mark => pool.run(turn('Thanks!', mark), spec))
      expect(again.first).toBeLessThan(again.final)
      expect(runtime.processes()).toBe(2)
    } finally { voice.close(); pool.closeAll() }
  })
})
