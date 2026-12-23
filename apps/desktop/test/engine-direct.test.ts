import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DESK_PLAN_SCHEMA, UTILITY_BASE, type EngineCwd, type EngineEvent, type EngineJobInput } from 'core'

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
import { claudeSchema } from '../src/main/engine-direct.js'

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

type Node = Record<string, unknown>
function nodes(schema: unknown): Node[] {
  if (Array.isArray(schema)) return schema.flatMap(nodes)
  if (!schema || typeof schema !== 'object') return []
  const node = schema as Node
  const children = Object.entries(node).flatMap(([key, value]) => ['properties', '$defs', 'definitions'].includes(key) ? Object.values(value as Node).flatMap(nodes) : ['enum', 'const', 'required', 'default'].includes(key) ? [] : nodes(value))
  return [node, ...children]
}
const CLAUDE_REFUSED = ['minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'maxItems', 'uniqueItems', 'oneOf', 'not']
const OPENAI_REFUSED = ['allOf', 'not', 'if', 'then', 'else', 'dependentRequired', 'dependentSchemas', 'patternProperties']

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
      model: 'gateway-claude', max_tokens: 16000,
      system: [{ type: 'text', text: UTILITY_BASE, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: PROMPT }],
      output_config: { format: { type: 'json_schema', schema: SCHEMA } },
      thinking: { type: 'disabled' },
    })
  })

  it('sends the model the connection was saved and checked with on both vendors, and the tier model when none was saved', async () => {
    answer = claudeReply('{"crates":5,"note":"west"}')
    await collect(engines.claude().run(job()))
    answer = codexReply('{"crates":5,"note":"west"}')
    await collect(engines.codex().run(job()))
    fake.connections = { claude: { ...fake.connections['claude']!, model: '' }, codex: { ...fake.connections['codex']!, model: '' } }
    answer = claudeReply('{"crates":6,"note":"south"}')
    await collect(engines.claude().run(job()))
    answer = codexReply('{"crates":6,"note":"south"}')
    await collect(engines.codex().run(job()))
    expect(heard.map(call => (call.body as { model: string }).model)).toEqual(['gateway-claude', 'gateway-gpt', 'claude-haiku-5-5', 'gpt-6-luna'])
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
    [429, { type: 'error', error: { type: 'rate_limit_error', message: 'Number of request tokens has exceeded your per-minute rate limit' } }, 'rate'],
    [429, { error: { message: 'You exceeded your current quota, please check your plan', type: 'insufficient_quota', code: 'insufficient_quota' } }, 'quota'],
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

describe('the schema each vendor is sent', () => {
  it('sends Claude the desk plan schema with no keyword its structured outputs refuse', async () => {
    answer = claudeReply('{"say":null,"vision":false,"done":true,"actions":[]}')
    expect(await collect(engines.claude().run(job({ jsonSchema: DESK_PLAN_SCHEMA })))).toHaveLength(1)
    const sent = nodes((heard[0]!.body as { output_config: { format: { schema: unknown } } }).output_config.format.schema)
    expect(sent.flatMap(node => Object.keys(node).filter(key => CLAUDE_REFUSED.includes(key)))).toEqual([])
    expect(sent.filter(node => typeof node['minItems'] === 'number' && node['minItems'] > 1)).toEqual([])
    expect(sent.filter(node => node['type'] === 'object').every(node => node['additionalProperties'] === false)).toBe(true)
    expect(sent.find(node => node['pattern'])).toMatchObject({ pattern: '^c[0-9]{1,5}$' })
  })

  it('sends ChatGPT the desk plan schema strict, with every key required and none it refuses', async () => {
    answer = codexReply('{"say":null,"vision":false,"done":true,"actions":[]}')
    expect(await collect(engines.codex().run(job({ jsonSchema: DESK_PLAN_SCHEMA })))).toHaveLength(1)
    const sent = nodes((heard[0]!.body as { text: { format: { schema: unknown } } }).text.format.schema)
    expect(sent.flatMap(node => Object.keys(node).filter(key => OPENAI_REFUSED.includes(key)))).toEqual([])
    for (const node of sent.filter(one => one['type'] === 'object')) {
      expect(node['additionalProperties']).toBe(false)
      expect([...node['required'] as string[]].sort()).toEqual(Object.keys(node['properties'] as Node).sort())
    }
  })

  it('drops the bounds Claude refuses from any schema and keeps names, values and nesting', () => {
    const harvest = {
      type: 'object', required: ['maxLength', 'baskets'],
      properties: {
        maxLength: { type: 'string', minLength: 2, maxLength: 9, enum: ['fig', 'plum'] },
        baskets: { type: 'array', minItems: 3, maxItems: 8, uniqueItems: true, items: { $ref: '#/$defs/basket' } },
        weight: { oneOf: [{ type: 'number', minimum: 0.5, exclusiveMaximum: 40, multipleOf: 0.5 }, { type: 'null' }] },
        rows: { type: 'array', minItems: 1, items: { type: 'integer', maximum: 12, exclusiveMinimum: 0 } },
      },
      $defs: { basket: { type: 'object', properties: { fruit: { type: 'string', default: 'pear' } }, additionalProperties: true } },
    }
    expect(claudeSchema(harvest)).toEqual({
      type: 'object', required: ['maxLength', 'baskets'], additionalProperties: false,
      properties: {
        maxLength: { type: 'string', enum: ['fig', 'plum'] },
        baskets: { type: 'array', items: { $ref: '#/$defs/basket' } },
        weight: { anyOf: [{ type: 'number' }, { type: 'null' }] },
        rows: { type: 'array', minItems: 1, items: { type: 'integer' } },
      },
      $defs: { basket: { type: 'object', properties: { fruit: { type: 'string', default: 'pear' } }, additionalProperties: false } },
    })
  })
})

describe('a provider error that repeats the key', () => {
  const echoes: [string, Answer][] = [
    ['a 401 whose message quotes the key', json(401, { error: { type: 'authentication_error', message: `Invalid x-api-key: ${KEY}` } })],
    ['a 400 whose message quotes the key twice', json(400, { error: { type: 'invalid_request_error', message: `key ${KEY} rejected; Bearer ${KEY} is not valid here` } })],
    ['a 401 with a plain text body quoting the key', (_, res) => { res.writeHead(401, { 'content-type': 'text/plain' }); res.end(`denied for ${KEY}`) }],
  ]

  it.each(echoes)('keeps the key out of the error and the log for %s', async (_, reply) => {
    answer = reply
    for (const provider of ['claude', 'codex'] as const) {
      const events = await collect(engines[provider]().run(job()))
      expect(events).toHaveLength(1)
      expect(events[0]).toMatchObject({ type: 'error' })
      expect(JSON.stringify(events)).not.toContain(KEY)
    }
    expect(fake.flog.mock.calls.map(args => args.join(' ')).join('\n')).not.toContain(KEY)
  })

  it('hides a key saved with stray spaces when the gateway echoes it trimmed or encoded', async () => {
    const padded = ' sk-orchard/9 b+ '
    fake.connections['claude'] = { ...fake.connections['claude']!, key: padded }
    answer = json(401, { error: { message: `bad key ${padded.trim()} (${encodeURIComponent(padded.trim())})` } })
    const events = await collect(engines.claude().run(job()))
    expect(JSON.stringify(events)).not.toMatch(/sk-orchard\/9 b\+|sk-orchard%2F9%20b%2B/)
    expect(events).toEqual([{ type: 'error', message: 'bad key [hidden] ([hidden])', kind: 'auth' }])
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
