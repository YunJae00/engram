import { describe, expect, it, vi } from 'vitest'
import type { EngineCwd, NativeTools, ToolSessionJob } from 'core'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
vi.mock('node:os', async original => {
  const real = await original<typeof import('node:os')>()
  const machine = { ...real, totalmem: () => 8 * 2 ** 30, cpus: () => Array.from({ length: 8 }, () => real.cpus()[0]!) }
  return { ...machine, default: machine }
})
const timingLog = vi.hoisted(() => vi.fn())
vi.mock('../src/main/flog.js', () => ({ flog: timingLog }))
const runtime = vi.hoisted(() => ({ order: [] as string[] }))
vi.mock('../src/main/process-client.js', () => ({
  spawnRuntime: () => ({
    recordBaseline: async () => {},
    endCommands: async () => { runtime.order.push('ending'); await new Promise(go => setTimeout(go, 40)); runtime.order.push('ended'); return true },
    kill: () => { runtime.order.push('kill'); return true },
  }),
}))
import { claudeEnv, SessionPool, WARM_ROOMS, type SdkUserMessage, type SessionSdk } from '../src/main/engine-claude-session.js'
import { claudeTiers } from '../src/main/engine-claude.js'
import { countLive, sweepSessions } from '../src/main/engine-sessions.js'
import { liveCap, workerPool } from '../src/main/worker-pool.js'
import { fakeClockEach } from './helpers/fake-clock.js'
fakeClockEach()

function fakeSdk(log: string[], compact = false) {
  let processes = 0
  let interruptions = 0
  const optionsSeen: Record<string, unknown>[] = []
  const outcomes: unknown[] = []
  const sdk: SessionSdk = {
    createSdkMcpServer: (options) => options,
    tool: (name, description, shape, handler) => ({ name, description, shape, handler }),
    query: ({ prompt, options }) => {
      processes++
      optionsSeen.push(options ?? {})
      const server = (options?.['mcpServers'] as Record<string, { tools: { name: string; handler(args: unknown): Promise<{ content: { text: string }[] }> }[] }>)['engram']!
      let interrupted = false
      async function* run(): AsyncGenerator<{ type: string; [key: string]: unknown }> {
        for await (const message of prompt) {
          log.push(`user: ${message.message.content}`)
          const first = server.tools[0]!
          const said = await first.handler({ query: message.message.content })
          outcomes.push(said)
          if (compact) yield { type: 'system', subtype: 'compact_boundary' }
          yield { type: 'assistant', message: { content: [{ type: 'text', text: `the tool said ${said.content[0]!.text}` }] } }
          yield { type: 'result', subtype: interrupted ? 'error_during_execution' : 'success', result: `the tool said ${said.content[0]!.text}` }
        }
      }
      const stream = run() as AsyncGenerator<{ type: string }> & { interrupt(): Promise<unknown> }
      stream.interrupt = async () => {
        interruptions++
        interrupted = true
      }
      return stream
    },
  }
  return { sdk, processes: () => processes, interruptions: () => interruptions, optionsSeen, outcomes }
}

function job(prompt: string, extra: Partial<ToolSessionJob> = {}): ToolSessionJob {
  return {
    workdir: 'C:/tmp' as EngineCwd,
    system: 'rules',
    prompt,
    tools: [{ name: 'search_memory', description: 'search', argsSchema: { type: 'object', properties: { query: { type: 'string' } } }, run: async (args) => `notes on ${String(args['query'])}` }],
    maxCalls: 12,
    ...extra,
  }
}

describe('a warm session: one process, many turns', () => {
  it('puts a lead-sized tool menu in the prompt whole, so the first model round can call any tool without a lookup round', async () => {
    const { sdk, optionsSeen } = fakeSdk([])
    const pool = new SessionPool(), base = { sdk, binary: 'claude', workdir: 'C:/tmp', model: 'fixture' }
    const menu = Array.from({ length: 40 }, (_, i) => ({ ...job('x').tools[0]!, name: `ledger_${i}` }))
    try {
      await pool.run(job('Which ledger lists the ferry tickets?', { sessionKey: 'a:one' }), base)
      await pool.run(job('Which ledger lists the museum passes?', { sessionKey: 'a:many', tools: menu }), base)
      const servers = optionsSeen.map(options => (options['mcpServers'] as Record<string, { alwaysLoad?: boolean }>)['engram']!)
      expect(servers.map(server => server.alwaysLoad)).toEqual([true, true])
      expect(optionsSeen.map(options => options['tools'])).toEqual([[], []])
      expect(optionsSeen.every(options => (options['allowedTools'] as string[]).every(name => name.startsWith('mcp__engram__')))).toBe(true)
      expect((optionsSeen[1]!['allowedTools'] as string[])).toHaveLength(40)
    } finally { pool.closeAll() }
  })
  it('keeps account sessions separate and closes every account copy of a conversation', async () => {
    const { sdk, processes, optionsSeen } = fakeSdk([])
    const pool = new SessionPool(), base = { sdk, binary: 'claude', workdir: 'C:/tmp', model: 'fixture' }
    try {
      await pool.run(job('Personal', { sessionKey: 'system:chat' }), { ...base, env: { CLAUDE_CONFIG_DIR: 'personal' } })
      await pool.run(job('Work', { sessionKey: 'work:chat' }), { ...base, env: { CLAUDE_CONFIG_DIR: 'work' } })
      expect(processes()).toBe(2)
      expect(optionsSeen.map(options => options['env'])).toEqual([{ CLAUDE_CONFIG_DIR: 'personal' }, { CLAUDE_CONFIG_DIR: 'work' }])
      pool.closeMatching('chat')
      await pool.run(job('New personal', { sessionKey: 'system:chat' }), base)
      await pool.run(job('New work', { sessionKey: 'work:chat' }), base)
      expect(processes()).toBe(4)
    } finally { pool.closeAll() }
  })
  it('invalidates observation deltas when runtime context is compacted', async () => {
    const { sdk } = fakeSdk([], true)
    const pool = new SessionPool(), onContextReset = vi.fn()
    try {
      await pool.run(job('Read', { onContextReset }), { sdk, binary: 'claude', workdir: 'C:/tmp', model: 'fixture' })
      expect(onContextReset).toHaveBeenCalledTimes(1)
    } finally { pool.closeAll() }
  })
  it('recycles only the conversation whose reasoning effort changed', async () => {
    const { sdk, processes, optionsSeen } = fakeSdk([])
    const pool = new SessionPool()
    const spec = { sdk, binary: 'claude', workdir: 'C:/tmp', model: 'fixture' }
    try {
      await pool.run(job('First', { sessionKey: 'a', effort: 'low' }), spec)
      await pool.run(job('Second', { sessionKey: 'b', effort: 'high' }), spec)
      await pool.run(job('Change', { sessionKey: 'a', effort: 'medium' }), spec)
      await pool.run(job('Keep', { sessionKey: 'b', effort: 'high' }), spec)
      expect(processes()).toBe(3)
      expect(optionsSeen.map(options => options['effort'])).toEqual(['low', 'high', 'medium'])
    } finally { pool.closeAll() }
  })
  it('gives a session opened by a change of effort the conversation so far', async () => {
    const log: string[] = []
    const { sdk, processes } = fakeSdk(log)
    const pool = new SessionPool()
    const spec = { sdk, binary: 'claude', workdir: 'C:/tmp', model: 'fixture' }
    try {
      await pool.run(job('Task: 회의록 요약해줘', { sessionKey: 'bot-1', effort: 'low' }), spec)
      await pool.run(job('Task: 위 회의록으로 워드 보고서 만들어줘', { sessionKey: 'bot-1', opening: 'User: 회의록 요약해줘\nYou: 결정사항은 네 가지예요.' }), spec)
      await pool.run(job('Task: 표도 넣어줘', { sessionKey: 'bot-1', opening: 'User: …\nYou: …' }), spec)
      expect(processes()).toBe(2)
      expect(log).toEqual(['user: Task: 회의록 요약해줘', 'user: User: 회의록 요약해줘\nYou: 결정사항은 네 가지예요.\n\nTask: 위 회의록으로 워드 보고서 만들어줘', 'user: Task: 표도 넣어줘'])
    } finally { pool.closeAll() }
  })
  it('records tool duration and between-tool wait without task content', async () => {
    timingLog.mockClear()
    const { sdk } = fakeSdk([])
    const pool = new SessionPool()
    try {
      await pool.run(job('private fixture content', { sessionKey: 'timing' }), { sdk, binary: 'claude', workdir: 'C:/tmp', model: 'sonnet' })
      const entries = timingLog.mock.calls.filter(([tag]) => tag === 'engine-tool-latency')
      expect(entries).toHaveLength(1)
      expect(entries[0]![1]).toMatch(/^tool=search_memory between_tools_ms=\d+ tool_ms=\d+$/)
      expect(JSON.stringify(entries)).not.toContain('private fixture content')
    } finally { pool.closeAll() }
  })
  it('isolates supplied desktop tools and rich observations, recycling when access is removed', async () => {
    const { sdk, processes, optionsSeen, outcomes } = fakeSdk([])
    const pool = new SessionPool()
    const spec = { sdk, binary: 'claude', workdir: 'C:/tmp', model: 'sonnet' }
    const tools: ToolSessionJob['tools'] = [
      { name: 'look_desktop', description: 'Look at selected app', argsSchema: {}, run: async () => ({ text: 'snapshot: lane-a', image: { data: 'fixture-image', mimeType: 'image/png' } }) },
      { name: 'read_desktop', description: 'Read selected app', argsSchema: {}, run: async () => 'selected text' },
      { name: 'desktop_action', description: 'Act in selected app', argsSchema: {}, run: async () => 'selected action' },
    ]
    try {
      await pool.run(job('Inspect A', { sessionKey: 'lane-a', tools }), spec)
      expect(optionsSeen[0]).toMatchObject({
        tools: [], strictMcpConfig: true, settingSources: [], permissionMode: 'dontAsk',
        allowedTools: ['mcp__engram__look_desktop', 'mcp__engram__read_desktop', 'mcp__engram__desktop_action'],
      })
      expect(Object.keys(optionsSeen[0]!['mcpServers'] as object)).toEqual(['engram'])
      expect(outcomes[0]).toEqual({ content: [
        { type: 'text', text: 'snapshot: lane-a' },
        { type: 'image', data: 'fixture-image', mimeType: 'image/png' },
      ] })
      await pool.run(job('Inspect A without input', { sessionKey: 'lane-a', tools: tools.filter((tool) => tool.name === 'read_desktop') }), spec)
      expect(processes()).toBe(2)
      expect(optionsSeen[1]!['allowedTools']).toEqual(['mcp__engram__read_desktop'])
      expect(optionsSeen[1]!['strictMcpConfig']).toBe(true)
    } finally { pool.closeAll() }
  })

  it('two turns under one key share a process, and the conversation opens only the first', async () => {
    const log: string[] = []
    const { sdk, processes } = fakeSdk(log)
    const pool = new SessionPool()
    const spec = { sdk, binary: 'claude', workdir: 'C:/tmp', model: 'sonnet' }
    const first = await pool.run(job('Task: deploys', { sessionKey: 'bot-1', opening: 'User: hi\nYou: hello' }), spec)
    const second = await pool.run(job('Task: pricing', { sessionKey: 'bot-1', opening: 'User: hi\nYou: hello' }), spec)
    expect(first.answer).toBe('the tool said notes on User: hi\nYou: hello\n\nTask: deploys')
    expect(second.answer).toBe('the tool said notes on Task: pricing')
    expect(processes()).toBe(1)
    expect(log).toEqual(['user: User: hi\nYou: hello\n\nTask: deploys', 'user: Task: pricing'])
    pool.closeAll()
  })

  it('a different key, or different standing rules, is a different process', async () => {
    const { sdk, processes } = fakeSdk([])
    const pool = new SessionPool()
    const spec = { sdk, binary: 'claude', workdir: 'C:/tmp', model: 'sonnet' }
    await pool.run(job('a', { sessionKey: 'bot-1' }), spec)
    await pool.run(job('b', { sessionKey: 'bot-2' }), spec)
    await pool.run(job('c', { sessionKey: 'bot-1', system: 'other rules' }), spec)
    expect(processes()).toBe(3)
    pool.closeAll()
  })

  it('the tools of the turn under way answer, not the ones the session opened with', async () => {
    const { sdk } = fakeSdk([])
    const pool = new SessionPool()
    const spec = { sdk, binary: 'claude', workdir: 'C:/tmp', model: 'sonnet' }
    await pool.run(job('a', { sessionKey: 'k' }), spec)
    const later = await pool.run(
      job('b', {
        sessionKey: 'k',
        tools: [{ name: 'search_memory', description: 'search', argsSchema: { type: 'object', properties: { query: { type: 'string' } } }, run: async () => 'a newer notebook' }],
      }),
      spec,
    )
    expect(later.answer).toBe('the tool said a newer notebook')
    pool.closeAll()
  })

  it('a stopped turn comes back as canceled at once, its tools do not run, and the next turn uses the same session', async () => {
    const { sdk, processes, interruptions, optionsSeen } = fakeSdk([])
    const pool = new SessionPool()
    const spec = { sdk, binary: 'claude', workdir: 'C:/tmp', model: 'sonnet' }
    const abort = new AbortController()
    const ran = vi.fn(async () => 'late')
    const pending = pool.run(job('slow', { sessionKey: 'k', signal: abort.signal, tools: [{ name: 'search_memory', description: 'search', argsSchema: {}, run: ran }] }), spec)
    abort.abort()
    expect((await pending).error).toBe('canceled')
    expect(interruptions()).toBe(1)
    const next = await pool.run(job('again', { sessionKey: 'k', tools: [{ name: 'search_memory', description: 'search', argsSchema: {}, run: async () => 'the next answer' }] }), spec)
    expect(next.answer).toBe('the tool said the next answer')
    expect(ran).not.toHaveBeenCalled()
    expect(processes()).toBe(1)
    expect((optionsSeen[0]!['abortController'] as AbortController).signal.aborted).toBe(false)
    pool.closeAll()
  })

  it('a tool call the stopped turn makes while the next turn waits for it to end runs nothing, and the next turn then reaches only its own tool', async () => {
    let late!: () => void
    const said: string[] = []
    let processes = 0
    const sdk: SessionSdk = {
      createSdkMcpServer: (options) => options,
      tool: (name, description, shape, handler) => ({ name, description, shape, handler }),
      query: ({ prompt, options }) => {
        processes++
        const server = (options?.['mcpServers'] as Record<string, { tools: { handler(args: unknown): Promise<{ content: { text: string }[] }> }[] }>)['engram']!
        let turns = 0
        async function* run(): AsyncGenerator<{ type: string; [key: string]: unknown }> {
          for await (const message of prompt) {
            if (++turns === 1) await new Promise<void>(go => { late = go })
            const text = (await server.tools[0]!.handler({ query: message.message.content })).content[0]!.text
            said.push(text)
            yield { type: 'assistant', message: { content: [{ type: 'text', text }] } }
            yield { type: 'result', subtype: 'success', result: text }
          }
        }
        const stream = run() as AsyncGenerator<{ type: string }> & { interrupt(): Promise<unknown> }
        stream.interrupt = async () => undefined
        return stream
      },
    }
    const pool = new SessionPool()
    const spec = { sdk, binary: 'claude', workdir: 'C:/tmp', model: 'sonnet' }
    const abort = new AbortController()
    const stopped = vi.fn(async () => 'twelve crates'), following = vi.fn(async () => 'nine crates')
    const crates = (run: () => Promise<string>) => [{ name: 'count_crates', description: 'count', argsSchema: {}, run }]
    try {
      const pending = pool.run(job('창고 재고 세어줘', { sessionKey: 'depot', signal: abort.signal, tools: crates(stopped) }), spec)
      await new Promise(resolve => setTimeout(resolve, 5))
      abort.abort()
      expect((await pending).error).toBe('canceled')
      const next = pool.run(job('다시 세어줘', { sessionKey: 'depot', tools: crates(following) }), spec)
      await new Promise(resolve => setTimeout(resolve, 5))
      late()
      expect((await next).answer).toBe('nine crates')
      expect(stopped).not.toHaveBeenCalled()
      expect(following).toHaveBeenCalledOnce()
      expect(said).toEqual(['that tool is not available this turn', 'nine crates'])
      expect(processes).toBe(1)
    } finally { pool.closeAll() }
  })

  it('a stopped turn that never ends closes its session, and the next turn opens a fresh one', async () => {
    const { sdk, processes, interruptions } = fakeSdk([])
    const pool = new SessionPool()
    const spec = { sdk, binary: 'claude', workdir: 'C:/tmp', model: 'sonnet' }
    const abort = new AbortController()
    let started!: () => void
    const running = new Promise<void>(resolve => { started = resolve })
    const pending = pool.run(job('stuck', { sessionKey: 'k', signal: abort.signal, tools: [{ name: 'search_memory', description: 'search', argsSchema: {}, run: () => { started(); return new Promise<string>(() => undefined) } }] }), spec)
    await running
    abort.abort()
    expect((await pending).error).toBe('canceled')
    expect(interruptions()).toBe(1)
    const next = await pool.run(job('again', { sessionKey: 'k', tools: [{ name: 'search_memory', description: 'search', argsSchema: {}, run: async () => 'the next answer' }] }), spec)
    expect(next.answer).toBe('the tool said the next answer')
    expect(processes()).toBe(2)
    pool.closeAll()
  })

  it('removes a finished turn signal so its later abort cannot cancel a warm follow-up', async () => {
    const { sdk, processes, interruptions, optionsSeen } = fakeSdk([])
    const pool = new SessionPool()
    const spec = { sdk, binary: 'claude', workdir: 'C:/tmp', model: 'sonnet' }
    const previous = new AbortController()
    const add = vi.spyOn(previous.signal, 'addEventListener')
    const remove = vi.spyOn(previous.signal, 'removeEventListener')
    try {
      await pool.run(job('first', { sessionKey: 'k', signal: previous.signal }), spec)
      const listener = add.mock.calls.find(([type]) => type === 'abort')![1]
      const next = await pool.run(job('second', {
        sessionKey: 'k', tools: [{ name: 'search_memory', description: 'search', argsSchema: { type: 'object', properties: { query: { type: 'string' } } }, run: async () => {
          previous.abort()
          if (typeof listener === 'function') listener.call(previous.signal, new Event('abort'))
          return 'the second turn completed'
        } }],
      }), spec)
      expect(next).toEqual({ answer: 'the tool said the second turn completed' })
      expect(remove).toHaveBeenCalledWith('abort', expect.any(Function))
      expect(interruptions()).toBe(0)
      expect(processes()).toBe(1)
      expect((optionsSeen[0]!['abortController'] as AbortController).signal.aborted).toBe(false)
    } finally { pool.closeAll() }
  })

  it('does not open or queue an already-aborted job', async () => {
    const log: string[] = []
    const { sdk, processes } = fakeSdk(log)
    const pool = new SessionPool()
    const spec = { sdk, binary: 'claude', workdir: 'C:/tmp', model: 'sonnet' }
    const canceled = new AbortController()
    canceled.abort()
    try {
      expect(await pool.run(job('never queue', { signal: canceled.signal }), spec)).toEqual({ answer: '', error: 'canceled' })
      expect(processes()).toBe(0)
      expect(log).toEqual([])
    } finally { pool.closeAll() }
  })

  it('a second job under a key whose turn is still running gets its own process and leaves that turn alone', async () => {
    const log: string[] = []
    const { sdk, processes, interruptions } = fakeSdk(log)
    const pool = new SessionPool()
    const spec = { sdk, binary: 'claude', workdir: 'C:/tmp', model: 'sonnet' }
    let release!: () => void
    const held = new Promise<string>(resolve => { release = () => resolve('ferry times') })
    try {
      const long = pool.run(job('timetable', { tools: [{ name: 'search_memory', description: 'search', argsSchema: { type: 'object', properties: { query: { type: 'string' } } }, run: () => held }] }), spec)
      await new Promise(resolve => setTimeout(resolve, 10))
      const quick = await pool.run(job('tide chart'), spec)
      release()
      expect(quick).toEqual({ answer: 'the tool said notes on tide chart' })
      expect(await long).toEqual({ answer: 'the tool said ferry times' })
      expect(processes()).toBe(2)
      expect(interruptions()).toBe(0)
      const after = await pool.run(job('harbour map'), spec)
      expect(after.answer).toBe('the tool said notes on harbour map')
      expect(processes()).toBe(2)
    } finally { pool.closeAll() }
  })

  it('does not let an already-aborted job replace the current active session', async () => {
    const log: string[] = []
    const { sdk, processes, interruptions } = fakeSdk(log)
    const pool = new SessionPool()
    const spec = { sdk, binary: 'claude', workdir: 'C:/tmp', model: 'sonnet' }
    const canceled = new AbortController()
    canceled.abort()
    try {
      const current = await pool.run(job('active', {
        tools: [{ name: 'search_memory', description: 'search', argsSchema: {}, run: async () => {
          expect(await pool.run(job('never replace', { signal: canceled.signal }), spec)).toEqual({ answer: '', error: 'canceled' })
          return 'still active'
        } }],
      }), spec)
      expect(current).toEqual({ answer: 'the tool said still active' })
      expect(processes()).toBe(1)
      expect(interruptions()).toBe(0)
      expect(log).toEqual(['user: active'])
    } finally { pool.closeAll() }
  })
})

export type { SdkUserMessage }

function streamingSdk(beforeReply?: () => AsyncIterable<{ type: string; [key: string]: unknown }>): SessionSdk {
  return {
    createSdkMcpServer: (options) => options,
    tool: (name, description, shape, handler) => ({ name, description, shape, handler }),
    query: ({ prompt, options }) => {
      const partial = options?.['includePartialMessages'] === true
      async function* run(): AsyncGenerator<{ type: string; [key: string]: unknown }> {
        for await (const message of prompt) {
          void message
          if (partial) {
            if (beforeReply) yield* beforeReply()
            yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Let me look. ' } } }
            yield { type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', name: 'mcp__engram__keep_in_mind' } } }
            for (const word of ['The ', 'answer ', 'is 42.']) yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: word } } }
          }
          yield { type: 'assistant', message: { content: [{ type: 'text', text: 'The answer is 42.' }] } }
          yield { type: 'result', subtype: 'success', result: 'The answer is 42.' }
        }
      }
      const stream = run() as AsyncGenerator<{ type: string }> & { interrupt(): Promise<unknown> }
      stream.interrupt = async () => undefined
      return stream
    },
  }
}

describe('the reply streams as it is written', () => {
  it('reports useful hidden progress without exposing content or accepting empty events and pings', async () => {
    const pool = new SessionPool(), onProgress = vi.fn(), onToken = vi.fn()
    timingLog.mockClear()
    async function* events() {
      yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'private reasoning fixture' } } }
      yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: 'private arguments fixture' } } }
      yield { type: 'system', subtype: 'thinking_tokens', estimated_tokens_delta: 3 }
      for (const value of ['', undefined, 42]) {
        yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: value } } }
        yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: value } } }
      }
      for (const value of [0, -1, NaN, Infinity, '3', undefined]) yield { type: 'system', subtype: 'thinking_tokens', estimated_tokens_delta: value }
      yield { type: 'stream_event', event: { type: 'ping' } }
      yield { type: 'system', subtype: 'keep_alive', estimated_tokens_delta: 3 }
    }
    try {
      const result = await pool.run(job('Task', { onProgress, onToken }), { sdk: streamingSdk(events), binary: 'claude', workdir: 'C:/tmp', model: 'fixture' })
      expect(onProgress.mock.calls).toEqual([[], [], []])
      expect(onToken.mock.calls.flat()).toEqual(['Let me look. ', 'The ', 'answer ', 'is 42.'])
      expect(result).toEqual({ answer: 'The answer is 42.' })
      expect(JSON.stringify([result, onProgress.mock.calls, onToken.mock.calls, timingLog.mock.calls])).not.toContain('private')
    } finally { pool.closeAll() }
  })

  it('hands over a tool call\'s input as it is written: empty when the call begins, then all of it so far with each piece', async () => {
    const pool = new SessionPool(), written: string[] = [], order: string[] = []
    async function* events() {
      yield { type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', name: 'mcp__engram__book_table' } } }
      for (const piece of ['{"say":"자리', ' 잡을게요.",', '"when":"19:00"}']) yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: piece } } }
    }
    try {
      await pool.run(job('Task', { onInput: text => { written.push(text); order.push('input') }, onReset: tool => { if (tool === 'book_table') order.push('begun') } }), { sdk: streamingSdk(events), binary: 'claude', workdir: 'C:/tmp', model: 'fixture' })
      expect(written).toEqual(['', '{"say":"자리', '{"say":"자리 잡을게요.",', '{"say":"자리 잡을게요.","when":"19:00"}', ''])
      expect(order.slice(0, 2)).toEqual(['begun', 'input'])
    } finally { pool.closeAll() }
  })

  it('hands each piece over as it comes, and starts over after a tool call', async () => {
    const pool = new SessionPool()
    const spec = { sdk: streamingSdk(), binary: 'claude', workdir: 'C:/tmp', model: 'sonnet' }
    const pieces: string[] = []
    const resetTools: unknown[] = []
    const result = await pool.run(job('Task: anything', { sessionKey: 'k', onToken: (text) => pieces.push(text), onReset: tool => resetTools.push(tool) }), spec)
    expect(result.answer).toBe('The answer is 42.')
    expect(pieces).toEqual(['Let me look. ', 'The ', 'answer ', 'is 42.'])
    expect(resetTools).toEqual(['keep_in_mind'])
    pool.closeAll()
  })
})

describe('a spare session for the next bot', () => {
  it('reserves explicitly warmed folders and refuses sharing across bots, workspaces and accounts', async () => {
    const { sdk, processes, optionsSeen } = fakeSdk([])
    const pool = new SessionPool(), base = { sdk, binary: 'claude', workdir: 'C:/tmp', model: 'fixture' }
    const work = join(tmpdir(), 'engram-spare-fixture')
    const hands = (cwd: string): NativeTools => ({ cwd, readRoots: [cwd], decide: async () => ({ behavior: 'allow' }) })
    try {
      await pool.run(job('First', { sessionKey: 'a', native: hands(join(work, 'bot-a')) }), base)
      expect(processes()).toBe(1)
      pool.warm(base, job('', { native: hands(join(work, 'spare-1')) }))
      expect(processes()).toBe(2)
      const folder = pool.claimWorkFolder('bot-b', join(work, 'bot-b'))
      expect(folder.startsWith(join(work, 'spare-'))).toBe(true)
      expect(pool.claimWorkFolder('bot-b', join(work, 'bot-b'))).toBe(folder)
      expect(pool.claimWorkFolder('bot-c', join(work, 'bot-c'))).toBe(join(work, 'bot-c'))
      expect(pool.claimWorkFolder('bot-d', join(work, 'other-vault', 'bot-d'))).toBe(join(work, 'other-vault', 'bot-d'))
      await pool.run(job('Second', { sessionKey: 'b', native: hands(folder) }), base)
      expect(processes()).toBe(2)
      pool.warm(base, job('', { native: hands(join(work, 'spare-2')) }))
      expect(optionsSeen[1]!['cwd']).toBe(folder)
      expect(pool.claimWorkFolder('bot-c', join(work, 'bot-c'))).not.toBe(folder)
      expect(pool.claimWorkFolder('bot-c', join(work, 'bot-c')).startsWith(join(work, 'spare-'))).toBe(true)
      const next = pool.claimWorkFolder('bot-c', join(work, 'bot-c'))
      await pool.run(job('Another account', { sessionKey: 'c', native: hands(next) }), { ...base, env: { CLAUDE_CONFIG_DIR: 'another-profile' } })
      expect(processes()).toBe(4)
      expect(optionsSeen[3]!['env']).toEqual({ CLAUDE_CONFIG_DIR: 'another-profile', BASH_MAX_OUTPUT_LENGTH: '8000' })
      expect(pool.spareReady).toBe(false)
    } finally { pool.closeAll() }
  })
})

describe('a spare opened before any bot', () => {
  it('is taken by the first bot without creating a second preparation path', async () => {
    const { sdk, processes, optionsSeen } = fakeSdk([])
    const pool = new SessionPool(), base = { sdk, binary: 'claude', workdir: 'C:/tmp', model: 'fixture' }
    const work = join(tmpdir(), 'engram-spare-fixture')
    const hands = (cwd: string): NativeTools => ({ cwd, readRoots: [cwd], decide: async () => ({ behavior: 'allow' }) })
    try {
      pool.warm(base, job('', { native: hands(join(work, 'spare-0')) }))
      expect(processes()).toBe(1)
      expect(pool.spareReady).toBe(true)
      const folder = pool.claimWorkFolder('bot-a', join(work, 'bot-a'))
      expect(folder).toBe(join(work, 'spare-0'))
      await pool.run(job('First', { sessionKey: 'a', native: hands(folder) }), base)
      expect(optionsSeen[0]!['cwd']).toBe(folder)
      expect(processes()).toBe(1)
      expect(pool.spareReady).toBe(false)
    } finally { pool.closeAll() }
  })

  it('opens neither a spare nor a room session while busy work holds every live slot, however often it is warmed, and warms as soon as a slot frees', () => {
    const { sdk, processes } = fakeSdk([]), pool = new SessionPool(), close = vi.fn()
    const spec = { sdk, binary: 'claude', workdir: 'C:/tmp', model: 'fixture' }
    const hands = { cwd: 'C:/work/spare-lantern', readRoots: [], decide: async () => ({ behavior: 'allow' as const }) }
    const load = Array.from({ length: liveCap(workerPool) }, () => ({ process: { busy: true, lastUsed: 0 }, close }))
    countLive(() => load)
    try {
      for (let round = 0; round < 3; round++) {
        pool.warm(spec, job('', { native: hands }))
        pool.open(job('', { sessionKey: 'system:lantern-room' }), spec)
        sweepSessions()
      }
      expect(processes()).toBe(0)
      expect(pool.spareReady).toBe(false)
      load.pop()
      pool.warm(spec, job('', { native: hands }))
      expect(processes()).toBe(1)
      expect(pool.spareReady).toBe(true)
      load.pop()
      pool.open(job('', { sessionKey: 'system:lantern-room' }), spec)
      expect(processes()).toBe(2)
      expect(close).not.toHaveBeenCalled()
    } finally { load.length = 0; pool.closeAll() }
  })

  it('replaces an expired spare instead of leaving preparation permanently blocked', () => {
    const { sdk, processes } = fakeSdk([]), pool = new SessionPool()
    const spec = { sdk, binary: 'claude', workdir: 'C:/tmp', model: 'fixture' }
    const hands = { cwd: 'C:/work/spare-old', readRoots: [], decide: async () => ({ behavior: 'allow' as const }) }
    try {
      pool.warm(spec, job('', { native: hands }))
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61 * 60_000)
      expect(pool.spareReady).toBe(false)
      pool.warm(spec, job('', { native: { ...hands, cwd: 'C:/work/spare-new' } }))
      expect(processes()).toBe(2)
      expect(pool.claimWorkFolder('next', 'C:/work/next')).toBe('C:/work/spare-new')
    } finally { pool.closeAll(); vi.restoreAllMocks() }
  })
})

it('keeps the live runtime beyond forty turns instead of discarding its context', async () => {
  const { sdk, processes } = fakeSdk([])
  const pool = new SessionPool()
  try {
    for (let i = 0; i < 42; i++) await pool.run(job(`Turn ${i}`, { sessionKey: 'long' }), { sdk, binary: 'claude', workdir: 'C:/tmp', model: 'fixture' })
    expect(processes()).toBe(1)
  } finally { pool.closeAll() }
})

describe('a message said while the model is writing', () => {
  it('interrupts the call under way and has the model read the message next, in the same turn', async () => {
    let interrupts = 0, interrupted = (): void => {}
    const stopped = new Promise<void>(go => { interrupted = go })
    const users: string[] = []
    const sdk: SessionSdk = {
      createSdkMcpServer: (options) => options,
      tool: (name, description, shape, handler) => ({ name, description, shape, handler }),
      query: ({ prompt }) => {
        async function* run(): AsyncGenerator<{ type: string; [key: string]: unknown }> {
          for await (const message of prompt) {
            users.push(String(message.message.content))
            if (users.length === 1) {
              yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '목록을 모으는 중' } } }
              await stopped
              yield { type: 'result', subtype: 'error_during_execution', result: '' }
            } else {
              yield { type: 'assistant', message: { content: [{ type: 'text', text: '통영도 넣었어요.' }] } }
              yield { type: 'result', subtype: 'success', result: '통영도 넣었어요.' }
            }
          }
        }
        const stream = run() as AsyncGenerator<{ type: string }> & { interrupt(): Promise<unknown> }
        stream.interrupt = async () => { interrupts++; interrupted() }
        return stream
      },
    }
    const pool = new SessionPool(), resets: unknown[] = []
    let steer: ((text: string) => Promise<boolean>) | null = null
    try {
      const result = pool.run(job('거제 캠핑장 찾아줘', { onToken: () => { void steer?.('"통영도 같이"') }, onSteerable: live => { steer = live }, onReset: tool => resets.push(tool) }), { sdk, binary: 'claude', workdir: 'C:/tmp', model: 'fixture' })
      expect(await result).toEqual({ answer: '통영도 넣었어요.' })
      expect(interrupts).toBe(1)
      expect(users).toEqual(['거제 캠핑장 찾아줘', '"통영도 같이"'])
      expect(resets).toEqual([])
      expect(steer).toBeNull()
    } finally { pool.closeAll() }
  })

  it('a message said before the model has started still cuts that first call once it starts, so no answer to the old ask is written', async () => {
    let started = false, cutLive = 0, early = 0
    const users: string[] = [], written: string[] = []
    const sdk: SessionSdk = {
      createSdkMcpServer: (options) => options,
      tool: (name, description, shape, handler) => ({ name, description, shape, handler }),
      query: ({ prompt }) => {
        let cut = false
        async function* run(): AsyncGenerator<{ type: string; [key: string]: unknown }> {
          for await (const message of prompt) {
            users.push(String(message.message.content))
            if (users.length === 1) {
              await new Promise(go => setTimeout(go, 5))
              started = true
              yield { type: 'stream_event', event: { type: 'message_start' } }
              await new Promise(go => setTimeout(go, 5))
              if (cut) { yield { type: 'result', subtype: 'error_during_execution', result: '' }; continue }
              written.push('여수 야경 명소만 골랐어요.')
              yield { type: 'assistant', message: { content: [{ type: 'text', text: '여수 야경 명소만 골랐어요.' }] } }
              yield { type: 'result', subtype: 'success', result: '여수 야경 명소만 골랐어요.' }
            } else {
              written.push('순천만도 함께 골랐어요.')
              yield { type: 'assistant', message: { content: [{ type: 'text', text: '순천만도 함께 골랐어요.' }] } }
              yield { type: 'result', subtype: 'success', result: '순천만도 함께 골랐어요.' }
            }
          }
        }
        const stream = run() as AsyncGenerator<{ type: string }> & { interrupt(): Promise<unknown> }
        stream.interrupt = async () => { if (started) { cutLive++; cut = true } else early++ }
        return stream
      },
    }
    const pool = new SessionPool()
    let said = false
    try {
      const result = pool.run(job('여수 야경 명소 골라줘', { onSteerable: live => { if (live && !said) { said = true; void live('"순천만도 넣어 줘"') } } }), { sdk, binary: 'claude', workdir: 'C:/tmp', model: 'fixture' })
      expect(await result).toEqual({ answer: '순천만도 함께 골랐어요.' })
      expect({ cutLive, early }).toEqual({ cutLive: 1, early: 0 })
      expect(written).toEqual(['순천만도 함께 골랐어요.'])
      expect(users).toEqual(['여수 야경 명소 골라줘', '"순천만도 넣어 줘"'])
    } finally { pool.closeAll() }
  })

  it('a second change said after a cut call returns but before the next call starts still cuts that next call, so the lead answers only the newest scope', async () => {
    let live = false, cutLive = 0, early = 0, steer: ((text: string) => Promise<boolean>) | null = null
    const users: string[] = [], written: string[] = []
    const sdk: SessionSdk = {
      createSdkMcpServer: (options) => options,
      tool: (name, description, shape, handler) => ({ name, description, shape, handler }),
      query: ({ prompt }) => {
        let cut = false
        async function* run(): AsyncGenerator<{ type: string; [key: string]: unknown }> {
          for await (const message of prompt) {
            users.push(String(message.message.content))
            cut = false
            if (users.length === 3) {
              written.push('강릉 빵집만 골랐어요.')
              yield { type: 'assistant', message: { content: [{ type: 'text', text: '강릉 빵집만 골랐어요.' }] } }
              yield { type: 'result', subtype: 'success', result: '강릉 빵집만 골랐어요.' }
              continue
            }
            if (users.length === 2) {
              void steer?.('"아니 강릉 빵집으로 바꿔"')
              await new Promise(go => setTimeout(go, 5))
            }
            live = true
            yield { type: 'stream_event', event: { type: 'message_start' } }
            if (users.length === 1) void steer?.('"속초 카페도 봐 줘"')
            await new Promise(go => setTimeout(go, 5))
            live = false
            if (cut) { yield { type: 'result', subtype: 'error_during_execution', result: '' }; continue }
            const old = users.length === 1 ? '속초 맛집만 골랐어요.' : '속초 카페도 골랐어요.'
            written.push(old)
            yield { type: 'assistant', message: { content: [{ type: 'text', text: old }] } }
            yield { type: 'result', subtype: 'success', result: old }
          }
        }
        const stream = run() as AsyncGenerator<{ type: string }> & { interrupt(): Promise<unknown> }
        stream.interrupt = async () => { if (live) { cutLive++; cut = true } else early++ }
        return stream
      },
    }
    const pool = new SessionPool()
    try {
      const result = pool.run(job('속초 맛집 골라줘', { onSteerable: next => { steer = next } }), { sdk, binary: 'claude', workdir: 'C:/tmp', model: 'fixture' })
      expect(await result).toEqual({ answer: '강릉 빵집만 골랐어요.' })
      expect({ cutLive, early }).toEqual({ cutLive: 2, early: 0 })
      expect(written).toEqual(['강릉 빵집만 골랐어요.'])
      expect(users).toEqual(['속초 맛집 골라줘', '"속초 카페도 봐 줘"', '"아니 강릉 빵집으로 바꿔"'])
    } finally { pool.closeAll() }
  })

  it('passes the cut message on only once the cut call\'s commands are gone, so a command the next call runs is never ended with them', async () => {
    runtime.order.length = 0
    let steer: ((text: string) => Promise<boolean>) | null = null
    const sdk: SessionSdk = {
      createSdkMcpServer: (options) => options,
      tool: (name, description, shape, handler) => ({ name, description, shape, handler }),
      query: ({ prompt, options }) => {
        (options?.['spawnClaudeCodeProcess'] as (spawn: unknown) => unknown)({})
        let calls = 0
        async function* run(): AsyncGenerator<{ type: string; [key: string]: unknown }> {
          for await (const message of prompt) {
            runtime.order.push(`call: ${String(message.message.content)}`)
            if (++calls === 1) {
              yield { type: 'stream_event', event: { type: 'message_start' } }
              await (options?.['canUseTool'] as (name: string, input: unknown, call: { signal: AbortSignal; toolUseID: string }) => Promise<unknown>)('Bash', { command: 'python gardens.py' }, { signal: new AbortController().signal, toolUseID: 'g1' })
              await steer!('"only the ones near the river"')
              yield { type: 'result', subtype: 'error_during_execution', result: '' }
              continue
            }
            yield { type: 'assistant', message: { content: [{ type: 'text', text: 'Two riverside gardens.' }] } }
            yield { type: 'result', subtype: 'success', result: 'Two riverside gardens.' }
          }
        }
        const stream = run() as AsyncGenerator<{ type: string }> & { interrupt(): Promise<unknown> }
        stream.interrupt = async () => { runtime.order.push('interrupt') }
        return stream
      },
    }
    const pool = new SessionPool()
    try {
      expect(await pool.run(job('Find public gardens', { onSteerable: next => { steer = next }, native: { cwd: 'C:/work/gardens', readRoots: [], decide: async () => ({ behavior: 'allow' }) } }), { sdk, binary: 'claude', workdir: 'C:/tmp', model: 'fixture' })).toEqual({ answer: 'Two riverside gardens.' })
      expect(runtime.order).toEqual(['call: Find public gardens', 'interrupt', 'ending', 'ended', 'call: "only the ones near the river"'])
    } finally { pool.closeAll() }
  })

  it('passes a message said over a call that ran no command on as soon as the call reports, with no scan for commands, whatever the message asks', async () => {
    for (const words of ['make it the bakery instead', 'add the bakery too', 'what time is it in Lisbon?']) {
      runtime.order.length = 0
      let steer: ((text: string) => Promise<boolean>) | null = null
      const sdk: SessionSdk = {
        createSdkMcpServer: (options) => options,
        tool: (name, description, shape, handler) => ({ name, description, shape, handler }),
        query: ({ prompt, options }) => {
          (options?.['spawnClaudeCodeProcess'] as (spawn: unknown) => unknown)({})
          let calls = 0
          async function* run(): AsyncGenerator<{ type: string; [key: string]: unknown }> {
            for await (const message of prompt) {
              runtime.order.push(`call: ${String(message.message.content)}`)
              if (++calls === 1) {
                yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'The florist opens at ' } } }
                await steer!(words)
                runtime.order.push('reported')
                yield { type: 'result', subtype: 'error_during_execution', result: '' }
                continue
              }
              yield { type: 'assistant', message: { content: [{ type: 'text', text: `Done: ${words}` }] } }
              yield { type: 'result', subtype: 'success', result: `Done: ${words}` }
            }
          }
          const stream = run() as AsyncGenerator<{ type: string }> & { interrupt(): Promise<unknown> }
          stream.interrupt = async () => { runtime.order.push('interrupt') }
          return stream
        },
      }
      const pool = new SessionPool()
      try {
        expect(await pool.run(job('Which shops open early?', { onSteerable: next => { steer = next }, native: { cwd: 'C:/work/shops', readRoots: [], decide: async () => ({ behavior: 'allow' }) } }), { sdk, binary: 'claude', workdir: 'C:/tmp', model: 'fixture' })).toEqual({ answer: `Done: ${words}` })
        expect(runtime.order).toEqual(['call: Which shops open early?', 'interrupt', 'reported', `call: ${words}`])
      } finally { pool.closeAll() }
    }
  })

  it('hands every message said before the interrupted call returns to the model as one input, so the turn answers all of them', async () => {
    let interrupts = 0, interrupted = (): void => {}
    const stopped = new Promise<void>(go => { interrupted = go })
    const users: string[] = []
    const sdk: SessionSdk = {
      createSdkMcpServer: (options) => options,
      tool: (name, description, shape, handler) => ({ name, description, shape, handler }),
      query: ({ prompt }) => {
        async function* run(): AsyncGenerator<{ type: string; [key: string]: unknown }> {
          for await (const message of prompt) {
            const content = String(message.message.content)
            users.push(content)
            if (users.length === 1) {
              yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '도서관 목록 보는 중' } } }
              await stopped
              yield { type: 'result', subtype: 'error_during_execution', result: '' }
            } else {
              yield { type: 'assistant', message: { content: [{ type: 'text', text: content }] } }
              yield { type: 'result', subtype: 'success', result: content }
            }
          }
        }
        const stream = run() as AsyncGenerator<{ type: string }> & { interrupt(): Promise<unknown> }
        stream.interrupt = async () => { interrupts++ }
        return stream
      },
    }
    const pool = new SessionPool()
    let steer: ((text: string) => Promise<boolean>) | null = null
    try {
      const result = pool.run(job('세종 도서관 찾아줘', { onToken: () => { void steer?.('"주말에 여는 곳만"').then(() => steer?.('"대전도 봐 줘"')).then(() => interrupted()) }, onSteerable: live => { steer = live } }), { sdk, binary: 'claude', workdir: 'C:/tmp', model: 'fixture' })
      expect(await result).toEqual({ answer: '"주말에 여는 곳만"\n\n"대전도 봐 줘"' })
      expect(interrupts).toBe(1)
      expect(users).toEqual(['세종 도서관 찾아줘', '"주말에 여는 곳만"\n\n"대전도 봐 줘"'])
    } finally { pool.closeAll() }
  })

  it('cuts at any moment it is asked to, a running tool call included, because the session loop is the one that keeps a message for a running call', async () => {
    let steer: ((text: string) => Promise<boolean>) | null = null
    let answer: Promise<boolean> | undefined
    const pool = new SessionPool()
    const log: string[] = []
    const fake = fakeSdk(log)
    const tools = [{ name: 'search_memory', description: 'search', argsSchema: { type: 'object', properties: {} }, run: async () => { answer ??= steer!('"그만 찾아도 돼"'); return 'found' } }]
    try {
      const result = await pool.run(job('Task', { tools, onSteerable: live => { steer = live } }), { sdk: fake.sdk, binary: 'claude', workdir: 'C:/tmp', model: 'fixture' })
      expect(await answer).toBe(true)
      expect(log).toEqual(['user: Task', 'user: "그만 찾아도 돼"'])
      expect(result.answer).toBe('the tool said found')
    } finally { pool.closeAll() }
  })
})

describe('the small tier never thinks', () => {
  it('turns thinking off in the request body as well as in the option, and only for the tier that asks for none', async () => {
    const { sdk, optionsSeen } = fakeSdk([])
    const pool = new SessionPool(), spec = { sdk, binary: 'claude', workdir: 'C:/tmp', model: 'fixture', env: { HOME: 'kept' } }
    const small = claudeTiers().small.effort, big = claudeTiers().big.effort
    try {
      await pool.run(job('Sort the parcels', { sessionKey: 'small', effort: small }), spec)
      await pool.run(job('Draft the manifest', { sessionKey: 'big', effort: big }), spec)
      expect(small).toBe('none')
      expect(optionsSeen[0]).toMatchObject({ thinking: { type: 'disabled' }, env: { HOME: 'kept', CLAUDE_CODE_EXTRA_BODY: '{"thinking":{"type":"disabled"}}' } })
      expect(optionsSeen[0]).not.toHaveProperty('effort')
      expect(optionsSeen[1]).toMatchObject({ effort: big, env: { HOME: 'kept' } })
      expect(optionsSeen[1]!['env']).not.toHaveProperty('CLAUDE_CODE_EXTRA_BODY')
      expect(claudeEnv(undefined, small)).toMatchObject({ ...process.env, CLAUDE_CODE_EXTRA_BODY: '{"thinking":{"type":"disabled"}}' })
      expect(claudeEnv(undefined, big)).toBeUndefined()
    } finally { pool.closeAll() }
  })
  it('reports the thinking tokens of a call to the job', async () => {
    const sdk: SessionSdk = { ...fakeSdk([]).sdk, query: ({ prompt }) => {
      async function* run(): AsyncGenerator<{ type: string; [key: string]: unknown }> {
        for await (const sent of prompt) {
          if (!sent.message.content) continue
          yield { type: 'stream_event', event: { type: 'message_delta', usage: { output_tokens: 90, output_tokens_details: { thinking_tokens: 41 } } } }
          yield { type: 'result', subtype: 'success', result: 'done' }
        }
      }
      return Object.assign(run(), { interrupt: async () => undefined }) as ReturnType<SessionSdk['query']>
    } }
    const pool = new SessionPool(), onThinking = vi.fn()
    try {
      await pool.run(job('Count the crates', { onThinking }), { sdk, binary: 'claude', workdir: 'C:/tmp', model: 'fixture' })
      expect(onThinking.mock.calls).toEqual([[41]])
    } finally { pool.closeAll() }
  })
})

describe('a room that is shown gets its session before the first message', () => {
  const spec = (sdk: SessionSdk) => ({ sdk, binary: 'claude', workdir: 'C:/tmp', model: 'fixture' })
  it('opens one session when shown, sends nothing, and the first turn runs in it', async () => {
    const log: string[] = []
    const { sdk, processes } = fakeSdk(log)
    const pool = new SessionPool()
    try {
      pool.open(job('', { sessionKey: 'system:ledger-room' }), spec(sdk))
      pool.open(job('', { sessionKey: 'system:ledger-room' }), spec(sdk))
      expect(processes()).toBe(1)
      expect(log).toEqual([])
      const result = await pool.run(job('Which shelf holds the ferry receipts?', { sessionKey: 'system:ledger-room' }), spec(sdk))
      expect(processes()).toBe(1)
      expect(result.answer).toBe('the tool said notes on Which shelf holds the ferry receipts?')
      expect(timingLog).toHaveBeenCalledWith('engine-claude', 'system:ledger-room takes its warm session')
    } finally { pool.closeAll() }
  })
  it('replaces the warm session when the first turn needs another shape', async () => {
    const { sdk, processes } = fakeSdk([])
    const pool = new SessionPool()
    try {
      pool.open(job('', { sessionKey: 'system:atlas-room' }), spec(sdk))
      await pool.run(job('Where is the harbour map?', { sessionKey: 'system:atlas-room', system: 'other rules' }), spec(sdk))
      expect(processes()).toBe(2)
    } finally { pool.closeAll() }
  })
  it('keeps the three rooms shown last warm, and never closes one that has talked', async () => {
    const { sdk, processes } = fakeSdk([])
    const pool = new SessionPool()
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      await pool.run(job('Hello', { sessionKey: 'system:talked' }), spec(sdk))
      for (const room of ['one', 'two', 'three', 'four']) { vi.advanceTimersByTime(1_000); pool.open(job('', { sessionKey: `system:${room}` }), spec(sdk)) }
      expect(WARM_ROOMS).toBe(3)
      expect(processes()).toBe(5)
      for (const room of ['talked', 'two', 'three', 'four']) await pool.run(job('Hi', { sessionKey: `system:${room}` }), spec(sdk))
      expect(processes()).toBe(5)
      await pool.run(job('Hi', { sessionKey: 'system:one' }), spec(sdk))
      expect(processes()).toBe(6)
    } finally { vi.useRealTimers(); pool.closeAll() }
  })
})
