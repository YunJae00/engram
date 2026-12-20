import { describe, expect, it, vi } from 'vitest'
import { AuthError } from 'core'
import { readAuthStatus } from '../src/main/engine-claude.js'
import { textOf } from '../src/main/engine-claude-session.js'
import { claudeBinary, codexBinary, unpackedPath, withHelpersOnPath } from '../src/main/engine-cloud.js'
import { StatusCache, STATUS_TTL_MS } from '../src/main/run-text.js'
import { cloudErrorKind } from '../src/main/usage-limit.js'
import { disableMcpOverrides, mcpListJson, readLoginStatus, restoreOptionalFields, strictSchema } from '../src/main/engine-codex.js'
import { openStepSchema } from '../../../packages/core/src/agent-prompt.js'
import { tmpVaultRoot } from '../../../packages/core/test/helpers.js'
import { botTools } from '../../../packages/core/src/bot-tools.js'
import { taskPlan } from '../../../packages/core/src/agent-plan.js'
import { initVault } from '../../../packages/core/src/vault.js'
import type { WebCourier } from '../../../packages/core/src/web-types.js'
import { CodexAccount } from '../src/main/codex-account.js'
vi.mock('electron', () => ({ app: { getPath: () => `${process.cwd()}/tmp/runtime-test-missing` }, net: {} }))

it('disables inherited MCP connections only through safely quoted invocation overrides', () => {
  expect(disableMcpOverrides(JSON.stringify([{ name: 'a.b', transport: { url: 'https://example.com' } }, { name: 'quoted"name', transport: { command: 'node' } }]))).toEqual(['mcp_servers={"a.b"={url="https://example.com",enabled=false},"quoted\\"name"={command="node",enabled=false}}'])
  expect(() => disableMcpOverrides('{}')).toThrow()
  expect(() => disableMcpOverrides('[{}]')).toThrow()
})

describe('readAuthStatus', () => {
  it('reads the runtime JSON, and treats anything else as not knowing', () => {
    expect(readAuthStatus('{"loggedIn":true,"email":"a@b.c"}')).toEqual({ installed: true, loggedIn: true, conclusive: true })
    expect(readAuthStatus('noise\n{"loggedIn":false}')).toEqual({ installed: true, loggedIn: false, conclusive: true })
    expect(readAuthStatus('command not found')).toEqual({ installed: true, loggedIn: false, conclusive: false })
  })
})

describe('mcpListJson', () => {
  const warning = 'WARNING: proceeding, even though we could not create PATH aliases: Refusing to create helper binaries under temporary dir "/tmp"\n'
  it('parses JSON stdout and leaves a stderr warning out of the document', () => {
    expect(mcpListJson({ code: 0, out: '[]\n', err: warning })).toBe('[]')
    expect(disableMcpOverrides(mcpListJson({ code: 0, out: '[{"name":"a","transport":{"command":"node"}}]', err: warning }))).toEqual(['mcp_servers={"a"={command="node",enabled=false}}'])
  })
  it('reports a stderr-only failure instead of parsing the warning as JSON', () => {
    expect(() => mcpListJson({ code: 1, out: '', err: 'not found\n' })).toThrow(/not found/)
    expect(() => mcpListJson({ code: null, out: '', err: '' })).toThrow('Could not read the ChatGPT tool configuration. Try again after checking the runtime.')
  })
  it('rejects malformed stdout even when stderr is empty', () => {
    expect(() => mcpListJson({ code: 0, out: '{', err: '' })).toThrow('Could not read the ChatGPT tool configuration. The runtime did not return a JSON list.')
    expect(() => mcpListJson({ code: 0, out: '', err: warning })).toThrow('Could not read the ChatGPT tool configuration. The runtime returned no JSON list.')
  })
})

describe('readLoginStatus', () => {
  it('reads the runtime wording, and a dead process as not knowing', () => {
    expect(readLoginStatus('Not logged in\n', 0).loggedIn).toBe(false)
    expect(readLoginStatus('Not logged in\n', 0).conclusive).toBe(true)
    expect(readLoginStatus('Logged in using ChatGPT\n', 0).loggedIn).toBe(true)
    expect(readLoginStatus('', null).conclusive).toBe(false)
  })
})

describe('cloudErrorKind', () => {
  it('tells a sign-in problem from a limit from a crash', () => {
    expect(cloudErrorKind('Not logged in. Please run login.')).toBe('auth')
    expect(cloudErrorKind('HTTP 401 unauthorized')).toBe('auth')
    expect(cloudErrorKind('rate limit exceeded, retry later')).toBe('rate')
    expect(cloudErrorKind('Third-party apps now draw from your extra usage')).not.toBe('quota')
    expect(cloudErrorKind('Credit service unavailable')).not.toBe('quota')
    expect(cloudErrorKind('Insufficient credits')).toBe('quota')
    expect(cloudErrorKind('segmentation fault')).not.toBe('auth')
  })
})

describe('bundled runtimes', () => {
  it('finds Codex but does not silently fall back to a bundled Claude', () => {
    expect(claudeBinary()).toBeNull()
    expect(codexBinary()).not.toBeNull()
  })
  it.skipIf(process.env['ENGRAM_CODEX_CATALOG_TEST'] !== '1')('reads the bundled runtime model catalog without creating a turn', async () => {
    const account = new CodexAccount(new AbortController().signal)
    try {
      const models = await account.models()
      expect(models.length).toBeGreaterThan(0)
      expect(models.every((row) => row.value.length > 0 && row.label.length > 0)).toBe(true)
      console.log('Runtime model catalog:', models.map((row) => row.label).join(', '))
    } finally { account.close() }
  }, 35000)
})

describe('StatusCache', () => {
  it('does not reuse or cache an old account probe after sign-in changes', async () => {
    const cache = new StatusCache()
    let finish!: (value: { installed: boolean; loggedIn: boolean; conclusive: boolean }) => void
    const old = cache.read(() => new Promise((resolve) => { finish = resolve }))
    cache.forget()
    const fresh = vi.fn(async () => ({ installed: true, loggedIn: false, conclusive: true }))
    expect((await cache.read(fresh)).loggedIn).toBe(false)
    finish({ installed: true, loggedIn: true, conclusive: true })
    await old
    expect((await cache.read(fresh)).loggedIn).toBe(false)
    expect(fresh).toHaveBeenCalledTimes(1)
  })
  it('keeps a positive answer for a while and shares an in-flight probe', async () => {
    const cache = new StatusCache()
    let probes = 0
    const probe = async () => (probes++, { installed: true, loggedIn: true, conclusive: true })
    const [a, b] = await Promise.all([cache.read(probe, 1000), cache.read(probe, 1000)])
    expect(a.loggedIn && b.loggedIn).toBe(true)
    expect(probes).toBe(1)
    await cache.read(probe, 1000 + STATUS_TTL_MS - 1)
    expect(probes).toBe(1)
    await cache.read(probe, 1000 + STATUS_TTL_MS + 1)
    expect(probes).toBe(2)
  })
  it('shares conclusive signed-out probes until expiry or sign-in invalidation', async () => {
    const cache = new StatusCache()
    let probes = 0
    const probe = async () => (probes++, { installed: true, loggedIn: false, conclusive: true })
    await cache.read(probe, 1000)
    await cache.read(probe, 1001)
    expect(probes).toBe(1)
    const yes = async () => (probes++, { installed: true, loggedIn: true, conclusive: true })
    await cache.read(yes, 2000)
    cache.forget()
    await cache.read(yes, 2001)
    expect(probes).toBe(2)
  })
  it('knows a sign-in that just finished without probing again, and drops a probe that was in flight', async () => {
    const cache = new StatusCache()
    let finish!: (value: { installed: boolean; loggedIn: boolean; conclusive: boolean }) => void
    const stale = cache.read(() => new Promise((resolve) => { finish = resolve }), 1000)
    cache.set({ installed: true, loggedIn: true, conclusive: true }, 1000)
    const probe = vi.fn(async () => ({ installed: true, loggedIn: false, conclusive: true }))
    expect((await cache.read(probe, 1001)).loggedIn).toBe(true)
    finish({ installed: true, loggedIn: false, conclusive: true })
    await stale
    expect((await cache.read(probe, 1002)).loggedIn).toBe(true)
    expect(probe).not.toHaveBeenCalled()
  })
})

describe('a signed-in status is not waited for on the way to an answer', () => {
  const signedIn = { installed: true, loggedIn: true, conclusive: true }
  it('two minutes after the last check the answer is there at once, and the check runs beside it', async () => {
    const cache = new StatusCache()
    await cache.read(async () => signedIn, 5_000)
    let finish!: (value: typeof signedIn) => void
    const slow = vi.fn(() => new Promise<typeof signedIn>(resolve => { finish = resolve }))
    const at = 5_000 + 2 * 60_000
    await expect(Promise.race([cache.read(slow, at), new Promise(resolve => setImmediate(() => resolve('waited')))])).resolves.toEqual(signedIn)
    expect(slow).toHaveBeenCalledTimes(1)
    await cache.read(slow, at + 5)
    expect(slow).toHaveBeenCalledTimes(1)
    finish({ ...signedIn, loggedIn: false })
    await new Promise(resolve => setImmediate(resolve))
    expect((await cache.read(slow, at + 10)).loggedIn).toBe(false)
  })
  it('never waits once any answer is known, however old, signed out or unsure, and waits only when nothing is known yet', async () => {
    const waited = async (first: typeof signedIn | null, later: number): Promise<boolean> => {
      const cache = new StatusCache()
      if (first) await cache.read(async () => first, 0)
      let finish!: (value: typeof signedIn) => void
      const read = cache.read(() => new Promise(resolve => { finish = resolve }), later)
      const state = await Promise.race([read.then(() => false), new Promise<boolean>(resolve => setImmediate(() => resolve(true)))])
      finish(signedIn)
      await read
      return state
    }
    expect(await waited(signedIn, 11 * 60_000)).toBe(false)
    expect(await waited(signedIn, 24 * 60 * 60_000)).toBe(false)
    expect(await waited({ ...signedIn, loggedIn: false }, 2 * 60_000)).toBe(false)
    expect(await waited({ ...signedIn, conclusive: false }, 2 * 60_000)).toBe(false)
    expect(await waited({ ...signedIn, installed: false, loggedIn: false }, 5)).toBe(false)
    expect(await waited(null, 0)).toBe(true)
  })
  it('an answer read after eleven idle minutes is the last one, and the refreshed one is read next', async () => {
    const cache = new StatusCache()
    await cache.read(async () => signedIn, 0)
    const later = vi.fn(async () => ({ ...signedIn, loggedIn: false }))
    expect((await cache.read(later, 11 * 60_000)).loggedIn).toBe(true)
    await new Promise(resolve => setImmediate(resolve))
    expect((await cache.read(later, 11 * 60_000 + 1)).loggedIn).toBe(false)
    expect(later).toHaveBeenCalledTimes(1)
  })
  it('after an auth failure forgets the account, the next read waits for a fresh check', async () => {
    const cache = new StatusCache()
    await cache.read(async () => signedIn, 0)
    cache.forget()
    let finish!: (value: typeof signedIn) => void
    const read = cache.read(() => new Promise(resolve => { finish = resolve }), 1)
    expect(await Promise.race([read.then(() => 'answered'), new Promise(resolve => setImmediate(() => resolve('waiting')))])).toBe('waiting')
    finish({ ...signedIn, loggedIn: false })
    expect((await read).loggedIn).toBe(false)
  })
  it('a failed background check leaves the next read to ask again', async () => {
    const cache = new StatusCache()
    await cache.read(async () => signedIn, 0)
    expect(await cache.read(async () => { throw new Error('no status') }, 2 * 60_000)).toEqual(signedIn)
    await new Promise(resolve => setImmediate(resolve))
    const again = vi.fn(async () => signedIn)
    await cache.read(again, 2 * 60_000 + 1)
    expect(again).toHaveBeenCalledTimes(1)
  })
})

describe('withHelpersOnPath', () => {
  it('does not let an invalidated in-flight auth probe restore a connected verdict', async () => {
    const cache = new StatusCache()
    let finish!: (value: { installed: boolean; loggedIn: boolean; conclusive: boolean }) => void
    const first = cache.read(() => new Promise(resolve => { finish = resolve }))
    const second = cache.read(async () => ({ installed: true, loggedIn: true, conclusive: true }))
    cache.forget()
    finish({ installed: true, loggedIn: true, conclusive: true })
    for (const state of await Promise.all([first, second])) expect(state).toEqual({ installed: true, loggedIn: false, conclusive: false })
    expect(await cache.read(async () => ({ installed: true, loggedIn: false, conclusive: true }))).toEqual({ installed: true, loggedIn: false, conclusive: true })
  })
  it('puts the helper folder first on the path, whatever the key is called', () => {
    const sep = process.platform === 'win32' ? '\\' : '/'
    const binary = `${sep}x${sep}vendor${sep}bin${sep}codex`
    const env = withHelpersOnPath(binary, { Path: 'a', HOME: 'h' })
    expect(env['Path']!.startsWith(`${sep}x${sep}vendor${sep}codex-path`)).toBe(true)
    expect(env['Path']!.endsWith('a')).toBe(true)
    expect(env['HOME']).toBe('h')
    expect(withHelpersOnPath(binary, {})['PATH']).toBe(`${sep}x${sep}vendor${sep}codex-path`)
  })
})

describe('textOf / unpackedPath', () => {
  it('joins the text blocks of an answer', () => {
    expect(textOf([{ type: 'text', text: 'a' }, { type: 'tool_use' }, { type: 'text', text: 'b' }])).toBe('ab')
    expect(textOf('plain')).toBe('plain')
    expect(textOf(null)).toBe('')
  })
  it('points a packed path at its unpacked twin', () => {
    const sep = process.platform === 'win32' ? '\\' : '/'
    expect(unpackedPath(`C:${sep}app${sep}app.asar${sep}node_modules${sep}x`)).toBe(`C:${sep}app${sep}app.asar.unpacked${sep}node_modules${sep}x`)
    expect(unpackedPath(`${sep}plain${sep}path`)).toBe(`${sep}plain${sep}path`)
  })
})

describe('the schema handed to the strict runtime', () => {
  it.skipIf(!process.env['ENGRAM_CODEX_SCHEMA_MODEL'])('accepts the optional argument schema in a live read-only turn', async () => {
    const { Codex } = await import('@openai/codex-sdk')
    const binary = codexBinary()
    expect(binary).toBeTruthy()
    const root = await tmpVaultRoot('codex-schema')
    const paths = await initVault(root, { git: false })
    const unavailable = async (): Promise<never> => { throw new Error('This schema probe must not execute tools') }
    const courier = new Proxy({} as WebCourier, { get: () => unavailable })
    const schema = openStepSchema([...botTools({ paths, retrieve: unavailable, courier, runProcedure: unavailable }), taskPlan([]).tool])
    const thread = new Codex({ codexPathOverride: binary!, env: withHelpersOnPath(binary!) }).startThread({
      workingDirectory: root, model: process.env['ENGRAM_CODEX_SCHEMA_MODEL'],
      sandboxMode: 'read-only', approvalPolicy: 'never', skipGitRepoCheck: true, networkAccessEnabled: false, webSearchMode: 'disabled',
    })
    const result = await thread.run('Return tool answer with args.text equal to schema check passed. Set unused arguments to null. Do not use tools or read any files.', { outputSchema: strictSchema(schema), signal: AbortSignal.timeout(60_000) })
    expect(result.items.every(item => item.type === 'agent_message' || item.type === 'reasoning')).toBe(true)
    expect(restoreOptionalFields(JSON.parse(result.finalResponse), schema)).toEqual({ step: { tool: 'answer', args: { text: 'schema check passed' } } })
  }, 75_000)

  it('closes every object and drops a map-valued additionalProperties', () => {
    const strict = strictSchema({
      type: 'object',
      properties: {
        args: { type: 'object', required: ['slots'], properties: { slots: { type: 'object', additionalProperties: { type: 'string' } } } },
      },
      required: ['args'],
      additionalProperties: { type: 'string' },
    }) as { additionalProperties: boolean; properties: { args: { additionalProperties: boolean; properties: { slots: { additionalProperties: boolean } } } } }
    expect(strict.additionalProperties).toBe(false)
    expect(strict.properties.args.additionalProperties).toBe(false)
    expect(strict.properties.args.properties.slots.additionalProperties).toBe(false)
  })

  it('leaves an already-closed schema exactly closed', () => {
    const strict = strictSchema({ type: 'object', properties: { a: { type: 'string' } }, additionalProperties: false }) as { additionalProperties: boolean }
    expect(strict.additionalProperties).toBe(false)
  })

  it('walks oneOf branches too', () => {
    const strict = strictSchema({ oneOf: [{ type: 'object', properties: {} }] }) as { oneOf: { additionalProperties: boolean }[] }
    expect(strict.oneOf[0]!.additionalProperties).toBe(false)
  })

  it('requires every nested argument while preserving omitted fields after decoding', () => {
    const argsSchema = { type: 'object', properties: {
      target: { type: 'string' },
      count: { type: 'integer' },
      mode: { type: 'string', enum: ['quick', 'full'] },
      explicit: { type: ['string', 'null'] },
      rows: { type: 'array', items: { type: 'object', properties: { label: { type: 'string' }, selected: { type: 'boolean' } }, required: ['label'] } },
    }, required: ['target'] }
    const schema = openStepSchema([{ name: 'read_page', description: 'Read a page', argsSchema, run: async () => 'read' }])
    const strict = strictSchema(schema) as { properties: { step: { anyOf: { properties: { args: { required: string[]; properties: Record<string, { anyOf: unknown[] }> } } }[] } } }
    const args = strict.properties.step.anyOf[0]!.properties.args
    expect(args.required).toEqual(['target', 'count', 'mode', 'explicit', 'rows'])
    expect(args.properties.mode?.anyOf).toEqual([{ type: 'string', enum: ['quick', 'full'] }, { type: 'null' }])
    const inspect = (node: unknown): void => {
      if (!node || typeof node !== 'object') return
      const value = node as Record<string, unknown>
      if (value['type'] === 'object') {
        expect(value['required']).toEqual(Object.keys(value['properties'] as object))
        expect(value['additionalProperties']).toBe(false)
      }
      Object.values(value).forEach(inspect)
    }
    inspect(strict)
    expect(restoreOptionalFields({ step: { tool: 'read_page', args: { target: 'Notes', count: null, mode: null, explicit: null, rows: [{ label: 'A', selected: null }, { label: 'B', selected: false }] } } }, schema))
      .toEqual({ step: { tool: 'read_page', args: { target: 'Notes', explicit: null, rows: [{ label: 'A' }, { label: 'B', selected: false }] } } })
    expect(restoreOptionalFields({ target: null, count: 0, explicit: null }, argsSchema)).toEqual({ target: null, count: 0, explicit: null })
    expect((argsSchema.properties.count as { type: string }).type).toBe('integer')
    expect(cloudErrorKind('invalid_json_schema: Missing text, status 400')).not.toBe('quota')
  })
})

describe('a call refused for sign-in drops the remembered sign-in at once', () => {
  const signedIn = { installed: true, loggedIn: true, conclusive: true }
  const tide = { prompt: 'When is high tide at the pier on Thursday?', workdir: '/pier' } as never
  const waits = async (cache: StatusCache, at: number): Promise<boolean> => {
    let finish!: (value: typeof signedIn) => void
    const read = cache.read(() => new Promise(resolve => { finish = resolve }), at)
    const waited = await Promise.race([read.then(() => false), new Promise<boolean>(resolve => setImmediate(() => resolve(true)))])
    finish({ ...signedIn, loggedIn: false })
    expect((await read).loggedIn).toBe(!waited)
    return waited
  }
  it.each([
    ['a streamed refusal marked as sign-in', { run: async function* () { yield { type: 'error' as const, message: 'the harbour office turned the pass away', kind: 'auth' as const } } }],
    ['a streamed refusal known only by its words', { run: async function* () { yield { type: 'error' as const, message: 'OAuth token revoked · Please run /login' } } }],
    ['a tool turn that ends with the refusal', { run: async function* () {}, runTools: async () => ({ answer: '', error: 'API Error: 401 {"type":"error","error":{"type":"authentication_error"}}' }) }],
    ['a tool turn that throws the refusal', { run: async function* () {}, runTools: async () => { throw new AuthError('the pass was withdrawn') } }],
  ])('%s: the very next read waits for a new check, two minutes into the kept window', async (_name, engine) => {
    const cache = new StatusCache()
    await cache.read(async () => signedIn, 0)
    let finishStale!: (value: typeof signedIn) => void
    await cache.read(() => new Promise(resolve => { finishStale = resolve }), 2 * 60_000)
    cache.guard(engine as never)
    const tools = (engine as { runTools?: (job: never) => Promise<unknown> }).runTools
    if (tools) await tools(tide).catch(() => undefined)
    else for await (const event of engine.run(tide)) expect(event.type).toBe('error')
    finishStale(signedIn)
    await new Promise(resolve => setImmediate(resolve))
    expect(await waits(cache, 2 * 60_000 + 50)).toBe(true)
  })
  it('a call that fails for any other reason, or answers, keeps the remembered sign-in', async () => {
    const cache = new StatusCache()
    await cache.read(async () => signedIn, 0)
    const engine = {
      run: async function* () { yield { type: 'error' as const, message: 'timed out after 900ms', kind: 'timeout' as const }; yield { type: 'result' as const, text: '06:40' } },
      runTools: async () => ({ answer: '', error: 'canceled' }),
    }
    cache.guard(engine as never)
    const seen: string[] = []
    for await (const event of engine.run()) seen.push(event.type)
    expect(seen).toEqual(['error', 'result'])
    expect(await engine.runTools()).toEqual({ answer: '', error: 'canceled' })
    expect(await waits(cache, 2 * 60_000)).toBe(false)
  })
})
