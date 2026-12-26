import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MODEL_TIER, pickEngineTier, type Engine, type EngineCwd, type ReasoningEffort, type Tier, type ToolSessionJob } from 'core'

const fixture = vi.hoisted(() => ({ native: vi.fn(), ask: vi.fn() }))
vi.mock('../src/main/brain-connections.js', () => ({ connectionFetch: vi.fn(), loadBrainConnections: async () => ({}), hasBrainConnection: () => false, probeConnection: vi.fn(), clearBrainConnection: vi.fn(), brainConnection: () => null, codexProviderOverrides: () => [], connectionEnvironment: () => ({}), decisionConnectionState: () => ({ available: false, reason: 'missing-connection' }) }))
vi.mock('../src/main/codex-native.js', () => ({ appServer: () => 'fixture-rpc', runCodexNative: fixture.native, warmCodexSession: vi.fn(), codexSpareCount: () => 1, codexSpareFolders: () => [], openCodexSpare: () => ({ stale: false, close: () => {} }), closeCodexSession: () => {}, closeCodexSessions: () => {} }))
vi.mock('../src/main/engine-codex-voice.js', () => ({ VoiceLost: class extends Error {}, CodexVoice: class {
  closed = false
  ask = (words: string, options: Record<string, unknown>) => fixture.ask(words, options)
  close = () => { this.closed = true }
} }))
vi.mock('../src/main/engine-cloud.js', async (original) => ({ ...await original<typeof import('../src/main/engine-cloud.js')>(), codexBinary: () => 'fixture-codex', withHelpersOnPath: () => ({ PATH: 'fixture' }) }))
vi.mock('../src/main/run-text.js', async (original) => ({ ...await original<typeof import('../src/main/run-text.js')>(), runText: async () => ({ code: 0, out: '[]' }) }))
import { CODEX_TIER, CodexEngine, closeCodexSessions } from '../src/main/engine-codex.js'
import { answer, openWorld } from '../src/main/answer.js'
import { ownWork } from './helpers/own-work.js'

const WORKDIR = '/ferry' as EngineCwd
const scratch: string[] = []
beforeEach(() => {
  vi.clearAllMocks()
  closeCodexSessions()
  fixture.native.mockResolvedValue({ answer: 'lead answer' })
  fixture.ask.mockResolvedValue({ text: '' })
})
afterEach(async () => { await Promise.all(scratch.splice(0).map(dir => rm(dir, { recursive: true, force: true }))) })

const ENGINES = ['claude', 'codex'] as const
const leadWorld = async (id: (typeof ENGINES)[number], lead: string, said = '') => {
  const jobs: ToolSessionJob[] = []
  const runTools = vi.fn(async (job: ToolSessionJob) => { jobs.push(job); if (said) job.onToken?.(said); return { answer: lead } })
  const engine = { id, desktopToolIsolation: true, detect: async () => ({ installed: true, loggedIn: true }), run: async function* () { yield { type: 'result', text: '' } }, runTools } as unknown as Engine
  const dir = await mkdtemp(join(tmpdir(), 'quick-route-')); scratch.push(dir)
  return { world: await openWorld(dir, engine), runTools, jobs }
}

describe('only the lead ends a turn, on every engine', () => {
  const lead = '견적서는 거래처 확인 전까지 그대로 둘게요.\n\n```replies\n확인되면 알려줄게\n견적서 다시 보여줘\n```'
  it.each(ENGINES.flatMap(id => [
    [id, '그 견적서는 거래처가 확인해 줄 때까지 보내지 말고 그대로 둬 주세요'],
    [id, '안녕하세요'],
  ]))('on %s, "%s" makes one model call, the lead\'s, which writes the answer byte for byte', async (id, message) => {
    const { world, runTools } = await leadWorld(id as (typeof ENGINES)[number], lead)
    const { result, trace } = await answer(world, message)
    expect(runTools).toHaveBeenCalledOnce()
    expect(result?.answer).toBe(lead)
    expect(trace.final.text).toBe(lead)
    expect(world.history.at(-1)).toEqual({ role: 'assistant', text: lead })
  })

  it.each(ENGINES)('on %s, the first line shown is the lead\'s own streamed sentence', async id => {
    const { world } = await leadWorld(id, '시간표부터 볼게요.\n\n마지막 배는 밤 9시예요.', '시간표부터 볼게요.\n\n')
    const { trace } = await answer(world, '마지막 배 몇 시야?')
    expect(trace.first?.text).toBe('시간표부터 볼게요.')
  })

  it.each(ENGINES)('on %s, every lead starts on the small tier with the same effort, model and chat menu, plus build when it has a team to run its own part', async id => {
    const first = await leadWorld(id, '창고 열쇠는 두 번째 서랍에 있어요.'), second = await leadWorld(id, '창고 열쇠는 두 번째 서랍에 있어요.')
    await answer(first.world, '창고 열쇠 어디 뒀지?')
    await answer(second.world, '우체국 몇 시에 닫아?')
    const [one, two] = [first.jobs[0]!, second.jobs[0]!]
    expect(one.tools.map(tool => tool.name)).not.toContain('build')
    await ownWork(first.world, '창고 열쇠 어디 뒀지?')
    await answer(first.world, '창고 열쇠 어디 뒀지?')
    const made = first.jobs[1]!
    expect([one.tier, two.tier]).toEqual([MODEL_TIER.lead, MODEL_TIER.lead])
    expect([two.effort, two.model]).toEqual([one.effort, one.model])
    expect(one.tools.map(tool => tool.name)).toEqual(two.tools.map(tool => tool.name))
    expect([made.tier, made.effort, made.model]).toEqual([one.tier, one.effort, one.model])
    expect(made.tools.map(tool => tool.name)).toContain('build')
  })
})

describe('both engines\' leads read the same words', () => {
  it('gives the ChatGPT and Claude leads one identical system text and turn for the same message', async () => {
    const message = '그 견적서는 거래처가 확인해 줄 때까지 그대로 둬 주세요'
    const seen = await Promise.all(ENGINES.map(async id => { const { world, jobs } = await leadWorld(id, '네, 그대로 둘게요.'); await answer(world, message); return jobs[0]! }))
    expect(seen[0]!.system).toBe(seen[1]!.system)
    expect(seen[0]!.prompt.replace(/\d{4}-\d\d-\d\d[^\n]*/g, '')).toBe(seen[1]!.prompt.replace(/\d{4}-\d\d-\d\d[^\n]*/g, ''))
    expect(seen[0]!.prompt).toContain(message)
  })

  it('gives the lead the request as data in a Korean and an English thread alike, with the register on the language line of a Korean thread only', async () => {
    for (const message of ['도서관 반납일 하루 미뤄줘', 'Push the library return back a day']) {
      const { world, jobs } = await leadWorld('claude', 'ok')
      await answer(world, message)
      expect(jobs[0]!.prompt).toContain(message)
      expect(jobs[0]!.prompt.includes('in 해요체 Korean')).toBe(/\p{Script=Hangul}/u.test(message))
      expect(jobs[0]!.system).not.toMatch(/해요체/)
    }
  })
})

describe('the tier of a ChatGPT tool turn comes from the one tier table', () => {
  const tiers = [undefined, 'small', 'big'] as const
  const efforts: (ReasoningEffort | undefined)[] = [undefined, 'low', 'medium', 'high']
  it.each(tiers.flatMap(tier => efforts.map(effort => [tier ?? 'none', effort ?? 'unset'] as const)))('tier %s with effort %s', async (tierName, effortName) => {
    const tier = tierName === 'none' ? undefined : tierName as Tier
    const effort = effortName === 'unset' ? undefined : effortName
    const job = { workdir: WORKDIR, system: 'rules', prompt: '부두 번호 알려줘', tools: [], maxCalls: 2, ...(tier ? { tier } : {}), ...(effort ? { effort } : {}) }
    const expected = pickEngineTier(CODEX_TIER, tier, effort ? { effort } : {})
    await new CodexEngine().runTools(job)
    const [turn, spec] = fixture.native.mock.lastCall! as [ToolSessionJob, { model?: string }]
    expect(turn.effort).toBe(expected.effort)
    expect(spec.model).toBe(expected.model)
    expect(spec.model).toBe(CODEX_TIER[tier ?? 'small'].model)
    expect(fixture.ask).not.toHaveBeenCalled()
  })
})
