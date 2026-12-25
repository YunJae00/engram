import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MODEL_TIER, pickEngineTier, type EngineCwd, type EngineEvent, type ToolSessionCall } from 'core'

const fixture = vi.hoisted(() => ({
  ready: vi.fn(), ask: vi.fn(), openSpare: vi.fn(), binary: vi.fn(), settings: vi.fn(), query: vi.fn(), catalog: vi.fn(), native: vi.fn(), warmNative: vi.fn(), spareCount: vi.fn(), voice: vi.fn(), providerConfig: vi.fn(), connectionEnv: vi.fn(), connection: vi.fn(),
}))
vi.mock('../src/main/brain-connections.js', () => ({ connectionFetch: vi.fn(), loadBrainConnections: async () => ({}), hasBrainConnection: () => false, probeConnection: vi.fn(), clearBrainConnection: vi.fn(), brainConnection: fixture.connection, codexProviderOverrides: fixture.providerConfig, connectionEnvironment: fixture.connectionEnv }))
vi.mock('../src/main/codex-native.js', () => ({ appServer: () => 'fixture-rpc', runCodexNative: fixture.native, warmCodexSession: fixture.warmNative, codexSpareCount: fixture.spareCount, codexSpareFolders: () => [], openCodexSpare: fixture.openSpare, closeCodexSession: () => {}, closeCodexSessions: () => {} }))
vi.mock('../src/main/engine-codex-voice.js', () => ({ VoiceLost: class extends Error {}, CodexVoice: class {
  closed = false
  pending = 0
  get busy() { return this.pending > 0 }
  constructor(spec: { cwd: string; config: string[]; env: Record<string, string> }) { fixture.voice(spec) }
  ask = async (words: string, options: Record<string, unknown>) => { this.pending++; try { return await fixture.ask(words, options) } finally { this.pending-- } }
  close = () => { this.closed = true }
} }))
vi.mock('../src/main/claude-runtime.js', () => ({ afterFirstClaudeSession: fixture.ready, claudeSessionStarted: () => {}, installedClaudeBinary: fixture.binary, loadClaudeSdk: async () => ({ query: fixture.query }) }))
vi.mock('../src/main/engine-cloud.js', async (original) => ({
  ...await original<typeof import('../src/main/engine-cloud.js')>(),
  codexBinary: fixture.binary,
  claudeBinary: fixture.binary,
  withHelpersOnPath: () => ({ PATH: 'fixture-runtime-path' }),
}))
vi.mock('../src/main/run-text.js', async (original) => ({ ...await original<typeof import('../src/main/run-text.js')>(), runText: fixture.catalog }))
vi.mock('../src/main/settings.js', () => ({ loadSettings: fixture.settings }))
import { CODEX_TIER, CodexEngine, RUNTIME_TOOLS_OFF, closeCodexSessions, disableMcpOverrides, forgetCodexCatalog, warmCodexCatalog } from '../src/main/engine-codex.js'
import { lookAsHelper } from '../src/main/helper-lanes.js'
import { countLive, sweepSessions } from '../src/main/engine-sessions.js'
import { liveCap, workerPool } from '../src/main/worker-pool.js'
import { ClaudeEngine } from '../src/main/engine-claude.js'
import { claudeEngine } from '../src/main/engine-cloud.js'

const WORKDIR = 'C:/tmp' as EngineCwd
async function collect(events: AsyncIterable<EngineEvent>): Promise<EngineEvent[]> {
  const result: EngineEvent[] = []
  for await (const event of events) result.push(event)
  return result
}

beforeEach(() => {
  forgetCodexCatalog()
  closeCodexSessions()
  vi.clearAllMocks()
  fixture.providerConfig.mockReturnValue([])
  fixture.connectionEnv.mockReturnValue({})
  fixture.connection.mockReturnValue(null)
  fixture.spareCount.mockReturnValue(1)
  fixture.warmNative.mockResolvedValue(true)
  fixture.ready.mockResolvedValue(undefined)
  fixture.binary.mockReturnValue('fixture-codex')
  fixture.catalog.mockResolvedValue({ code: 0, out: '[{"name":"fixture","transport":{"command":"node"}}]' })
  fixture.settings.mockResolvedValue({ codexModel: 'chosen-model', claudeModel: 'chosen-model' })
  fixture.ask.mockResolvedValue({ text: 'fixture answer' })
  fixture.native.mockResolvedValue({ answer: 'fixture answer' })
  fixture.openSpare.mockImplementation(() => ({ stale: false, close: vi.fn() }))
  fixture.query.mockImplementation(async function* () { yield { type: 'result', subtype: 'success', result: 'fixture answer' } })
})

describe('text runtime desktop isolation boundary', () => {
  it('selects the Codex model and effort for each of the two tiers and honors explicit choices', () => {
    expect(Object.keys(CODEX_TIER).sort()).toEqual(['big', 'small'])
    expect(pickEngineTier(CODEX_TIER)).toEqual({ model: 'gpt-6-luna', effort: 'low' })
    expect(pickEngineTier(CODEX_TIER, MODEL_TIER.lead)).toEqual({ model: 'gpt-6-luna', effort: 'low' })
    expect(pickEngineTier(CODEX_TIER, MODEL_TIER.build)).toEqual({ model: 'gpt-6.2-astra', effort: 'high' })
    expect(pickEngineTier(CODEX_TIER, 'big', { model: 'my-model', effort: 'xhigh' })).toEqual({ model: 'my-model', effort: 'xhigh' })
    expect(pickEngineTier(CODEX_TIER, 'small', { model: '', effort: 'medium' })).toEqual({ model: 'gpt-6-luna', effort: 'medium' })
  })
  it('uses the tier for unrelated questions through the real text call path', async () => {
    const engine = new CodexEngine()
    await collect(engine.run({ prompt: '달 관측 기록 요약해줘', workdir: WORKDIR }))
    expect(fixture.ask.mock.lastCall![1]).toEqual(expect.objectContaining({ model: 'gpt-6-luna', effort: 'low' }))
    await collect(engine.run({ prompt: '바다 생물의 차이 설명해줘', workdir: WORKDIR, tier: 'big' }))
    expect(fixture.ask.mock.lastCall![1]).toEqual(expect.objectContaining({ model: 'gpt-6.2-astra', effort: 'high' }))
  })
  it('routes a delegated museum lookup to the small tier', async () => {
    const engine = { id: 'codex', runTools: vi.fn(async () => ({ answer: '관찰 기록을 찾았어요.' })) } as unknown as CodexEngine
    await lookAsHelper({ channel: 'bot-museum', engine, workdir: WORKDIR, guided: false, toolsFor: async () => [], onStep: () => {} }, '고대 유리 전시 기록을 찾아줘', 0)
    expect(engine.runTools).toHaveBeenCalledWith(expect.objectContaining({ tier: 'small' }))
  })
  it('uses the tested connection model on both tiers and keeps each tier\'s effort', async () => {
    fixture.connection.mockReturnValue({ model: 'gateway-tested' })
    const engine = new CodexEngine()
    try {
      await collect(engine.run({ prompt: '도자기 유약 자료 찾아줘', workdir: WORKDIR }))
      expect(fixture.ask.mock.lastCall![1]).toEqual(expect.objectContaining({ model: 'gateway-tested', effort: 'low' }))
      await collect(engine.run({ prompt: '바둑 대회 기록 정리해줘', workdir: WORKDIR, tier: 'big' }))
      expect(fixture.ask.mock.lastCall![1]).toEqual(expect.objectContaining({ model: 'gateway-tested', effort: 'high' }))
    } finally { closeCodexSessions() }
  })
  it('gives no text voice a tool to call and has no hand-off voice', async () => {
    const engine = new CodexEngine()
    try {
      expect('quick' in engine).toBe(false)
      await collect(engine.run({ prompt: '등대 기록 요약', workdir: WORKDIR }))
      const text = fixture.voice.mock.lastCall![0] as { config: string[]; env: Record<string, string> }
      expect(text).not.toHaveProperty('handsOff')
      expect(text.config.join(' ')).not.toContain('engram_tools')
      expect(text.env).not.toHaveProperty('ENGRAM_BOT_TOOL_TOKEN')
    } finally { closeCodexSessions() }
  })
  it('passes the selected tier through tool and native calls', async () => {
    const engine = new CodexEngine()
    await engine.runTools({ workdir: WORKDIR, system: '', prompt: '산호 종류 정리', tools: [], maxCalls: 1, tier: 'small' })
    expect(fixture.native).toHaveBeenLastCalledWith(expect.objectContaining({ effort: 'low' }), expect.objectContaining({ model: 'gpt-6-luna' }), undefined)
    fixture.native.mockResolvedValue({ answer: 'ok' })
    await engine.runTools({ workdir: WORKDIR, system: '', prompt: '성단 관측 기록', tools: [], maxCalls: 1, tier: 'big', native: { cwd: process.cwd(), decide: async () => ({ behavior: 'allow' }) } })
    expect(fixture.native).toHaveBeenLastCalledWith(expect.objectContaining({ effort: 'high' }), expect.objectContaining({ model: 'gpt-6.2-astra' }))
    fixture.connection.mockReturnValue({ model: 'gateway-tested' })
    await engine.runTools({ workdir: WORKDIR, system: '', prompt: '도자기 연대 조사', tools: [], maxCalls: 1, tier: 'small' })
    expect(fixture.native).toHaveBeenLastCalledWith(expect.objectContaining({ effort: 'low' }), expect.objectContaining({ model: 'gateway-tested' }), undefined)
    await engine.runTools({ workdir: WORKDIR, system: '', prompt: '새 별자리 자료', tools: [], maxCalls: 1, tier: 'big', native: { cwd: process.cwd(), decide: async () => ({ behavior: 'allow' }) } })
    expect(fixture.native).toHaveBeenLastCalledWith(expect.objectContaining({ effort: 'high' }), expect.objectContaining({ model: 'gateway-tested' }))
  })
  it('passes the selected model to a warmed native session', async () => {
    fixture.spareCount.mockReturnValue(0)
    fixture.warmNative.mockResolvedValue(false)
    const engine = new CodexEngine()
    await engine.warm({ workdir: WORKDIR, system: '', prompt: '', tools: [], maxCalls: 1, tier: 'big', native: { cwd: process.cwd(), decide: async () => ({ behavior: 'allow' }) } })
    expect(fixture.warmNative.mock.lastCall![0]).toEqual(expect.objectContaining({ model: 'gpt-6.2-astra' }))
    fixture.connection.mockReturnValue({ model: 'gateway-tested' })
    await engine.warm({ workdir: WORKDIR, system: '', prompt: '', tools: [], maxCalls: 1, tier: 'big', native: { cwd: process.cwd(), decide: async () => ({ behavior: 'allow' }) } })
    expect(fixture.warmNative.mock.lastCall![0]).toEqual(expect.objectContaining({ model: 'gateway-tested' }))
  })
  it('keeps the owning provider config for plain, native and restricted fallback turns', async () => {
    fixture.providerConfig.mockReturnValue(['model_provider="fixture-gateway"'])
    const engine = new CodexEngine('system')
    await collect(engine.run({ prompt: 'Read', workdir: WORKDIR }))
    expect(fixture.voice.mock.lastCall![0].config).toContain('model_provider="fixture-gateway"')
    fixture.native.mockResolvedValueOnce({ answer: '', commandsDenied: true })
    await engine.runTools({ workdir: WORKDIR, system: '', prompt: 'Read', tools: [], maxCalls: 1, native: { cwd: 'C:/work/task', decide: async () => ({ behavior: 'allow' }) } })
    expect(fixture.native.mock.calls.at(-2)![1].config).toContain('model_provider="fixture-gateway"')
    expect(fixture.native.mock.lastCall![1].config).toContain('model_provider="fixture-gateway"')
    expect(fixture.providerConfig.mock.calls.every(call => call[0] === 'system')).toBe(true)
  })
  it.each([ClaudeEngine, CodexEngine])('does not prepare a canceled spare (%s)', async Engine => {
    await (Engine === ClaudeEngine ? claudeEngine() : new CodexEngine()).warm({ workdir: WORKDIR, system: '', prompt: '', tools: [], maxCalls: 1, signal: AbortSignal.abort(), native: { cwd: 'C:/work/task', decide: async () => ({ behavior: 'allow' }) } })
    expect(fixture.binary).not.toHaveBeenCalled()
    expect(fixture.catalog).not.toHaveBeenCalled()
  })

  it('reads the tool catalogue once for every folder, and an old one is used at once while a fresh one is read beside it', async () => {
    const engine = new CodexEngine()
    await collect(engine.run({ prompt: 'Read', workdir: WORKDIR }))
    await collect(engine.run({ prompt: 'Other project', workdir: 'C:/other' as EngineCwd }))
    expect(fixture.catalog).toHaveBeenCalledOnce()
    let finish!: (value: { code: number; out: string }) => void
    fixture.catalog.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    vi.setSystemTime(Date.now() + 11 * 60_000)
    expect(await collect(engine.run({ prompt: 'After a long pause', workdir: WORKDIR }))).toEqual([{ type: 'result', text: 'fixture answer' }])
    expect(fixture.catalog).toHaveBeenCalledTimes(2)
    await collect(engine.run({ prompt: 'Once more', workdir: WORKDIR }))
    expect(fixture.catalog).toHaveBeenCalledTimes(2)
    finish({ code: 0, out: '[]' })
  })
  it('a catalogue warmed at launch is the one the first turn uses, and none is read when the engine is another', async () => {
    await warmCodexCatalog([claudeEngine()], WORKDIR)
    expect(fixture.catalog).not.toHaveBeenCalled()
    await warmCodexCatalog([claudeEngine(), new CodexEngine()], WORKDIR)
    expect(fixture.catalog).toHaveBeenCalledOnce()
    await collect(new CodexEngine().run({ prompt: 'First words', workdir: 'C:/v/workspace/tasks/bot-a' as EngineCwd }))
    expect(fixture.catalog).toHaveBeenCalledOnce()
  })
  it('shares one catalogue reading among the folders made for bots, even when they start together', async () => {
    const engine = new CodexEngine()
    await Promise.all(['bot-a', 'bot-b', 'spare-1'].map(folder => collect(engine.run({ prompt: 'Read', workdir: `C:/v/.engram/work/${folder}` as EngineCwd }))))
    expect(fixture.catalog).toHaveBeenCalledOnce()
  })
  it('forwards explicit effort to both runtimes instead of the small tier\'s', async () => {
    await collect(new CodexEngine().run({ prompt: 'Read', workdir: WORKDIR, model: 'fixture', tier: 'small', effort: 'high' }))
    expect(fixture.ask.mock.lastCall![1]).toEqual(expect.objectContaining({ effort: 'high' }))
    await collect(claudeEngine().run({ prompt: 'Read', workdir: WORKDIR, model: 'fixture', effort: 'medium' }))
    expect(fixture.query).toHaveBeenLastCalledWith(expect.objectContaining({ options: expect.objectContaining({ effort: 'medium' }) }))
  })
  it('uses an explicit per-job model, and the tier model for Auto, never a global setting', async () => {
    await collect(new CodexEngine().run({ prompt: 'Read', workdir: WORKDIR, model: 'conversation-model' }))
    expect(fixture.ask.mock.lastCall![1]).toEqual(expect.objectContaining({ model: 'conversation-model' }))
    await collect(new CodexEngine().run({ prompt: 'Read', workdir: WORKDIR, model: '' }))
    expect(fixture.ask.mock.lastCall![1]).toEqual(expect.objectContaining({ model: 'gpt-6-luna' }))
    await collect(claudeEngine().run({ prompt: 'Read', workdir: WORKDIR, model: 'filing-model' }))
    expect(fixture.query).toHaveBeenLastCalledWith(expect.objectContaining({ options: expect.objectContaining({ model: 'filing-model' }) }))
    await collect(claudeEngine().run({ prompt: 'Read', workdir: WORKDIR, model: '' }))
    expect(fixture.query).toHaveBeenLastCalledWith(expect.objectContaining({ options: expect.objectContaining({ model: 'claude-haiku-5-5' }) }))
    expect(fixture.settings).not.toHaveBeenCalled()
  })
  it('sends a one-shot call the prompt alone, as Claude gets it, and streams the text as it comes', async () => {
    fixture.ask.mockImplementationOnce(async (_words: string, options: { onText(delta: string): void }) => { options.onText('막대 '); options.onText('세 개'); return { text: '막대 세 개' } })
    const events = await collect(new CodexEngine().run({ prompt: 'Read this chart', workdir: WORKDIR }))
    expect(fixture.ask).toHaveBeenCalledWith('Read this chart', expect.objectContaining({ signal: expect.any(AbortSignal) }))
    expect(fixture.ask.mock.lastCall![1]).not.toHaveProperty('images')
    expect(events).toEqual([{ type: 'token', text: '막대 ' }, { type: 'token', text: '세 개' }, { type: 'result', text: '막대 세 개' }])
  })
  it('bars inherited MCP and built-in tools in an isolated plain-text request', async () => {
    const engine = claudeEngine()
    expect(engine.desktopToolIsolation).toBe(true)
    const events = await collect(engine.run({ prompt: 'Read the supplied observation', workdir: WORKDIR }))
    expect(events).toEqual([{ type: 'result', text: 'fixture answer' }])
    expect(fixture.query).toHaveBeenCalledWith(expect.objectContaining({ options: expect.objectContaining({ tools: [], strictMcpConfig: true, settingSources: [] }) }))
    expect(fixture.voice).not.toHaveBeenCalled()
  })

  it('isolates selected-app plain-text decisions without exposing inherited tools', async () => {
    const events = await collect(new CodexEngine().run({ prompt: 'Operate the selected app', workdir: WORKDIR }))
    expect(events).toEqual([{ type: 'result', text: 'fixture answer' }])
    expect(fixture.voice.mock.lastCall![0].config).toEqual(['mcp_servers={"fixture"={command="node",enabled=false}}', ...RUNTIME_TOOLS_OFF])
    expect(fixture.catalog).toHaveBeenCalledWith('fixture-codex', ['-C', WORKDIR, 'mcp', 'list', '--json'], expect.any(Number), expect.any(Object), expect.any(Object))
  })
  it('keeps ordinary text jobs on a voice with the runtime tools and web search off', async () => {
    const events = await collect(new CodexEngine().run({ prompt: 'Read the provided text', workdir: WORKDIR, jsonSchema: { type: 'object', properties: { answer: { type: 'string' } } } }))
    expect(events).toEqual([{ type: 'result', text: 'fixture answer' }])
    expect(fixture.voice).toHaveBeenCalledWith({ rpc: 'fixture-rpc', env: { PATH: 'fixture-runtime-path' }, config: ['mcp_servers={"fixture"={command="node",enabled=false}}', ...RUNTIME_TOOLS_OFF], cwd: WORKDIR })
    expect(RUNTIME_TOOLS_OFF).toEqual(expect.arrayContaining(['features.shell_tool=false', 'features.unified_exec=false', 'features.apps=false', 'features.plugins=false', 'features.computer_use=false', 'web_search="disabled"']))
    expect(RUNTIME_TOOLS_OFF).not.toContain('features.code_mode_host=false')
    expect(fixture.ask).toHaveBeenCalledWith('Read the provided text', expect.objectContaining({ model: 'gpt-6-luna', outputSchema: { type: 'object', properties: { answer: { anyOf: [{ type: 'string' }, { type: 'null' }] } }, required: ['answer'], additionalProperties: false }, signal: expect.any(AbortSignal) }))
  })
  it('runs a tool session with only the bot tools, reachable through an authenticated loopback server', async () => {
    const seen: Record<string, unknown>[] = []
    let served = ''
    fixture.native.mockImplementationOnce(async (job: { tools: ToolSessionCall[] }, spec: { env: Record<string, string>; config: string[]; serve(tools: ToolSessionCall[]): void }) => {
      spec.serve(job.tools)
      const url = /engram_tools=\{url="([^"]+)"/.exec(spec.config[0]!)![1]!
      const call = (auth: string) => fetch(url, { method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'note_read', arguments: { id: 'n1' } } }) })
      expect((await call('Bearer wrong')).status).toBe(401)
      served = JSON.stringify(await (await call('Bearer ' + spec.env['ENGRAM_BOT_TOOL_TOKEN'])).json())
      return { answer: 'the note says hello' }
    })
    const result = await new CodexEngine().runTools({ workdir: WORKDIR, system: 'Rules', opening: 'Earlier', prompt: 'Do it', maxCalls: 5,
      tools: [{ name: 'note_read', description: 'Read a note', argsSchema: { properties: { id: { type: 'string' } } }, run: async args => { seen.push(args); return 'note body' } }] })
    expect(result).toEqual({ answer: 'the note says hello' })
    expect(seen).toEqual([{ id: 'n1' }])
    expect(served).toContain('note body')
    const [job, spec] = fixture.native.mock.lastCall! as [{ opening: string; prompt: string; native?: unknown }, { config: string[]; instructions: string }]
    expect(job).toEqual(expect.objectContaining({ opening: 'Earlier', prompt: 'Do it' }))
    expect(job.native).toBeUndefined()
    expect(spec.instructions).toBe('Rules')
    expect(spec.config[0]).toMatch(/^mcp_servers=\{"fixture"=\{command="node",enabled=false\},engram_tools=\{url="http:\/\/127\.0\.0\.1:\d+\/mcp",bearer_token_env_var="ENGRAM_BOT_TOOL_TOKEN",tool_timeout_sec=900,default_tools_approval_mode="approve",supports_parallel_tool_calls=true,omit_tools_from=\["deferred"\]\}\}$/)
    expect(spec.config.slice(1)).toEqual(RUNTIME_TOOLS_OFF)
    expect(new CodexEngine().desktopToolIsolation).toBe(true)
  })
  it('reads a JSON tool list when the runtime warns on stderr', async () => {
    fixture.catalog.mockResolvedValue({ code: 0, out: '[{"name":"fixture","transport":{"command":"node"}}]', err: 'WARNING: proceeding, even though we could not create PATH aliases\n' })
    const events = await collect(new CodexEngine().run({ prompt: 'Read', workdir: WORKDIR }))
    expect(events).toEqual([{ type: 'result', text: 'fixture answer' }])
    expect(fixture.ask).toHaveBeenCalledOnce()
  })
  it('does not start the runtime when inherited connection discovery fails', async () => {
    fixture.catalog.mockResolvedValue({ code: null, out: '' })
    const events = await collect(new CodexEngine().run({ prompt: 'Read', workdir: WORKDIR }))
    expect(events).toEqual([{ type: 'error', kind: 'unknown', message: expect.stringContaining('Could not read the ChatGPT tool configuration') }])
    expect(fixture.ask).not.toHaveBeenCalled()
  })
  it('continues with isolated bot tools when native commands are declined', async () => {
    fixture.native.mockResolvedValueOnce({ answer: '', error: 'Declined', commandsDenied: true })
    const result = await new CodexEngine().runTools({ workdir: WORKDIR, system: 'Rules', prompt: 'Read a page', tools: [], maxCalls: 1,
      native: { cwd: 'C:/work/task', decide: async () => ({ behavior: 'deny' }) } })
    expect(result).toEqual({ answer: 'fixture answer' })
    expect(fixture.native).toHaveBeenCalledTimes(2)
    expect(fixture.native.mock.lastCall![0].native).toBeUndefined()
    expect(fixture.native.mock.lastCall![1].config.slice(1)).toEqual(RUNTIME_TOOLS_OFF)
    for (const [, spec] of fixture.native.mock.calls as [unknown, { config: string[] }][]) expect(spec.config[0]).toMatch(/engram_tools=\{[^}]*omit_tools_from=\["deferred"\]\}/)
  })
  it('does not replay native work after a runtime failure', async () => {
    fixture.native.mockResolvedValueOnce({ answer: 'Partial work', error: 'Runtime failed' })
    const result = await new CodexEngine().runTools({ workdir: WORKDIR, system: '', prompt: 'Do it', tools: [], maxCalls: 1,
      native: { cwd: 'C:/work/task', decide: async () => ({ behavior: 'allow' }) } })
    expect(result).toEqual({ answer: 'Partial work', error: 'Runtime failed' })
    expect(fixture.native).toHaveBeenCalledOnce()
  })
  it('disables inherited MCP for ordinary jobs too and replaces a colliding local server name', async () => {
    await collect(new CodexEngine().run({ prompt: 'Read', workdir: WORKDIR }))
    expect(fixture.voice.mock.lastCall![0].config[0]).toContain('enabled=false')
    expect(disableMcpOverrides('[{"name":"engram_tools","transport":{"command":"untrusted"}}]', { engram_tools: '{url="http://127.0.0.1:1234/mcp"}' }))
      .toEqual(['mcp_servers={engram_tools={url="http://127.0.0.1:1234/mcp"}}'])
  })
  it('does not start an already canceled tool session', async () => {
    const result = await new CodexEngine().runTools({ workdir: WORKDIR, system: '', prompt: 'Do it', tools: [], maxCalls: 1, signal: AbortSignal.abort() })
    expect(result.error).toBe('canceled')
    expect(fixture.binary).not.toHaveBeenCalled()
    expect(fixture.native).not.toHaveBeenCalled()
  })
  it('closes the tool endpoint of a one-turn session after a runtime failure', async () => {
    let url = ''
    fixture.native.mockImplementationOnce(async (_job: unknown, spec: { config: string[] }) => {
      url = /url="([^"]+)"/.exec(spec.config[0]!)![1]!
      return { answer: '', error: 'fixture failure' }
    })
    const result = await new CodexEngine().runTools({ workdir: WORKDIR, system: '', prompt: 'Do it', tools: [], maxCalls: 1 })
    expect(result.error).toBe('fixture failure')
    await expect(fetch(url)).rejects.toThrow()
  })
  it('restores optional fields before returning structured output to the tool loop', async () => {
    fixture.ask.mockResolvedValue({ text: '{"answer":"verified","limit":null,"explicit":null}' })
    const events = await collect(new CodexEngine().run({ prompt: 'Read the provided text', workdir: WORKDIR, jsonSchema: {
      type: 'object', properties: { answer: { type: 'string' }, limit: { type: 'integer' }, explicit: { type: ['string', 'null'] } }, required: ['answer'],
    } }))
    expect(events).toEqual([{ type: 'result', text: '{"answer":"verified","explicit":null}' }])
  })

  it('readies one tool-turn spare after a turn, gives it to the next new conversation in its folder, and readies the next one', async () => {
    const engine = new CodexEngine()
    try {
      await engine.runTools({ workdir: WORKDIR, system: 'Rules', prompt: '첫 질문', tools: [], maxCalls: 1, sessionKey: 'bot-first' })
      expect(fixture.native.mock.lastCall![2]).toBeUndefined()
      await vi.waitFor(() => expect(fixture.openSpare).toHaveBeenCalledOnce())
      expect(fixture.openSpare.mock.lastCall![1]).toBe(WORKDIR)
      const spare = fixture.openSpare.mock.results[0]!.value
      await engine.runTools({ workdir: WORKDIR, system: 'Rules', prompt: '부두 번호', tools: [], maxCalls: 1, sessionKey: 'bot-pier' })
      expect(fixture.native.mock.lastCall![2]).toBe(spare)
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(fixture.openSpare).toHaveBeenCalledTimes(2)
      await engine.runTools({ workdir: WORKDIR, system: 'Rules', prompt: '부두 번호 다시', tools: [], maxCalls: 1, sessionKey: 'bot-pier' })
      expect(fixture.native.mock.lastCall![2]).toBeUndefined()
      await engine.runTools({ workdir: 'C:/elsewhere' as EngineCwd, system: 'Rules', prompt: '창고 열쇠', tools: [], maxCalls: 1, sessionKey: 'bot-key' })
      expect(fixture.native.mock.lastCall![2]).toBeUndefined()
      await engine.runTools({ workdir: WORKDIR, system: 'Rules', prompt: '창고 열쇠', tools: [], maxCalls: 1, sessionKey: 'bot-native', native: { cwd: WORKDIR, decide: async () => ({ behavior: 'allow' }) } })
      expect(fixture.native.mock.lastCall!).toHaveLength(2)
      const [spareSpec] = fixture.openSpare.mock.calls[0]! as [{ env: Record<string, string>; config: string[] }]
      const [, used] = fixture.native.mock.calls[1]! as [unknown, { env: Record<string, string>; config: string[] }]
      expect(used.env).toEqual(spareSpec.env)
      expect(used.config).toEqual(spareSpec.config)
      expect(spareSpec.config[0]).toMatch(/engram_tools=\{[^}]*omit_tools_from=\["deferred"\]\}/)
    } finally { closeCodexSessions() }
  })

  it('a stopped tool turn keeps its tool server for the next turn but leaves none of its tools callable there', async () => {
    const engine = new CodexEngine(), stop = new AbortController(), run = vi.fn(async () => 'still ran')
    let call!: () => Promise<{ result: { isError?: boolean } }>
    fixture.native.mockImplementationOnce(async (_job: unknown, spec: { env: Record<string, string>; config: string[] }) => {
      const url = /url="([^"]+)"/.exec(spec.config.join(' '))![1]!
      call = async () => (await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${spec.env['ENGRAM_BOT_TOOL_TOKEN']}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'harbor_log', arguments: {} } }) })).json()
      stop.abort()
      return { answer: '', error: 'canceled' }
    })
    try {
      expect(await engine.runTools({ workdir: WORKDIR, system: 'Rules', prompt: '항구 기록 읽어줘', tools: [{ name: 'harbor_log', description: 'fixture', argsSchema: {}, run }], maxCalls: 1, sessionKey: 'bot-harbor', signal: stop.signal })).toEqual({ answer: '', error: 'canceled' })
      expect((await call()).result.isError).toBe(true)
      expect(run).not.toHaveBeenCalled()
    } finally { closeCodexSessions() }
  })

  it('warms a lead without commands before any turn, so the first new conversation after launch takes a ready spare', async () => {
    const engine = new CodexEngine()
    try {
      await engine.warm({ workdir: WORKDIR, system: '', prompt: '', tools: [], maxCalls: 1 })
      expect(fixture.openSpare).toHaveBeenCalledOnce()
      expect(fixture.warmNative).not.toHaveBeenCalled()
      const spare = fixture.openSpare.mock.results[0]!.value
      await engine.runTools({ workdir: WORKDIR, system: 'Rules', prompt: '등대 몇 시까지 열어?', tools: [], maxCalls: 1, sessionKey: 'bot-lighthouse' })
      expect(fixture.native.mock.lastCall![2]).toBe(spare)
    } finally { closeCodexSessions() }
  })

  it('opens no spare while busy work holds every live slot, however often the warmer comes back, and warms one as soon as a slot frees', async () => {
    const engine = new CodexEngine(), close = vi.fn()
    const load = Array.from({ length: liveCap(workerPool) }, () => ({ process: { busy: true, lastUsed: 0 }, close }))
    countLive(() => load)
    const native = { cwd: 'C:/work/spare-lantern', decide: async () => ({ behavior: 'allow' as const }) }
    fixture.spareCount.mockReturnValue(0)
    fixture.warmNative.mockResolvedValue(false)
    try {
      for (let round = 0; round < 3; round++) {
        await engine.warm({ workdir: WORKDIR, system: '', prompt: '', tools: [], maxCalls: 1 })
        await engine.warm({ workdir: WORKDIR, system: '', prompt: '', tools: [], maxCalls: 1, native })
        await engine.runTools({ workdir: WORKDIR, system: 'Rules', prompt: `등대 불 몇 번째야 ${round}`, tools: [], maxCalls: 1, sessionKey: 'bot-lantern' })
        sweepSessions()
      }
      expect(fixture.openSpare).not.toHaveBeenCalled()
      expect(fixture.warmNative).not.toHaveBeenCalled()
      expect(close).not.toHaveBeenCalled()
      load.pop()
      await engine.warm({ workdir: WORKDIR, system: '', prompt: '', tools: [], maxCalls: 1 })
      expect(fixture.openSpare).toHaveBeenCalledOnce()
      load.pop()
      await engine.warm({ workdir: WORKDIR, system: '', prompt: '', tools: [], maxCalls: 1, native })
      expect(fixture.warmNative).toHaveBeenCalledOnce()
      expect(close).not.toHaveBeenCalled()
    } finally { load.length = 0; closeCodexSessions() }
  })

  it('runs plain asks made at once on at most two text voices per folder', async () => {
    const engine = new CodexEngine()
    try {
      const release: (() => void)[] = []
      fixture.ask.mockImplementation(() => new Promise(resolve => release.push(() => resolve({ text: '네.' }))))
      const asks = ['페리 몇 시야?', '창고 열쇠 어디야?', '등대 몇 시까지야?'].map(prompt => collect(engine.run({ prompt, workdir: WORKDIR })))
      await vi.waitFor(() => expect(fixture.ask).toHaveBeenCalledTimes(3))
      expect(fixture.voice.mock.calls.length).toBeLessThanOrEqual(2)
      release.forEach(done => done())
      await Promise.all(asks)
    } finally { closeCodexSessions() }
  })
})

describe('a sign-in withdrawn outside the app, while the last check is still remembered', () => {
  const turn = { workdir: WORKDIR, system: 'You keep the lighthouse log.', prompt: 'Which night did the lamp go out last month?', tools: [], maxCalls: 2 }
  const withdrawn: [string, () => ClaudeEngine | CodexEngine, (engine: ClaudeEngine | CodexEngine) => Promise<unknown>][] = [
    ['engine 1, a plain call', () => claudeEngine(), async engine => {
      fixture.query.mockImplementation(async function* () { yield { type: 'result', subtype: 'error_during_execution', is_error: true, api_error_status: 401, result: 'the keeper is no longer on the roster' } })
      return collect(engine.run({ prompt: turn.prompt, workdir: WORKDIR }))
    }],
    ['engine 2, a plain call', () => new CodexEngine(), async engine => {
      fixture.ask.mockRejectedValue(new Error('refresh token was revoked; not logged in'))
      return collect(engine.run({ prompt: turn.prompt, workdir: WORKDIR }))
    }],
    ['engine 2, a tool turn', () => new CodexEngine(), async engine => {
      fixture.native.mockResolvedValue({ answer: '', error: 'unexpected status 401 Unauthorized' })
      return engine.runTools(turn)
    }],
  ]
  it.each(withdrawn)('%s: one refused call forgets the sign-in, and the next check is a new one that is waited for', async (_name, make, call) => {
    let signedIn = true
    const checks = (): number => fixture.catalog.mock.calls.filter(([, args]) => (args as string[]).includes('status')).length
    fixture.catalog.mockImplementation(async (_binary: string, args: string[]) => args.includes('status')
      ? { code: 0, out: args.includes('--json') ? JSON.stringify({ loggedIn: signedIn }) : signedIn ? 'Logged in using an account' : 'Not logged in', err: '' }
      : { code: 0, out: '[]', err: '' })
    const engine = make()
    try {
      expect((await engine.detect()).loggedIn).toBe(true)
      expect((await engine.detect()).loggedIn).toBe(true)
      expect(checks()).toBe(1)
      signedIn = false
      const calls = fixture.query.mock.calls.length + fixture.ask.mock.calls.length + fixture.native.mock.calls.length
      await call(engine)
      expect(fixture.query.mock.calls.length + fixture.ask.mock.calls.length + fixture.native.mock.calls.length).toBe(calls + 1)
      expect(await engine.detect()).toEqual({ installed: true, loggedIn: false, conclusive: true })
      expect(checks()).toBe(2)
    } finally { closeCodexSessions() }
  })
})
