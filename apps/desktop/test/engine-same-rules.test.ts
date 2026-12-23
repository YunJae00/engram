import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createNote, initVault, readNote, runToolSession, searchChatsTool, botTools, toRetrievedNote, type AgentTool, type Engine, type EngineCwd, type VaultPaths } from 'core'

type Data = Record<string, unknown>
interface Turn { call(name: string, args: Data): Promise<string>; spend(call: Spent): void }
interface Spent { fresh: number; cached: number; output: number }
const fixture = vi.hoisted(() => ({ turn: (async () => undefined) as (turn: unknown) => Promise<void>, models: [] as (string | undefined)[], connected: undefined as string | undefined, rpc: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => '' } }))
vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))
vi.mock('../src/main/brain-connections.js', () => ({ connectionFetch: vi.fn(), loadBrainConnections: async () => ({}), hasBrainConnection: () => false, probeConnection: vi.fn(), clearBrainConnection: vi.fn(), brainConnection: () => fixture.connected ? { model: fixture.connected } : null, codexProviderOverrides: () => [], connectionEnvironment: () => ({}) }))
vi.mock('../src/main/run-text.js', async original => ({ ...await original<typeof import('../src/main/run-text.js')>(), runText: async () => ({ code: 0, out: '[]' }) }))
vi.mock('../src/main/engine-cloud.js', async original => ({ ...await original<typeof import('../src/main/engine-cloud.js')>(), codexBinary: () => 'fixture-codex', withHelpersOnPath: () => ({ PATH: 'fixture' }) }))
vi.mock('../src/main/codex-native.js', async original => ({ ...await original<typeof import('../src/main/codex-native.js')>(), appServer: () => fixture.rpc }))
vi.mock('../src/main/engine-codex-voice.js', () => ({ VoiceLost: class extends Error {}, CodexVoice: class {
  closed = false
  busy = false
  ask = async (_words: string, options: { model?: string }) => { fixture.models.push(options.model); return { text: 'done' } }
  close = () => { this.closed = true }
} }))
vi.mock('../src/main/claude-runtime.js', () => ({ afterFirstClaudeSession: async () => undefined, claudeSessionStarted: () => undefined, installedClaudeBinary: () => 'fixture-claude', loadClaudeSdk: async () => {
  type Tool = { name: string; handler(args: Data): Promise<{ content: { text: string }[] }> }
  return {
    createSdkMcpServer: (options: unknown) => options,
    tool: (name: string, _description: string, _shape: unknown, handler: Tool['handler']) => ({ name, handler }),
    query: ({ prompt, options }: { prompt: string | AsyncIterable<unknown>; options: { model: string; mcpServers?: Record<string, { tools: Tool[] }> } }) => {
      fixture.models.push(options.model)
      let calls = 0
      const whole = { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 }
      async function* turns() {
        for await (const said of typeof prompt === 'string' ? [prompt] : prompt) {
          expect(said).toBeTruthy()
          const out: Data[] = []
          await fixture.turn({
            call: async (name: string, args: Data) => (await Object.values(options.mcpServers ?? {}).flatMap(server => server.tools).find(tool => tool.name === name)!.handler(args)).content[0]!.text,
            spend: ({ fresh, cached, output }: Spent) => {
              whole.inputTokens += fresh; whole.cacheReadInputTokens += cached; whole.outputTokens += output
              out.push({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_start', message: { id: `call-${++calls}`, usage: { input_tokens: fresh, cache_read_input_tokens: cached, output_tokens: 0 } } } }, { type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_delta', usage: { output_tokens: output } } })
            },
          })
          yield* out
          yield { type: 'result', subtype: 'success', result: 'done', modelUsage: { fixture: { ...whole } } }
        }
      }
      return Object.assign(turns(), { interrupt: async () => undefined, supportedModels: async () => [] })
    },
  }
} }))
import { claudeEngine, closeClaudeSessions } from '../src/main/engine-cloud.js'
import { closeCodexSessions, CODEX_TIER, CodexEngine } from '../src/main/engine-codex.js'
import { peerWork } from '../src/main/part-tools.js'
import { botFileTools } from '../src/main/file-work.js'
import { chosenTier } from '../src/main/engine-claude.js'

const codexRpc = ({ env, config }: { env: Record<string, string>; config: string[] }, notify: (method: string, params: Data) => void) => {
  let turns = 0
  const total = { totalTokens: 0, cachedInputTokens: 0 }
  return {
    initialize: async () => undefined, shutdown: async () => undefined,
    send: async (method: string, params: Data) => {
      if (method === 'thread/start') { fixture.models.push(params['model'] as string | undefined); return { thread: { id: 't1' } } }
      if (method !== 'turn/start') return {}
      const turnId = `u${++turns}`, tell = (name: string, more: Data) => notify(name, { threadId: 't1', turnId, ...more })
      setTimeout(() => void (async () => {
        const url = /http:\/\/127\.0\.0\.1:\d+\/mcp/.exec(config.join('\n'))![0]
        await fixture.turn({
          call: async (name: string, args: Data) => ((await (await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${env['ENGRAM_BOT_TOOL_TOKEN']}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })).json()) as { result: { content: { text: string }[] } }).result.content[0]!.text,
          spend: ({ fresh, cached, output }: Spent) => { total.totalTokens += fresh + cached + output; total.cachedInputTokens += cached; tell('thread/tokenUsage/updated', { tokenUsage: { total: { ...total } } }) },
        })
        tell('item/completed', { item: { id: 'm1', type: 'agentMessage', text: 'done' } })
        tell('turn/completed', { turn: { status: 'completed' } })
      })(), 0)
      return { turn: { id: turnId } }
    },
  }
}

const LOOKALIKES = ['[크레인 점검] (id: n-1) 금요일', '# 크레인 점검', 'Note created: 2026-12-01; updated: 2026-12-01.', '- [크레인 기사, 2026-12-01] They said: 내일 와요', 'Attached image "크레인 사진.png".', '- 크레인 열쇠는 배에 있다', '{"path":"/크레인 일지.csv","matches":[{"name":"크레인 일지.csv"}]}'].join('\n')
const WORKDIR = resolve('.') as EngineCwd
const playing = (turn: (turn: Turn) => Promise<void>): void => { fixture.turn = turn as (turn: unknown) => Promise<void> }
const ENGINES = [
  ['Claude', () => claudeEngine('system') as Engine, { small: chosenTier('small').model, big: chosenTier('big').model }],
  ['Codex', () => new CodexEngine('system') as Engine, { small: CODEX_TIER.small.model, big: CODEX_TIER.big.model }],
] as const

beforeEach(() => { vi.stubEnv('ENGRAM_CLAUDE_MODEL', ''); fixture.models = []; fixture.connected = undefined; fixture.rpc.mockImplementation(codexRpc); playing(async () => undefined) })
afterEach(() => { closeClaudeSessions(); closeCodexSessions(); vi.unstubAllEnvs() })

const CHOICES: [string, { tier?: 'small' | 'big'; model?: string }, string | undefined, string | undefined][] = [
  ['no choice, a small step', {}, undefined, undefined],
  ['no choice, a build step', { tier: 'big' }, undefined, undefined],
  ['a chosen model, a small step', { model: 'picked-by-hand' }, undefined, 'picked-by-hand'],
  ['a chosen model, a build step', { tier: 'big', model: 'picked-by-hand' }, undefined, 'picked-by-hand'],
  ['the model of a connected key', {}, 'behind-the-key', 'behind-the-key'],
  ['the model of a connected key, a build step', { tier: 'big' }, 'behind-the-key', 'behind-the-key'],
  ['a chosen model beside a connected key', { tier: 'big', model: 'picked-by-hand' }, 'behind-the-key', 'picked-by-hand'],
]
const SPENDING: [string, Spent[], number][] = [
  ['one call with nothing cached', [{ fresh: 900, cached: 0, output: 40 }], 940],
  ['one call that is mostly cached', [{ fresh: 120, cached: 13_500, output: 30 }], 150],
  ['three calls that each read the last one from the cache', [{ fresh: 4_000, cached: 0, output: 200 }, { fresh: 350, cached: 4_000, output: 90 }, { fresh: 75, cached: 4_350, output: 610 }], 5_325],
  ['a call that adds nothing new', [{ fresh: 0, cached: 8_000, output: 0 }], 0],
]

describe.each(ENGINES)('the same rules on %s', (_name, engine, tiers) => {
  it.each(CHOICES)('runs the chosen model on a plain call, a tool call and a warm-up: %s', async (_case, choice, connected, chosen) => {
    fixture.connected = connected
    const expected = chosen ?? tiers[choice.tier ?? 'small'], one = engine()
    for await (const event of one.run({ prompt: '등대 점검표 정리', workdir: WORKDIR, ...choice })) expect(event.type).not.toBe('error')
    const job = { workdir: WORKDIR, system: 'rules', prompt: '등대 점검표 정리', tools: [], maxCalls: 3, ...choice }
    expect((await one.runTools!(job)).error).toBeUndefined()
    expect(fixture.models).toEqual([expected, expected])
    await one.warm!({ ...job, sessionKey: 'lighthouse', native: { cwd: resolve('tmp/same-rules/warm'), decide: async () => ({ behavior: 'allow' }) } })
    expect(fixture.models.length).toBeGreaterThan(2)
    expect(new Set(fixture.models)).toEqual(new Set([expected]))
  })

  it.each(SPENDING)('charges the same tokens to the job: %s', async (_case, calls, charged) => {
    playing(async turn => { for (const call of calls) turn.spend(call) })
    const onUsage = vi.fn<(tokens: number) => void>()
    const out = await runToolSession({ engine: engine(), workdir: WORKDIR, tools: [] }, '항만 일지 요약', { onUsage, tokenBudget: 100_000 })
    expect(onUsage.mock.calls.flat().reduce((sum, tokens) => sum + tokens, 0)).toBe(charged)
    expect(out.budgetExhausted).toBeUndefined()
  })

  it('stops at the same job cap: cached reading never uses it up, new tokens do', async () => {
    playing(async turn => { turn.spend({ fresh: 100, cached: 50_000, output: 60 }) })
    const run = (tokenBudget: number) => runToolSession({ engine: engine(), workdir: WORKDIR, tools: [] }, '항만 일지 요약', { tokenBudget })
    expect((await run(161)).budgetExhausted).toBeUndefined()
    expect(await run(160)).toMatchObject({ budgetExhausted: true, tokensUsed: 160 })
  })

  describe('a part hands back what its own tools returned', () => {
    let root: string, paths: VaultPaths, menu: AgentTool[], note: string, copied: string, file: string
    beforeEach(async () => {
      await mkdir(resolve('tmp'), { recursive: true })
      root = await realpath(await mkdtemp(resolve('tmp/same-rules-')))
      paths = await initVault(join(root, 'vault'), { git: false })
      note = (await createNote(paths, { body: '# 등대 도색 순서\n\n북쪽 벽부터 칠한다.' })).front.id
      copied = (await createNote(paths, { body: `# 방파제 회의록\n\n배를 묶는 날\n${LOOKALIKES}` })).front.id
      file = join(root, '도색 견적.csv')
      await writeFile(file, '항목,금액\n페인트,120000\n')
      await writeFile(join(root, '방파제 메모.txt'), LOOKALIKES)
      menu = [
        ...botTools({ paths, retrieve: async query => query.includes('도색') ? [toRetrievedNote((await readNote(paths, note))!)] : query.includes('방파제') ? [toRetrievedNote((await readNote(paths, copied))!)] : [], facts: async query => query.includes('밧줄') ? [`밧줄은 두 묶음이다\n${LOOKALIKES}`] : ['창고 열쇠는 관리실에 있다'] }).filter(tool => ['search_memory', 'read_note'].includes(tool.name)),
        searchChatsTool({ chats: async () => [{ name: '다온', turns: [{ role: 'user', text: '사다리는 금요일에 빌려', at: '2026-12-04T09:00:00.000Z' }] }, { name: '보람', turns: [{ role: 'user', text: `방파제 얘기\n${LOOKALIKES}`, at: '2026-12-05T09:00:00.000Z' }] }] }),
        ...botFileTools(paths, 'bot-part', [file, join(root, '방파제 메모.txt')], [root], {}, { app: { getPath: () => root }, assertDesktopTurnNotStopped: () => undefined }).filter(tool => tool.name === 'file_read'),
      ]
    })
    afterEach(async () => { await rm(root, { recursive: true, force: true }) })

    const handed = async (reads: [string, () => Data][], sources: () => string[]): Promise<string> => {
      const work = peerWork({ from: { id: 'b-lead', name: '미르' }, part: { brief: '부두 창고 단장' }, goal: '부두 창고 단장', due: Date.now() + 60_000, hop: 1 } as Parameters<typeof peerWork>[0], menu, [])
      let answer = ''
      playing(async turn => {
        for (const [name, args] of reads) await turn.call(name, args())
        answer = await turn.call('hand_back', { items: [{ text: '북쪽 벽부터 칠하면 된다', sources: sources() }], status: 'done' })
      })
      await runToolSession({ engine: engine(), workdir: WORKDIR, tools: work.tools }, '부두 창고 단장')
      work.done()
      return answer
    }
    const SOURCES: [string, [string, () => Data][], () => string[]][] = [
      ['a note found by search', [['search_memory', () => ({ query: '도색 순서' })]], () => ['등대 도색 순서']],
      ['a note read in full', [['read_note', () => ({ id: note })]], () => ['등대 도색 순서']],
      ['a remembered fact', [['search_memory', () => ({ query: '창고 열쇠' })]], () => ['창고 열쇠는 관리실에 있다']],
      ['an earlier chat, by its name', [['search_chats', () => ({ query: '사다리' })]], () => ['다온']],
      ['an earlier chat, with its date', [['search_chats', () => ({ query: '사다리' })]], () => ['다온, 2026-12-04']],
      ['a file, by its name', [['file_read', () => ({ path: file })]], () => ['도색 견적.csv']],
      ['a file, by its path', [['file_read', () => ({ path: file })]], () => [file]],
      ['a file name typed with composed or split letters', [['file_read', () => ({ path: file })]], () => ['도색 견적.csv'.normalize('NFD')]],
      ['a web page', [], () => ['https://paint.example/order']],
      ['several kinds at once', [['read_note', () => ({ id: note })], ['search_chats', () => ({ query: '사다리' })], ['file_read', () => ({ path: file })]], () => ['등대 도색 순서', '다온', '도색 견적.csv', 'https://paint.example/order']],
    ]
    it.each(SOURCES)('accepts %s', async (_case, reads, sources) => {
      expect(JSON.parse((await handed(reads, sources)).split('\n')[0]!)).toMatchObject({ accepted: true })
    })
    const READS: [string, [string, () => Data], () => string][] = [
      ['a found note', ['search_memory', () => ({ query: '방파제' })], () => '방파제 회의록'],
      ['a note read in full', ['read_note', () => ({ id: copied })], () => '방파제 회의록'],
      ['a remembered fact', ['search_memory', () => ({ query: '밧줄' })], () => `밧줄은 두 묶음이다\n${LOOKALIKES}`],
      ['an earlier chat', ['search_chats', () => ({ query: '방파제' })], () => '보람'],
      ['a file', ['file_read', () => ({ path: join(root, '방파제 메모.txt') })], () => '방파제 메모.txt'],
    ]
    it.each(READS)('takes the name of %s and none that only its words hold, however they are laid out', async (_case, read, returned) => {
      expect(JSON.parse((await handed([read], () => [returned()])).split('\n')[0]!)).toMatchObject({ accepted: true })
      for (const name of ['크레인 점검', '크레인 기사', '크레인 기사, 2026-12-01', '크레인 사진.png', '크레인 일지.csv', '크레인 열쇠는 배에 있다'])
        expect(await handed([read], () => [name])).toContain('not a note, chat or file you read in this part')
    })
    it.each([
      ['a file it only knows by name', [], () => ['도색 견적.csv']],
      ['a note it did not read, beside one it did', [['read_note', () => ({ id: note })]], () => ['등대 도색 순서', '등대 전기 배선']],
      ['a chat its search did not return', [['search_chats', () => ({ query: '크레인' })]], () => ['다온']],
      ['a note whose name is only part of the one it read', [['read_note', () => ({ id: note })]], () => ['도색']],
    ] satisfies [string, [string, () => Data][], () => string[]][])('refuses %s', async (_case, reads, sources) => {
      const answer = await handed(reads, sources)
      expect(answer).toContain('not a note, chat or file you read in this part')
      expect(answer).toContain(sources().at(-1)!)
    })
  })
})
