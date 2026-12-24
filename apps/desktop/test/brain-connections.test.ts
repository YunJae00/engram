import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({ dir: '', encryption: true, fetch: vi.fn(), profile: 'system', decryptFailure: false }))
vi.mock('../src/main/account-profiles.js', () => ({ activeAccountProfile: () => fake.profile }))
vi.mock('electron', () => ({
  app: { getPath: () => fake.dir },
  net: { fetch: fake.fetch },
  safeStorage: {
    isEncryptionAvailable: () => fake.encryption,
    encryptString: (value: string) => Buffer.from(`sealed:${value}`),
    decryptString: (value: Buffer) => { if (fake.decryptFailure) throw new Error('Unavailable'); return value.toString().replace(/^sealed:/, '') },
  },
}))
vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))
import { brainConnection, brainConnectionDto, clearBrainConnection, codexProviderOverrides, ConnectionError, connectionEnvironment, handsConnection, hasBrainConnection, loadBrainConnections, probeConnection, setBrainConnection, testBrainConnection, validateConnectionInput } from '../src/main/brain-connections.js'

beforeEach(async () => {
  fake.dir = await mkdtemp(join(process.cwd(), 'tmp', 'engram-connections-')); fake.encryption = true; fake.profile = 'system'; fake.decryptFailure = false
  fake.fetch.mockReset().mockImplementation(async () => new Response(JSON.stringify({ type: 'message', content: [{ type: 'text', text: 'OK' }], status: 'completed', output: [{ content: [{ type: 'output_text', text: 'OK' }] }], answers: { next: { choice: 'ready' } } })))
})
afterEach(async () => { fake.profile = 'system'; for (const provider of ['claude', 'codex', 'hands'] as const) await clearBrainConnection(provider); await rm(fake.dir, { recursive: true, force: true }) })

describe('a brain reached by key', () => {
  it('keeps the key sealed on disk and hands the screen only its last letters', async () => {
    const dto = await setBrainConnection('claude', { baseUrl: 'https://gateway.example/v1/gateway/claude/', key: 'sk-test-abcd1234', model: 'claude-sonnet-5' })
    expect(dto).toEqual({ provider: 'claude', baseUrl: 'https://gateway.example/v1/gateway/claude', model: 'claude-sonnet-5', keyHint: '…1234', usable: true })
    const file = await readFile(join(fake.dir, 'connections.json'), 'utf8')
    expect(file).not.toContain('sk-test-abcd1234')
    expect(JSON.parse(file).claude).toMatchObject({ encrypted: true })
    expect(brainConnection('claude')).toEqual({ baseUrl: 'https://gateway.example/v1/gateway/claude', model: 'claude-sonnet-5', key: 'sk-test-abcd1234' })
    expect(brainConnectionDto('codex')).toBeNull()
  })

  it('refuses addresses and keys it cannot use', () => {
    expect(() => validateConnectionInput({ baseUrl: 'ftp://x', key: 'k', model: '' })).toThrow(/https:\/\//)
    expect(() => validateConnectionInput({ baseUrl: 'http://gateway.example', key: 'k', model: '' })).toThrow(/localhost/)
    expect(() => validateConnectionInput({ baseUrl: 'https://gateway.example', key: '', model: '' })).toThrow(/API key/)
    expect(() => validateConnectionInput({ baseUrl: 'https://gateway.example', key: 'k', model: 'two words' })).toThrow(/model ID/)
    expect(validateConnectionInput({ baseUrl: 'http://localhost:4000/v1/', key: 'k', model: '' })).toEqual({ baseUrl: 'http://localhost:4000/v1', key: 'k', model: '' })
  })

  it('gives each runtime the variables and overrides it reads a key from', async () => {
    expect(connectionEnvironment('claude')).toEqual({})
    expect(codexProviderOverrides()).toEqual([])
    await setBrainConnection('claude', { baseUrl: 'https://gateway.example/claude', key: 'tok', model: 'claude-sonnet-5' })
    expect(connectionEnvironment('claude')).toEqual({ ANTHROPIC_BASE_URL: 'https://gateway.example/claude', ANTHROPIC_AUTH_TOKEN: 'tok', ANTHROPIC_MODEL: 'claude-sonnet-5' })
    await setBrainConnection('codex', { baseUrl: 'https://gateway.example/v1/gateway', key: 'ck', model: 'gpt-5.6-terra' })
    expect(connectionEnvironment('codex')).toEqual({ ENGRAM_CODEX_KEY: 'ck' })
    expect(codexProviderOverrides()).toEqual([
      'model_provider="engram"', 'model_providers.engram.name="Openus connection"', 'model_providers.engram.base_url="https://gateway.example/v1/gateway"',
      'model_providers.engram.env_key="ENGRAM_CODEX_KEY"', 'model_providers.engram.wire_api="responses"', 'model="gpt-5.6-terra"',
    ])
  })

  it('checks the key against the address', async () => {
    await setBrainConnection('claude', { baseUrl: 'https://gateway.example/claude', key: 'tok', model: 'claude-sonnet-5' })
    const calls: { url: string; headers: Record<string, string> }[] = []
    const fetchImpl = (async (url: string, init: { headers: Record<string, string> }) => {
      calls.push({ url, headers: init.headers })
      return new Response(JSON.stringify({ type: 'message', content: [{ type: 'text', text: 'OK' }], data: [{ id: 'claude-sonnet-5', display_name: 'Claude Sonnet 5' }, { id: 'gpt-5.6-terra' }] }), { status: 200 })
    }) as unknown as typeof fetch
    expect(await probeConnection('claude', fetchImpl)).toEqual({ ok: true, status: 200 })
    expect(calls[0]).toEqual({ url: 'https://gateway.example/claude/v1/messages', headers: { 'x-api-key': 'tok', authorization: 'Bearer tok', 'anthropic-version': '2023-06-01', 'content-type': 'application/json' } })
    const denied = (async () => new Response('', { status: 401 })) as unknown as typeof fetch
    expect(await probeConnection('claude', denied)).toMatchObject({ ok: false, status: 401, message: expect.stringContaining('did not accept') })
    const down = (async () => { throw new Error('ECONNRESET') }) as unknown as typeof fetch
    expect(await probeConnection('claude', down)).toMatchObject({ ok: false, status: 0 })
  })

  it('refuses plaintext fallback without changing an existing connection', async () => {
    await setBrainConnection('claude', { baseUrl: 'https://gateway.example/claude', key: 'original', model: 'claude-sonnet-5' })
    fake.encryption = false
    expect(() => setBrainConnection('claude', { baseUrl: 'https://gateway.example/claude', key: 'replacement', model: 'claude-sonnet-5' })).toThrow(/Secure key storage/)
    const store = await loadBrainConnections()
    expect(store.claude).toMatchObject({ encrypted: true })
    expect(brainConnection('claude')?.key).toBe('original')
  })

  it('rejects credentials and query tokens in addresses', () => {
    for (const baseUrl of ['https://key@host.example', 'https://host.example?token=secret', 'https://host.example/#secret']) expect(() => validateConnectionInput({ baseUrl, key: 'k', model: 'm' })).toThrow()
  })

  it('requires a completed model answer, not an HTTP success or a model catalogue', async () => {
    fake.fetch.mockImplementation(async () => new Response(JSON.stringify({ data: [{ id: 'm' }] })))
    await expect(setBrainConnection('codex', { baseUrl: 'https://gateway.example/v1', key: 'k', model: 'm' })).rejects.toThrow(/completed answer/)
    expect(brainConnection('codex')).toBeNull()
    expect(fake.fetch.mock.calls[0]?.[1]).toMatchObject({ redirect: 'error', method: 'POST' })
  })

  it('serializes saves so different provider connections cannot overwrite each other', async () => {
    await Promise.all(['claude', 'codex'].map(provider => setBrainConnection(provider as 'claude', { baseUrl: 'https://gateway.example/v1', key: 'k', model: 'm' })))
    expect(Object.keys(JSON.parse(await readFile(join(fake.dir, 'connections.json'), 'utf8'))).sort()).toEqual(['claude', 'codex'])
  })
  it('never hands one account\'s key or endpoint to another account', async () => {
    await setBrainConnection('codex', { baseUrl: 'https://gateway.example/v1', key: 'company-key', model: 'company-model' })
    fake.profile = 'personal'
    expect(brainConnection('codex')).toBeNull()
    expect(brainConnectionDto('codex')).toBeNull()
    expect(connectionEnvironment('codex')).toEqual({})
    expect(codexProviderOverrides()).toEqual([])
    expect(await probeConnection('codex')).toMatchObject({ ok: false, message: 'No key connection.' })
    await clearBrainConnection('codex')
    await expect(setBrainConnection('codex', { baseUrl: 'https://other.example/v1', key: 'personal-key', model: 'personal-model' })).rejects.toThrow(/another account/)
    expect(brainConnection('codex', 'system')?.baseUrl).toBe('https://gateway.example/v1')
    expect(connectionEnvironment('codex', 'personal')).toEqual({})
    expect(connectionEnvironment('codex', 'system')).toEqual({ ENGRAM_CODEX_KEY: 'company-key' })
  })
  it('does not save a connection if the selected account changes during its test', async () => {
    fake.fetch.mockImplementationOnce(async () => { fake.profile = 'other'; return new Response(JSON.stringify({ status: 'completed', output: [{ content: [{ type: 'output_text', text: 'OK' }] }] })) })
    await expect(setBrainConnection('codex', { baseUrl: 'https://gateway.example/v1', key: 'k', model: 'm' })).rejects.toThrow(/selected account changed/)
    expect(brainConnection('codex', 'system')).toBeNull()
  })
  it('does not silently fall back to a sign-in when a saved key cannot be decrypted', async () => {
    await setBrainConnection('codex', { baseUrl: 'https://gateway.example/v1', key: 'company-key', model: 'company-model' })
    fake.decryptFailure = true
    expect(hasBrainConnection('codex')).toBe(true)
    expect(brainConnection('codex')).toBeNull()
    expect(() => connectionEnvironment('codex')).toThrow(/saved API key is unavailable/)
    expect(brainConnectionDto('codex')?.usable).toBe(false)
    expect((await probeConnection('codex')).ok).toBe(false)
    await clearBrainConnection('codex')
    expect(connectionEnvironment('codex')).toEqual({})
  })
  it.each(['claude', 'codex'] as const)('a removed %s connection takes its own model out of the stored choices and leaves the others', async provider => {
    const { loadSettings, updateSettings } = await import('../src/main/settings.js')
    const other = provider === 'claude' ? 'codex' : 'claude', own = `${provider}Model` as const, kept = `${other}Model` as const
    await setBrainConnection(provider, { baseUrl: 'https://gateway.example/v1', key: 'company-key', model: 'company-model' })
    await updateSettings(held => ({ ...held, [own]: 'company-model', [kept]: 'company-model', defaultEngine: provider, aiSelections: { filing: { engine: provider, model: 'company-model' }, panel: { engine: provider, model: 'picked-by-hand' } } }))
    await clearBrainConnection(provider)
    const left = await loadSettings()
    expect([left[own], left[kept]]).toEqual(['', 'company-model'])
    expect(left.aiSelections).toEqual({ filing: { engine: provider, model: '' }, panel: { engine: provider, model: 'picked-by-hand' } })
  })
  it.each(['not JSON', '[]', '{"codex":{"key":"ciphertext"}}'])('does not treat an unreadable store as no connection (%s)', async content => {
    await writeFile(join(fake.dir, 'connections.json'), content)
    vi.resetModules()
    const isolated = await import('../src/main/brain-connections.js')
    await expect(isolated.loadBrainConnections()).rejects.toThrow(/could not be read/)
  })
})

it('loads a connections file that still holds a decision entry without an error, and never writes the entry back', async () => {
  const sealed = (key: string) => Buffer.from(`sealed:${key}`).toString('base64')
  await writeFile(join(fake.dir, 'connections.json'), JSON.stringify({ decision: { baseUrl: 'https://gateway.example/decisions', key: sealed('old-decision-key'), model: 'old-model', encrypted: true }, codex: { baseUrl: 'https://gateway.example/v1', key: sealed('team-key'), model: 'team-model', encrypted: true, profile: 'system' } }))
  vi.resetModules()
  const isolated = await import('../src/main/brain-connections.js')
  expect(Object.keys(await isolated.loadBrainConnections())).toEqual(['codex'])
  expect(isolated.brainConnection('codex')?.key).toBe('team-key')
  await isolated.setBrainConnection('claude', { baseUrl: 'https://gateway.example/claude', key: 'new-key', model: 'claude-sonnet-5' })
  const written = await readFile(join(fake.dir, 'connections.json'), 'utf8')
  expect(Object.keys(JSON.parse(written)).sort()).toEqual(['claude', 'codex'])
  expect(written).not.toContain('decision')
})

describe('the planning connection', () => {
  const typed = { baseUrl: 'https://plan.example/v1/', key: 'sk-plan-wxyz9876', model: 'own-planner' }
  const code = async (work: () => unknown): Promise<unknown> => { try { await work(); return null } catch (error) { return error instanceof ConnectionError ? error.code : String(error) } }

  it('is stored sealed beside the two AI connections with its wire format, and the screen gets only the last four characters of its key', async () => {
    const dto = await setBrainConnection('hands', { ...typed, wire: 'codex' })
    expect(dto).toEqual({ provider: 'hands', baseUrl: 'https://plan.example/v1', model: 'own-planner', keyHint: '…9876', usable: true, wire: 'codex' })
    expect(JSON.stringify(dto)).not.toContain('sk-plan')
    const file = await readFile(join(fake.dir, 'connections.json'), 'utf8')
    expect(file).not.toContain('sk-plan-wxyz9876')
    expect(JSON.parse(file).hands).toMatchObject({ encrypted: true, wire: 'codex', profile: 'system' })
    expect(handsConnection()).toEqual({ wire: 'codex', baseUrl: 'https://plan.example/v1', model: 'own-planner', key: 'sk-plan-wxyz9876' })
    expect(fake.fetch.mock.calls.at(-1)![0]).toBe('https://plan.example/v1/responses')
    expect([hasBrainConnection('claude'), hasBrainConnection('codex')]).toEqual([false, false])
    expect([connectionEnvironment('claude'), connectionEnvironment('codex'), codexProviderOverrides()]).toEqual([{}, {}, []])
    fake.profile = 'work'
    expect(handsConnection()?.model).toBe('own-planner')
    await clearBrainConnection('hands')
    expect(handsConnection()).toBeNull()
  })

  it('is refused by the same rules as the others, each with its cause code, and is never saved when the test call fails', async () => {
    expect(await code(() => setBrainConnection('hands', { ...typed }))).toBe('wire')
    expect(await code(() => setBrainConnection('hands', { ...typed, wire: 'claude', baseUrl: 'http://plan.example' }))).toBe('address')
    expect(await code(() => setBrainConnection('hands', { ...typed, wire: 'claude', baseUrl: 'https://plan.example?k=1' }))).toBe('addressParts')
    expect(await code(() => setBrainConnection('hands', { ...typed, wire: 'claude', key: '' }))).toBe('key')
    expect(await code(() => setBrainConnection('hands', { ...typed, wire: 'claude', model: 'two words' }))).toBe('model')
    expect(await code(() => setBrainConnection('hands', { ...typed, wire: 'claude', model: '' }))).toBe('modelMissing')
    fake.encryption = false
    expect(await code(() => setBrainConnection('hands', { ...typed, wire: 'claude' }))).toBe('storage')
    fake.encryption = true
    for (const [reply, cause] of [[new Response('{}', { status: 401 }), 'refused'], [new Response('{}', { status: 503 }), 'status'], [new Response('{}'), 'incomplete']] as const) {
      fake.fetch.mockImplementationOnce(async () => reply)
      expect(await code(() => setBrainConnection('hands', { ...typed, wire: 'claude' }))).toBe(cause)
    }
    fake.fetch.mockImplementationOnce(async () => { throw new Error('getaddrinfo ENOTFOUND') })
    expect(await code(() => setBrainConnection('hands', { ...typed, wire: 'claude' }))).toBe('unreachable')
    expect(handsConnection()).toBeNull()
  })

  it('the test call tries what is typed, falls back to the saved key and wire when none is typed, and saves nothing', async () => {
    expect(await testBrainConnection('hands', { ...typed, wire: 'claude' })).toBeNull()
    expect(handsConnection()).toBeNull()
    expect(await code(() => testBrainConnection('hands', { ...typed, key: '', wire: 'claude' }))).toBe('key')
    await setBrainConnection('hands', { ...typed, wire: 'codex' })
    fake.fetch.mockClear()
    fake.fetch.mockImplementationOnce(async () => new Response('{}', { status: 403 }))
    expect(await testBrainConnection('hands', { baseUrl: typed.baseUrl, key: '', model: 'other-model' })).toBe('refused')
    const [url, init] = fake.fetch.mock.calls[0]! as [string, { headers: Record<string, string>; body: string }]
    expect(url).toBe('https://plan.example/v1/responses')
    expect(init.headers['authorization']).toBe('Bearer sk-plan-wxyz9876')
    expect(JSON.parse(init.body).model).toBe('other-model')
    expect(handsConnection()?.model).toBe('own-planner')
  })

  it('a stored planning entry without a wire format, or an AI entry with one, makes the store unreadable instead of being guessed', async () => {
    const sealed = Buffer.from('sealed:k').toString('base64')
    for (const store of [{ hands: { baseUrl: 'https://plan.example', key: sealed, model: 'm', encrypted: true } }, { claude: { baseUrl: 'https://plan.example', key: sealed, model: 'm', encrypted: true, wire: 'claude' } }]) {
      await writeFile(join(fake.dir, 'connections.json'), JSON.stringify(store))
      vi.resetModules()
      await expect((await import('../src/main/brain-connections.js')).loadBrainConnections()).rejects.toThrow(/could not be read/)
    }
  })
})
