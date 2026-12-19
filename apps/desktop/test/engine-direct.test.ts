import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UTILITY_BASE, type EngineCwd, type EngineEvent, type EngineJobInput } from 'core'

const fake = vi.hoisted(() => ({ connections: {} as Record<string, { baseUrl: string; model: string; key: string } | null>, binary: vi.fn(() => 'fixture-runtime'), flog: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => '' }, net: { fetch: (url: string, init: RequestInit) => fetch(url, init) }, safeStorage: {} }))
vi.mock('../src/main/flog.js', () => ({ flog: fake.flog }))
vi.mock('../src/main/brain-connections.js', async (original) => ({
  ...await original<typeof import('../src/main/brain-connections.js')>(),
  loadBrainConnections: async () => ({}),
  brainConnection: (provider: string) => fake.connections[provider] ?? null,
}))
vi.mock('../src/main/engine-cloud.js', async (original) => ({ ...await original<typeof import('../src/main/engine-cloud.js')>(), codexBinary: fake.binary }))
import { ClaudeEngine, type ClaudeInputs } from '../src/main/engine-claude.js'
import { CodexEngine } from '../src/main/engine-codex.js'
import { SessionPool } from '../src/main/engine-claude-session.js'

const KEY = 'sk-orchard-7f3a9c'
const SCHEMA = { type: 'object', additionalProperties: false, required: ['crates', 'note'], properties: { crates: { type: 'integer' }, note: { type: 'string' } } }
const PROMPT = 'Count the apple crates in this ledger line: "Monday, north row, 14 crates".'

interface Heard { path: string; headers: IncomingMessage['headers']; body: Record<string, unknown>; closed: Promise<void> }
type Answer = (heard: Heard, res: ServerResponse) => void

let server: Server
let heard: Heard[]
let answer: Answer
let arrived: () => void
let arrival: Promise<void>

beforeEach(async () => {
  heard = []
  arrival = new Promise(go => { arrived = go })
  server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const closed = new Promise<void>(go => res.on('close', () => go()))
    const one = { path: req.url ?? '', headers: req.headers, body: JSON.parse(raw) as Record<string, unknown>, closed }
    heard.push(one)
    arrived()
    answer(one, res)
  })
  await new Promise<void>(go => server.listen(0, '127.0.0.1', go))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  fake.connections = { claude: { baseUrl: base, model: 'gateway-claude', key: KEY }, codex: { baseUrl: `${base}/v1`, model: 'gateway-gpt', key: KEY } }
  fake.flog.mockClear()
})
afterEach(async () => { server.closeAllConnections(); await new Promise(go => server.close(go)) })

const json = (status: number, body: unknown): Answer => (_, res) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
const claudeReply = (text: string) => json(200, { type: 'message', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text }], usage: { input_tokens: 40, output_tokens: 9 } })
const codexReply = (text: string) => json(200, { status: 'completed', output: [{ type: 'reasoning', summary: [] }, { type: 'message', content: [{ type: 'output_text', text }] }], usage: { input_tokens: 40, output_tokens: 9 } })

function claudeInputs(): ClaudeInputs {
  return {
    binary: () => 'fixture-runtime', sdk: vi.fn(async () => ({ query: () => { throw new Error('the runtime must not start') } })), env: () => ({}), loadConnections: async () => undefined,
    hasConnection: () => true, connection: () => fake.connections['claude'] ?? null, fetch, clearConnection: async () => undefined, probeConnection: async () => ({ ok: true, status: 200 }),
    logTools: () => undefined, started: () => undefined, afterFirstSession: async () => undefined, sessions: new SessionPool(),
  }
}
const engines = { claude: () => new ClaudeEngine(claudeInputs(), 'grove'), codex: () => new CodexEngine('grove') }
const job = (extra: Partial<EngineJobInput> = {}): EngineJobInput => ({ prompt: PROMPT, workdir: '/orchard' as EngineCwd, jsonSchema: SCHEMA, ...extra })

async function collect(events: AsyncIterable<EngineEvent>): Promise<EngineEvent[]> {
  const out: EngineEvent[] = []
  for await (const event of events) out.push(event)
  return out
}

describe('a structured one-shot over a saved key connection', () => {
  it('posts the Claude messages call with the schema format, cached prefix and thinking off', async () => {
    answer = claudeReply('{"crates":14,"note":"north row"}')
    expect(await collect(engines.claude().run(job()))).toEqual([{ type: 'result', text: '{"crates":14,"note":"north row"}' }])
    expect(heard).toHaveLength(1)
    const [call] = heard
    expect(call!.path).toBe('/v1/messages')
    expect(call!.headers).toMatchObject({ 'x-api-key': KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' })
    expect(call!.body).toEqual({
      model: 'claude-haiku-5-5', max_tokens: 16000,
      system: [{ type: 'text', text: UTILITY_BASE, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: PROMPT }],
      output_config: { format: { type: 'json_schema', schema: SCHEMA } },
      thinking: { type: 'disabled' },
    })
  })

  it('puts a chosen effort into the Claude output settings', async () => {
    answer = claudeReply('{"crates":3,"note":"east"}')
    await collect(engines.claude().run(job({ effort: 'low' })))
    expect(heard[0]!.body).toMatchObject({ output_config: { format: { type: 'json_schema' }, effort: 'low' } })
    expect(heard[0]!.body).not.toHaveProperty('thinking')
  })

  it('posts the ChatGPT responses call with a strict schema format and a stable cache key', async () => {
    answer = codexReply('{"crates":14,"note":"north row"}')
    expect(await collect(engines.codex().run(job()))).toEqual([{ type: 'result', text: '{"crates":14,"note":"north row"}' }])
    const [call] = heard
    expect(call!.path).toBe('/v1/responses')
    expect(call!.headers).toMatchObject({ authorization: `Bearer ${KEY}`, 'content-type': 'application/json' })
    expect(call!.body).toEqual({
      model: 'gateway-gpt', instructions: UTILITY_BASE, input: PROMPT, store: false, prompt_cache_key: 'engram-utility',
      reasoning: { effort: 'low' },
      text: { format: { type: 'json_schema', name: 'answer', schema: SCHEMA, strict: true } },
    })
  })

  it('gives optional fields back the shape the schema asked for after the strict ChatGPT format', async () => {
    const loose = { type: 'object', additionalProperties: false, required: ['crates'], properties: { crates: { type: 'integer' }, note: { type: 'string' } } }
    answer = codexReply('{"crates":2,"note":null}')
    expect(await collect(engines.codex().run(job({ jsonSchema: loose })))).toEqual([{ type: 'result', text: '{"crates":2}' }])
    expect(heard[0]!.body).toMatchObject({ text: { format: { schema: { required: ['crates', 'note'], properties: { note: { anyOf: [{ type: 'string' }, { type: 'null' }] } } } } } })
  })

  it('sends the same instruction and prompt bytes to both vendors', async () => {
    answer = (one, res) => (one.path.endsWith('/responses') ? codexReply('{}') : claudeReply('{}'))(one, res)
    const prompt = 'Sort these three pear crates by weight: 12 kg, 9 kg, 15 kg.'
    await collect(engines.claude().run(job({ prompt })))
    await collect(engines.codex().run(job({ prompt })))
    const claude = heard[0]!.body as { system: { text: string }[]; messages: { content: string }[] }
    const codex = heard[1]!.body as { instructions: string; input: string }
    expect([claude.system[0]!.text, claude.messages[0]!.content]).toEqual([codex.instructions, codex.input])
  })

  it('stops the request in flight when the asker cancels and reports nothing', async () => {
    answer = () => undefined
    for (const provider of ['claude', 'codex'] as const) {
      arrival = new Promise(go => { arrived = go })
      const stop = new AbortController()
      const run = collect(engines[provider]().run(job({ signal: stop.signal })))
      await arrival
      stop.abort()
      expect(await run).toEqual([])
      await heard.at(-1)!.closed
    }
  })

  it('ends a request past its budget as a timeout', async () => {
    answer = () => undefined
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const run = collect(engines.claude().run(job({ timeoutMs: 5_000 })))
      await arrival
      await vi.advanceTimersByTimeAsync(5_000)
      expect(await run).toEqual([{ type: 'error', message: 'timed out after 5000ms', kind: 'timeout' }])
    } finally { vi.useRealTimers() }
  })

  it.each([
    [429, { type: 'error', error: { type: 'rate_limit_error', message: 'Number of request tokens has exceeded your per-minute rate limit' } }, 'quota'],
    [401, { error: { message: 'Incorrect API key provided', type: 'invalid_request_error', code: 'invalid_api_key' } }, 'auth'],
    [529, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, 'outage'],
  ] as const)('classifies an HTTP %i from either vendor', async (status, body, kind) => {
    answer = json(status, body)
    for (const provider of ['claude', 'codex'] as const) {
      expect(await collect(engines[provider]().run(job()))).toEqual([{ type: 'error', message: body.error.message, kind }])
    }
  })

  it('reports an answer that did not finish instead of passing on partial text', async () => {
    answer = json(200, { type: 'message', stop_reason: 'max_tokens', content: [{ type: 'text', text: '{"crates":' }] })
    expect(await collect(engines.claude().run(job()))).toEqual([{ type: 'error', message: 'answer ended as max_tokens', kind: 'unknown' }])
    answer = json(200, { status: 'incomplete', output: [{ type: 'message', content: [{ type: 'output_text', text: '{"crates":' }] }] })
    expect(await collect(engines.codex().run(job()))).toEqual([{ type: 'error', message: 'answer ended as incomplete', kind: 'unknown' }])
  })

  it('meters the call and never writes the key into the log', async () => {
    answer = claudeReply('{"crates":1,"note":"x"}')
    await collect(engines.claude().run(job()))
    answer = json(401, { error: { message: 'Incorrect API key provided' } })
    await collect(engines.codex().run(job()))
    const lines = fake.flog.mock.calls.map(args => args.join(' '))
    expect(lines.filter(line => line.startsWith('model-call') && line.includes('"phase":"end"'))).toHaveLength(2)
    expect(lines.join('\n')).not.toContain(KEY)
  })
})

describe('without a key connection', () => {
  it('keeps structured calls on the signed-in runtime', async () => {
    fake.connections = {}
    const inputs = claudeInputs()
    const query = vi.fn(() => (async function* () { yield { type: 'result', subtype: 'success', structured_output: { crates: 5, note: 'west' } } })())
    inputs.sdk = vi.fn(async () => ({ query }))
    expect(await collect(new ClaudeEngine(inputs, 'grove').run(job()))).toEqual([{ type: 'result', text: '{"crates":5,"note":"west"}' }])
    expect(query).toHaveBeenCalledOnce()
    expect(heard).toHaveLength(0)
  })

  it('keeps a plain one-shot on the runtime even with a key connection', async () => {
    const inputs = claudeInputs()
    const query = vi.fn(() => (async function* () { yield { type: 'result', subtype: 'success', result: 'fourteen crates' } })())
    inputs.sdk = vi.fn(async () => ({ query }))
    expect(await collect(new ClaudeEngine(inputs, 'grove').run({ prompt: PROMPT, workdir: '/orchard' as EngineCwd }))).toEqual([{ type: 'result', text: 'fourteen crates' }])
    expect(heard).toHaveLength(0)
  })
})
