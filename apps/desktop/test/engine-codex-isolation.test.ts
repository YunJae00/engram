import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MODEL_TIER, pickEngineTier, type EngineCwd, type EngineEvent } from 'core'

const fixture = vi.hoisted(() => ({
  ready: vi.fn(), options: vi.fn(), threadOptions: vi.fn(), run: vi.fn(), binary: vi.fn(), settings: vi.fn(), query: vi.fn(), catalog: vi.fn(), native: vi.fn(), warmNative: vi.fn(), spareCount: vi.fn(), voice: vi.fn(), providerConfig: vi.fn(), connectionEnv: vi.fn(), connection: vi.fn(),
}))
vi.mock('../src/main/brain-connections.js', () => ({ loadBrainConnections: async () => ({}), decisionConnectionState: () => ({ available: false, reason: 'missing-connection' }), hasBrainConnection: () => false, probeConnection: vi.fn(), clearBrainConnection: vi.fn(), brainConnection: fixture.connection, codexProviderOverrides: fixture.providerConfig, connectionEnvironment: fixture.connectionEnv }))
vi.mock('../src/main/codex-native.js', () => ({ appServer: () => 'fixture-rpc', runCodexNative: fixture.native, warmCodexSession: fixture.warmNative, codexSpareCount: fixture.spareCount, codexSpareFolders: () => [] }))
vi.mock('../src/main/engine-codex-voice.js', () => ({ CodexVoice: class {
  closed = false
  spent = false
  ready = true
  key: string
  constructor(spec: { cwd: string; model?: string; effort: string; config: string[] }) { fixture.voice(spec); this.key = JSON.stringify([spec.cwd, spec.model ?? '', spec.effort, spec.config]) }
  ask = async () => '첫 자료를 살펴볼게요.'
  close = () => { this.closed = true }
} }))
vi.mock('../src/main/claude-runtime.js', () => ({ afterFirstClaudeSession: fixture.ready, claudeSessionStarted: () => {}, installedClaudeBinary: fixture.binary, loadClaudeSdk: async () => ({ query: fixture.query }) }))
vi.mock('../src/main/codex-turn.js', () => ({
  runCodexTurn: async (request: import('../src/main/codex-turn.js').CodexTurn, signal: AbortSignal) => {
    fixture.options(request.options)
    fixture.threadOptions(request.thread)
    return (await fixture.run(request.input, { outputSchema: request.outputSchema, signal })).finalResponse
  },
}))
vi.mock('../src/main/engine-cloud.js', async (original) => ({
  ...await original<typeof import('../src/main/engine-cloud.js')>(),
  codexBinary: fixture.binary,
  claudeBinary: fixture.binary,
  withHelpersOnPath: () => ({ PATH: 'fixture-runtime-path' }),
}))
vi.mock('../src/main/run-text.js', async (original) => ({ ...await original<typeof import('../src/main/run-text.js')>(), runText: fixture.catalog }))
vi.mock('../src/main/settings.js', () => ({ loadSettings: fixture.settings }))
import { CODEX_TIER, CodexEngine, RUNTIME_TOOLS_OFF, disableMcpOverrides, forgetCodexCatalog } from '../src/main/engine-codex.js'
import { lookAsHelper } from '../src/main/helper-lanes.js'
import { ClaudeEngine, fetchClaudeModels, forgetClaudeModels } from '../src/main/engine-claude.js'
import { claudeEngine, claudeInputs } from '../src/main/engine-cloud.js'

const WORKDIR = 'C:/tmp' as EngineCwd
async function collect(events: AsyncIterable<EngineEvent>): Promise<EngineEvent[]> {
  const result: EngineEvent[] = []
  for await (const event of events) result.push(event)
  return result
}

beforeEach(() => {
  forgetCodexCatalog()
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
  fixture.run.mockResolvedValue({ finalResponse: 'fixture answer' })
  fixture.query.mockImplementation(async function* () { yield { type: 'result', subtype: 'success', result: 'fixture answer' } })
})

describe('text runtime desktop isolation boundary', () => {
  it('selects the Codex model and effort for every prompt tier and honors explicit choices', () => {
    expect(pickEngineTier(CODEX_TIER, MODEL_TIER.quick, 'chosen-model')).toEqual({ effort: 'low' })
    expect(pickEngineTier(CODEX_TIER, MODEL_TIER.quick, '')).toEqual({ effort: 'low' })
    expect(pickEngineTier(CODEX_TIER, MODEL_TIER.work, 'chosen-model')).toEqual({ model: 'chosen-model', effort: 'medium' })
    expect(pickEngineTier(CODEX_TIER, MODEL_TIER.work, '')).toEqual({ effort: 'medium' })
    expect(pickEngineTier(CODEX_TIER, MODEL_TIER.deep, 'chosen-model')).toEqual({ model: 'gpt-6-astra', effort: 'high' })
    expect(pickEngineTier(CODEX_TIER, MODEL_TIER.deep, 'chosen-model', { model: 'my-model', effort: 'xhigh' })).toEqual({ model: 'my-model', effort: 'xhigh' })
    expect(pickEngineTier(CODEX_TIER, MODEL_TIER.quick, 'chosen-model', { model: '', effort: 'medium' })).toEqual({ effort: 'medium' })
  })
  it('uses the hint for unrelated questions through the real text call path', async () => {
    const engine = new CodexEngine()
    await collect(engine.run({ prompt: '달 관측 기록 요약해줘', workdir: WORKDIR, modelHint: 'fast' }))
    expect(fixture.threadOptions).toHaveBeenLastCalledWith(expect.objectContaining({ model: 'chosen-model', modelReasoningEffort: 'low' }))
    await collect(engine.run({ prompt: '바다 생물의 차이 설명해줘', workdir: WORKDIR, modelHint: 'smart' }))
    expect(fixture.threadOptions).toHaveBeenLastCalledWith(expect.objectContaining({ model: 'gpt-6-astra', modelReasoningEffort: 'high' }))
  })
  it('routes a delegated museum lookup to the smart tier', async () => {
    const engine = { id: 'codex', runTools: vi.fn(async () => ({ answer: '관찰 기록을 찾았어요.' })) } as unknown as CodexEngine
    await lookAsHelper({ channel: 'bot-museum', engine, workdir: WORKDIR, guided: false, toolsFor: async () => [], onStep: () => {} }, '고대 유리 전시 기록을 찾아줘', 0)
    expect(engine.runTools).toHaveBeenCalledWith(expect.objectContaining({ modelHint: 'smart' }))
  })
  it('uses the tested connection model for quick voice and keeps its low effort', async () => {
    fixture.connection.mockReturnValue({ model: 'gateway-tested' })
    const engine = new CodexEngine()
    expect(await engine.quick('도자기 유약 자료 찾아줘', { workdir: WORKDIR, timeoutMs: 1000 })).toEqual({ text: '첫 자료를 살펴볼게요.' })
    expect(fixture.voice).toHaveBeenLastCalledWith(expect.objectContaining({ model: 'gateway-tested', effort: 'low' }))
    await collect(engine.run({ prompt: '바둑 대회 기록 정리해줘', workdir: WORKDIR, modelHint: 'smart' }))
    expect(fixture.threadOptions).toHaveBeenLastCalledWith(expect.objectContaining({ model: 'gateway-tested', modelReasoningEffort: 'high' }))
  })
  it('sends the quick voice model at thread start and effort at turn start', async () => {
    const { CodexVoice } = await vi.importActual<typeof import('../src/main/engine-codex-voice.js')>('../src/main/engine-codex-voice.js')
    const calls: Array<{ method: string; params: Record<string, unknown> }> = []
    const voice = new CodexVoice({ cwd: WORKDIR, env: {}, config: [], model: 'gateway-tested', effort: 'low', rpc: (_options, notify) => ({
      initialize: async () => undefined,
      send: async (method, params) => {
        calls.push({ method, params })
        if (method === 'thread/start') return { thread: { id: 'voice-thread' } }
        if (method === 'turn/start') {
          setTimeout(() => {
            notify('item/completed', { threadId: 'voice-thread', turnId: 'voice-turn', item: { type: 'agentMessage', text: '첫 기록부터 볼게요.' } })
            notify('turn/completed', { threadId: 'voice-thread', turnId: 'voice-turn', turn: { status: 'completed' } })
          }, 0)
          return { turn: { id: 'voice-turn' } }
        }
        return {}
      },
      shutdown: async () => undefined,
    }) })
    try {
      expect(await voice.ask('화석 기록 살펴줘', 1000)).toBe('첫 기록부터 볼게요.')
      expect(calls[0]).toEqual({ method: 'thread/start', params: expect.objectContaining({ model: 'gateway-tested' }) })
      expect(calls[1]).toEqual({ method: 'turn/start', params: expect.objectContaining({ effort: 'low' }) })
    } finally { voice.close() }
  })
  it('passes the selected tier through tool and native calls', async () => {
    const engine = new CodexEngine()
    await engine.runTools({ workdir: WORKDIR, system: '', prompt: '산호 종류 정리', tools: [], maxCalls: 1, modelHint: 'fast' })
    expect(fixture.threadOptions).toHaveBeenLastCalledWith(expect.objectContaining({ model: 'chosen-model', modelReasoningEffort: 'low' }))
    fixture.native.mockResolvedValue({ answer: 'ok' })
    await engine.runTools({ workdir: WORKDIR, system: '', prompt: '성단 관측 기록', tools: [], maxCalls: 1, modelHint: 'smart', native: { cwd: process.cwd(), decide: async () => ({ behavior: 'allow' }) } })
    expect(fixture.native).toHaveBeenLastCalledWith(expect.objectContaining({ effort: 'high' }), expect.objectContaining({ model: 'gpt-6-astra' }))
    fixture.connection.mockReturnValue({ model: 'gateway-tested' })
    await engine.runTools({ workdir: WORKDIR, system: '', prompt: '도자기 연대 조사', tools: [], maxCalls: 1, modelHint: 'fast' })
    expect(fixture.threadOptions).toHaveBeenLastCalledWith(expect.objectContaining({ model: 'gateway-tested', modelReasoningEffort: 'low' }))
    await engine.runTools({ workdir: WORKDIR, system: '', prompt: '새 별자리 자료', tools: [], maxCalls: 1, modelHint: 'smart', native: { cwd: process.cwd(), decide: async () => ({ behavior: 'allow' }) } })
    expect(fixture.native).toHaveBeenLastCalledWith(expect.objectContaining({ effort: 'high' }), expect.objectContaining({ model: 'gateway-tested' }))
  })
  it('passes the selected model to a warmed native session', async () => {
    fixture.spareCount.mockReturnValue(0)
    fixture.warmNative.mockResolvedValue(false)
    const engine = new CodexEngine()
    await engine.warm({ workdir: WORKDIR, system: '', prompt: '', tools: [], maxCalls: 1, modelHint: 'smart', native: { cwd: process.cwd(), decide: async () => ({ behavior: 'allow' }) } })
    expect(fixture.warmNative.mock.lastCall![0]).toEqual(expect.objectContaining({ model: 'gpt-6-astra' }))
    fixture.connection.mockReturnValue({ model: 'gateway-tested' })
    await engine.warm({ workdir: WORKDIR, system: '', prompt: '', tools: [], maxCalls: 1, modelHint: 'smart', native: { cwd: process.cwd(), decide: async () => ({ behavior: 'allow' }) } })
    expect(fixture.warmNative.mock.lastCall![0]).toEqual(expect.objectContaining({ model: 'gateway-tested' }))
  })
  it('keeps the owning provider config for plain, native and restricted fallback turns', async () => {
    fixture.providerConfig.mockReturnValue(['model_provider="fixture-gateway"'])
    const engine = new CodexEngine('system')
    await collect(engine.run({ prompt: 'Read', workdir: WORKDIR }))
    expect(fixture.options.mock.lastCall![0].configOverrides).toContain('model_provider="fixture-gateway"')
    fixture.native.mockResolvedValueOnce({ answer: '', commandsDenied: true })
    await engine.runTools({ workdir: WORKDIR, system: '', prompt: 'Read', tools: [], maxCalls: 1, native: { cwd: 'C:/work/task', decide: async () => ({ behavior: 'allow' }) } })
    expect(fixture.native.mock.lastCall![1].config).toContain('model_provider="fixture-gateway"')
    expect(fixture.options.mock.lastCall![0].configOverrides).toContain('model_provider="fixture-gateway"')
    expect(fixture.providerConfig.mock.calls.every(call => call[0] === 'system')).toBe(true)
  })
  it.each([ClaudeEngine, CodexEngine])('does not prepare a canceled spare (%s)', async Engine => {
    await (Engine === ClaudeEngine ? claudeEngine() : new CodexEngine()).warm({ workdir: WORKDIR, system: '', prompt: '', tools: [], maxCalls: 1, signal: AbortSignal.abort(), native: { cwd: 'C:/work/task', decide: async () => ({ behavior: 'allow' }) } })
    expect(fixture.binary).not.toHaveBeenCalled()
    expect(fixture.catalog).not.toHaveBeenCalled()
  })

  it('caches the tool catalogue within one directory, not across project scopes', async () => {
    const engine = new CodexEngine()
    await collect(engine.run({ prompt: 'Read', workdir: WORKDIR }))
    await collect(engine.run({ prompt: 'Read again', workdir: WORKDIR }))
    expect(fixture.catalog).toHaveBeenCalledOnce()
    await collect(engine.run({ prompt: 'Other project', workdir: 'C:/other' as EngineCwd }))
    expect(fixture.catalog).toHaveBeenCalledTimes(2)
  })
  it('shares one catalogue reading among the folders made for comets, even when they start together', async () => {
    const engine = new CodexEngine()
    await Promise.all(['bot-a', 'bot-b', 'spare-1'].map(folder => collect(engine.run({ prompt: 'Read', workdir: `C:/v/.engram/work/${folder}` as EngineCwd }))))
    expect(fixture.catalog).toHaveBeenCalledOnce()
  })
  it('does not spend model discovery timeout waiting for the first session', async () => {
    vi.useFakeTimers()
    forgetClaudeModels(claudeInputs)
    try {
      fixture.ready.mockImplementationOnce(() => new Promise(resolve => setTimeout(resolve, 45_000)))
      fixture.query.mockImplementationOnce(() => ({ supportedModels: async () => {
        await new Promise(resolve => setTimeout(resolve, 30_000))
        return [{ value: 'fixture', displayName: 'Fixture', description: 'Test model' }]
      } }))
      const pending = fetchClaudeModels(claudeInputs, 'system')
      await vi.advanceTimersByTimeAsync(75_000)
      expect(await pending).toEqual([expect.objectContaining({ value: 'fixture' })])
    } finally { forgetClaudeModels(claudeInputs); vi.useRealTimers() }
  })
  it('forwards explicit effort to both runtimes instead of the fast hint', async () => {
    await collect(new CodexEngine().run({ prompt: 'Read', workdir: WORKDIR, model: 'fixture', modelHint: 'fast', effort: 'high' }))
    expect(fixture.threadOptions).toHaveBeenLastCalledWith(expect.objectContaining({ modelReasoningEffort: 'high' }))
    await collect(claudeEngine().run({ prompt: 'Read', workdir: WORKDIR, model: 'fixture', effort: 'medium' }))
    expect(fixture.query).toHaveBeenLastCalledWith(expect.objectContaining({ options: expect.objectContaining({ effort: 'medium' }) }))
  })
  it('uses explicit per-job models, including Auto, instead of the global model', async () => {
    await collect(new CodexEngine().run({ prompt: 'Read', workdir: WORKDIR, model: 'conversation-model' }))
    expect(fixture.threadOptions).toHaveBeenLastCalledWith(expect.objectContaining({ model: 'conversation-model' }))
    await collect(new CodexEngine().run({ prompt: 'Read', workdir: WORKDIR, model: '' }))
    expect(fixture.threadOptions.mock.lastCall?.[0]).not.toHaveProperty('model')
    await collect(claudeEngine().run({ prompt: 'Read', workdir: WORKDIR, model: 'filing-model' }))
    expect(fixture.query).toHaveBeenLastCalledWith(expect.objectContaining({ options: expect.objectContaining({ model: 'opus' }) }))
    expect(fixture.settings).not.toHaveBeenCalled()
  })
  it('passes attached images using the native local_image SDK input', async () => {
    const image = 'C:/fixture/workspace/.engram/chat-attachments/chart.png'
    await collect(new CodexEngine().run({ prompt: 'Read this chart', workdir: WORKDIR, imagePaths: [image], disallowTools: true }))
    expect(fixture.run).toHaveBeenCalledWith([{ type: 'text', text: 'Read this chart' }, { type: 'local_image', path: image }], expect.objectContaining({ signal: expect.any(AbortSignal) }))
  })
  it('bars inherited MCP and built-in tools in an isolated plain-text request', async () => {
    const engine = claudeEngine()
    expect(engine.desktopToolIsolation).toBe(true)
    const events = await collect(engine.run({ prompt: 'Read the supplied observation', workdir: WORKDIR, disallowTools: true, requireToolIsolation: true }))
    expect(events).toEqual([{ type: 'result', text: 'fixture answer' }])
    expect(fixture.query).toHaveBeenCalledWith(expect.objectContaining({ options: expect.objectContaining({ tools: [], strictMcpConfig: true, settingSources: [] }) }))
    expect(fixture.options).not.toHaveBeenCalled()
  })

  it('isolates selected-app plain-text decisions without exposing inherited tools', async () => {
    const events = await collect(new CodexEngine().run({ prompt: 'Operate the selected app', workdir: WORKDIR, disallowTools: true, requireToolIsolation: true }))
    expect(events).toEqual([{ type: 'result', text: 'fixture answer' }])
    expect(fixture.options.mock.lastCall![0].configOverrides).toEqual(['mcp_servers={"fixture"={command="node",enabled=false}}', ...RUNTIME_TOOLS_OFF])
    expect(fixture.catalog).toHaveBeenCalledWith('fixture-codex', ['-C', WORKDIR, 'mcp', 'list', '--json'], expect.any(Number), expect.any(Object), expect.any(Object))
  })

  it('keeps ordinary text jobs read-only with the runtime tools off', async () => {
    const events = await collect(new CodexEngine().run({ prompt: 'Read the provided text', workdir: WORKDIR, disallowTools: true, jsonSchema: { type: 'object', properties: { answer: { type: 'string' } } } }))
    expect(events).toEqual([{ type: 'result', text: 'fixture answer' }])
    expect(fixture.options).toHaveBeenCalledWith({ codexPathOverride: 'fixture-codex', env: { PATH: 'fixture-runtime-path' }, configOverrides: ['mcp_servers={"fixture"={command="node",enabled=false}}', ...RUNTIME_TOOLS_OFF] })
    expect(RUNTIME_TOOLS_OFF).toEqual(expect.arrayContaining(['features.shell_tool=false', 'features.unified_exec=false', 'features.apps=false', 'features.plugins=false', 'features.computer_use=false']))
    expect(RUNTIME_TOOLS_OFF).not.toContain('features.code_mode_host=false')
    expect(fixture.threadOptions).toHaveBeenCalledWith(expect.objectContaining({ sandboxMode: 'read-only', approvalPolicy: 'never', webSearchMode: 'disabled', networkAccessEnabled: false, model: 'chosen-model' }))
    expect(fixture.run).toHaveBeenCalledWith('Read the provided text', expect.objectContaining({ outputSchema: { type: 'object', properties: { answer: { anyOf: [{ type: 'string' }, { type: 'null' }] } }, required: ['answer'], additionalProperties: false }, signal: expect.any(AbortSignal) }))
  })

  it('runs a tool session with only the comet tools, reachable through an authenticated loopback server', async () => {
    const seen: Record<string, unknown>[] = []
    let served = ''
    fixture.run.mockImplementationOnce(async (input: string) => {
      const options = fixture.options.mock.lastCall![0] as { env: Record<string, string>; configOverrides: string[] }
      const url = /engram_comet=\{url="([^"]+)"/.exec(options.configOverrides[0]!)![1]!
      const call = (auth: string) => fetch(url, { method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'note_read', arguments: { id: 'n1' } } }) })
      expect((await call('Bearer wrong')).status).toBe(401)
      served = JSON.stringify(await (await call('Bearer ' + options.env['ENGRAM_COMET_TOOL_TOKEN'])).json())
      return { finalResponse: 'answer from ' + input.split('\n\n').length + ' parts' }
    })
    const tokens: string[] = []
    const result = await new CodexEngine().runTools({ workdir: WORKDIR, system: 'Rules', opening: 'Earlier', prompt: 'Do it', maxCalls: 5, onToken: text => tokens.push(text),
      tools: [{ name: 'note_read', description: 'Read a note', argsSchema: { properties: { id: { type: 'string' } } }, run: async args => { seen.push(args); return 'note body' } }] })
    expect(result).toEqual({ answer: 'answer from 4 parts' })
    expect(tokens).toEqual(['answer from 4 parts'])
    expect(seen).toEqual([{ id: 'n1' }])
    expect(served).toContain('note body')
    const options = fixture.options.mock.lastCall![0] as { configOverrides: string[] }
    expect(options.configOverrides[0]).toMatch(/^mcp_servers=\{"fixture"=\{command="node",enabled=false\},engram_comet=\{url="http:\/\/127\.0\.0\.1:\d+\/mcp",bearer_token_env_var="ENGRAM_COMET_TOOL_TOKEN",tool_timeout_sec=900,default_tools_approval_mode="approve"\}\}$/)
    expect(options.configOverrides.slice(1)).toEqual(RUNTIME_TOOLS_OFF)
    expect(fixture.threadOptions).toHaveBeenLastCalledWith(expect.objectContaining({ sandboxMode: 'read-only', approvalPolicy: 'never', webSearchMode: 'disabled', networkAccessEnabled: false }))
    expect(new CodexEngine().desktopToolIsolation).toBe(true)
  })

  it('reads a JSON tool list when the runtime warns on stderr', async () => {
    fixture.catalog.mockResolvedValue({ code: 0, out: '[{"name":"fixture","transport":{"command":"node"}}]', err: 'WARNING: proceeding, even though we could not create PATH aliases\n' })
    const events = await collect(new CodexEngine().run({ prompt: 'Read', workdir: WORKDIR, disallowTools: true }))
    expect(events).toEqual([{ type: 'result', text: 'fixture answer' }])
    expect(fixture.run).toHaveBeenCalledOnce()
  })

  it('does not start the SDK when inherited connection discovery fails', async () => {
    fixture.catalog.mockResolvedValue({ code: null, out: '' })
    const events = await collect(new CodexEngine().run({ prompt: 'Read', workdir: WORKDIR, disallowTools: true }))
    expect(events).toEqual([{ type: 'error', kind: 'unknown', message: expect.stringContaining('Could not read the ChatGPT tool configuration') }])
    expect(fixture.run).not.toHaveBeenCalled()
  })

  it('continues with isolated comet tools when native commands are declined', async () => {
    fixture.native.mockResolvedValueOnce({ answer: '', error: 'Declined', commandsDenied: true })
    const result = await new CodexEngine().runTools({ workdir: WORKDIR, system: 'Rules', prompt: 'Read a page', tools: [], maxCalls: 1,
      native: { cwd: 'C:/work/task', decide: async () => ({ behavior: 'deny' }) } })
    expect(result).toEqual({ answer: 'fixture answer' })
    expect(fixture.native).toHaveBeenCalledOnce()
    expect(fixture.options.mock.lastCall![0].configOverrides.slice(1)).toEqual(RUNTIME_TOOLS_OFF)
    expect(fixture.threadOptions).toHaveBeenLastCalledWith(expect.objectContaining({ sandboxMode: 'read-only', approvalPolicy: 'never', networkAccessEnabled: false }))
  })

  it('does not replay native work after a runtime failure', async () => {
    fixture.native.mockResolvedValueOnce({ answer: 'Partial work', error: 'Runtime failed' })
    const result = await new CodexEngine().runTools({ workdir: WORKDIR, system: '', prompt: 'Do it', tools: [], maxCalls: 1,
      native: { cwd: 'C:/work/task', decide: async () => ({ behavior: 'allow' }) } })
    expect(result).toEqual({ answer: 'Partial work', error: 'Runtime failed' })
    expect(fixture.run).not.toHaveBeenCalled()
  })

  it('disables inherited MCP for ordinary jobs too and replaces a colliding local server name', async () => {
    await collect(new CodexEngine().run({ prompt: 'Read', workdir: WORKDIR }))
    expect(fixture.options.mock.lastCall![0].configOverrides[0]).toContain('enabled=false')
    expect(disableMcpOverrides('[{"name":"engram_comet","transport":{"command":"untrusted"}}]', { engram_comet: '{url="http://127.0.0.1:1234/mcp"}' }))
      .toEqual(['mcp_servers={engram_comet={url="http://127.0.0.1:1234/mcp"}}'])
  })

  it('does not start an already canceled tool session', async () => {
    const result = await new CodexEngine().runTools({ workdir: WORKDIR, system: '', prompt: 'Do it', tools: [], maxCalls: 1, signal: AbortSignal.abort() })
    expect(result.error).toBe('canceled')
    expect(fixture.binary).not.toHaveBeenCalled()
    expect(fixture.run).not.toHaveBeenCalled()
  })

  it('closes the tool endpoint after a runtime failure', async () => {
    let url = ''
    fixture.run.mockImplementationOnce(async () => {
      url = /url="([^"]+)"/.exec(fixture.options.mock.lastCall![0].configOverrides[0])![1]!
      throw new Error('fixture failure')
    })
    const result = await new CodexEngine().runTools({ workdir: WORKDIR, system: '', prompt: 'Do it', tools: [], maxCalls: 1 })
    expect(result.error).toBe('fixture failure')
    await expect(fetch(url)).rejects.toThrow()
  })

  it('restores optional fields before returning structured output to the tool loop', async () => {
    fixture.run.mockResolvedValue({ finalResponse: '{"answer":"verified","limit":null,"explicit":null}' })
    const events = await collect(new CodexEngine().run({ prompt: 'Read the provided text', workdir: WORKDIR, jsonSchema: {
      type: 'object', properties: { answer: { type: 'string' }, limit: { type: 'integer' }, explicit: { type: ['string', 'null'] } }, required: ['answer'],
    } }))
    expect(events).toEqual([{ type: 'result', text: '{"answer":"verified","explicit":null}' }])
  })
})
