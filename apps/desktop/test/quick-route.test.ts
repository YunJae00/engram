import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MODEL_TIER, pickEngineTier, promptFor, type Engine, type EngineCwd, type QuickReply, type ReasoningEffort, type ToolSessionJob } from 'core'

const fixture = vi.hoisted(() => ({ native: vi.fn(), ask: vi.fn(), settings: vi.fn() }))
vi.mock('../src/main/brain-connections.js', () => ({ loadBrainConnections: async () => ({}), hasBrainConnection: () => false, probeConnection: vi.fn(), clearBrainConnection: vi.fn(), brainConnection: () => null, codexProviderOverrides: () => [], connectionEnvironment: () => ({}), decisionConnectionState: () => ({ available: false, reason: 'missing-connection' }) }))
vi.mock('../src/main/codex-native.js', () => ({ appServer: () => 'fixture-rpc', runCodexNative: fixture.native, warmCodexSession: vi.fn(), codexSpareCount: () => 1, codexSpareFolders: () => [], openCodexSpare: () => ({ stale: false, close: () => {} }), closeCodexSession: () => {}, closeCodexSessions: () => {} }))
vi.mock('../src/main/engine-codex-voice.js', () => ({ VoiceLost: class extends Error {}, CodexVoice: class {
  closed = false
  ask = (words: string, options: Record<string, unknown>) => fixture.ask(words, options)
  close = () => { this.closed = true }
} }))
vi.mock('../src/main/engine-cloud.js', async (original) => ({ ...await original<typeof import('../src/main/engine-cloud.js')>(), codexBinary: () => 'fixture-codex', withHelpersOnPath: () => ({ PATH: 'fixture' }) }))
vi.mock('../src/main/run-text.js', async (original) => ({ ...await original<typeof import('../src/main/run-text.js')>(), runText: async () => ({ code: 0, out: '[]' }) }))
vi.mock('../src/main/settings.js', () => ({ loadSettings: fixture.settings }))
import { CODEX_TIER, CodexEngine, closeCodexSessions } from '../src/main/engine-codex.js'
import { FIRST_LINE_FALLBACK_MS, SAFETY_LINE, beginFirstLine, endFirstLine, firstLineReady } from '../src/main/first-line.js'
import { answer, openWorld } from '../src/main/answer.js'

const WORKDIR = '/ferry' as EngineCwd
const scratch: string[] = []
beforeEach(() => {
  vi.clearAllMocks()
  closeCodexSessions()
  fixture.settings.mockResolvedValue({ codexModel: 'chosen-model' })
  fixture.native.mockResolvedValue({ answer: 'lead answer' })
  fixture.ask.mockResolvedValue({ text: '' })
})
afterEach(async () => { endFirstLine('bot-ferry'); await Promise.all(scratch.splice(0).map(dir => rm(dir, { recursive: true, force: true }))) })

type Outcome = 'answered' | 'handed' | 'silent' | 'failed' | 'timed out'
const quickBy = (outcome: Outcome) => async (): Promise<QuickReply> => {
  if (outcome === 'answered') return { text: '배는 아홉 시에 떠나요.' }
  if (outcome === 'handed') return { text: '시간표부터 볼게요.', handOff: '페리 시간표' }
  if (outcome === 'silent') return { text: '  ' }
  throw new Error(outcome === 'failed' ? 'runtime exited' : 'The voice took too long.')
}
const route = (engine: Partial<Engine>) => {
  const turn = beginFirstLine({ channel: 'bot-ferry', message: '마지막 배 몇 시야?', korean: true, interactive: true, studying: false, limited: false, secret: false, engine: async () => engine as Engine, workdir: WORKDIR, signal: new AbortController().signal, show: () => {} })
  firstLineReady('bot-ferry')
  return turn
}

const ENGINES = ['claude', 'codex'] as const
const leadWorld = async (id: (typeof ENGINES)[number], quick: () => Promise<QuickReply>, lead: string) => {
  const runTools = vi.fn(async () => ({ answer: lead }))
  const engine = { id, desktopToolIsolation: true, quick, detect: async () => ({ installed: true, loggedIn: true }), run: async function* () { yield { type: 'result', text: '' } }, runTools } as unknown as Engine
  const dir = await mkdtemp(join(tmpdir(), 'quick-route-')); scratch.push(dir)
  return { world: await openWorld(dir, engine), runTools }
}

describe('only the lead ends a turn, on every engine', () => {
  it.each(ENGINES.flatMap(id => ([
    ['answered', undefined],
    ['handed', { brief: '페리 시간표' }],
    ['silent', undefined],
    ['failed', undefined],
    ['timed out', undefined],
  ] as const).map(([outcome, expected]) => [id, outcome, expected] as const)))('on %s, a quick step that %s routes the turn to %j', async (id, outcome, expected) => {
    expect(await route({ id, quick: quickBy(outcome) })).toEqual(expected)
  })

  it('leaves an engine with no quick step, or the stand-in engine, to the lead', async () => {
    expect(await route({ id: 'codex' })).toBeUndefined()
    const quick = vi.fn(quickBy('answered'))
    expect(await route({ id: 'mock', quick })).toBeUndefined()
    expect(quick).not.toHaveBeenCalled()
  })

  const lead = '견적서는 거래처 확인 전까지 그대로 둘게요.\n\n```replies\n확인되면 알려줄게\n견적서 다시 보여줘\n```'
  it.each(ENGINES.flatMap(id => [
    [id, '그 견적서는 거래처가 확인해 줄 때까지 보내지 말고 그대로 둬 주세요', '네, 견적서 지금 보낼게요.'],
    [id, '안녕하세요', '안녕하세요! 좋은 하루예요.'],
  ]))('on %s, a whole quick answer to "%s" is withheld and the lead writes the answer byte for byte', async (id, message, quickText) => {
    const shown: string[] = []
    const { world, runTools } = await leadWorld(id as (typeof ENGINES)[number], async () => ({ text: quickText }), lead)
    const { result, trace } = await answer(world, message, { ack: { show: line => shown.push(line) } })
    expect(runTools).toHaveBeenCalledOnce()
    expect(result?.answer).toBe(lead)
    expect(trace.final.text).toBe(lead)
    expect(shown).not.toContain(quickText)
    expect(world.history.map(turn => turn.text)).not.toContain(quickText)
    expect(world.history.at(-1)).toEqual({ role: 'assistant', text: lead })
  })

  it.each(['answered', 'handed', 'silent', 'failed', 'timed out'] as const)('a quick step that %s starts the lead at the same tier as an engine with no quick step', async outcome => {
    const leads: ToolSessionJob[] = []
    const engine = (quick?: () => Promise<QuickReply>): Engine => ({
      id: 'codex', desktopToolIsolation: true, ...(quick ? { quick } : {}),
      detect: async () => ({ installed: true, loggedIn: true }),
      run: async function* () { yield { type: 'result', text: '' } },
      runTools: async (job: ToolSessionJob) => { leads.push(job); return { answer: '창고 열쇠는 두 번째 서랍에 있어요.' } },
    }) as unknown as Engine
    const world = async (one: Engine) => { const dir = await mkdtemp(join(tmpdir(), 'quick-route-')); scratch.push(dir); return openWorld(dir, one) }
    await answer(await world(engine()), '창고 열쇠 어디 뒀지?')
    const { result } = await answer(await world(engine(quickBy(outcome))), '창고 열쇠 어디 뒀지?')
    expect(result?.answer).toBe('창고 열쇠는 두 번째 서랍에 있어요.')
    expect(leads).toHaveLength(2)
    expect([leads[1]!.modelHint, leads[1]!.effort, leads[1]!.model]).toEqual([leads[0]!.modelHint, leads[0]!.effort, leads[0]!.model])
  })

  it.each(ENGINES)('on %s a whole quick answer waits silently and the safety line stands, while a hand-off line is still shown', async id => {
    vi.useFakeTimers()
    try {
      const replies: QuickReply[] = [{ text: '우체국은 다섯 시 반에 문 닫아요.' }, { text: '접수 시간 찾아볼게요.', handOff: '우체국 마감 시간 확인' }]
      for (const [n, reply] of replies.entries()) {
        const shown: string[] = []
        const channel = `bot-post-${n}`
        const turn = beginFirstLine({ channel, message: '우체국 몇 시에 닫아?', korean: true, interactive: true, studying: false, limited: false, secret: false, engine: async () => ({ id, quick: async () => reply }) as unknown as Engine, workdir: WORKDIR, signal: new AbortController().signal, show: line => shown.push(line) })
        firstLineReady(channel)
        const routed = await turn
        await vi.advanceTimersByTimeAsync(FIRST_LINE_FALLBACK_MS)
        if (reply.handOff === undefined) {
          expect(routed).toBeUndefined()
          expect(shown).toEqual([SAFETY_LINE.ko])
        } else {
          expect(routed).toEqual({ brief: '우체국 마감 시간 확인' })
          expect(shown).toEqual(['접수 시간 찾아볼게요.'])
        }
        endFirstLine(channel)
      }
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('both engines\' quick steps judge the same words, and the ChatGPT one adds none of its own', () => {
  it('gives the ChatGPT and Claude quick steps one identical prompt, and the ChatGPT voice receives it unchanged', async () => {
    const asked: Record<string, string[]> = { codex: [], claude: [] }
    for (const id of ENGINES) {
      const turn = beginFirstLine({ channel: 'bot-ferry', message: '그 견적서는 거래처가 확인해 줄 때까지 그대로 둬 주세요', korean: true, interactive: true, studying: false, limited: false, secret: false, engine: async () => ({ id, quick: async (prompt: string) => { asked[id]!.push(prompt); return { text: '네, 그대로 둘게요.' } } }) as unknown as Engine, workdir: WORKDIR, signal: new AbortController().signal, show: () => {} })
      firstLineReady('bot-ferry')
      expect(await turn).toBeUndefined()
    }
    expect(asked.codex).toEqual(asked.claude)
    expect(asked.codex).toEqual([promptFor('quick', { message: '그 견적서는 거래처가 확인해 줄 때까지 그대로 둬 주세요', korean: true, said: [] })])
    fixture.ask.mockResolvedValueOnce({ text: '네, 그대로 둘게요.' })
    await new CodexEngine().quick(asked.codex[0]!, { workdir: WORKDIR, timeoutMs: 1000 })
    expect(fixture.ask.mock.lastCall![0]).toBe(asked.codex[0])
  })

  it('names the thread\'s language to the quick step when the host knows it is Korean, so the first line is never left to the model\'s own default', async () => {
    const asked: string[] = []
    for (const [message, korean] of [['도서관 반납일 하루 미뤄줘', true], ['Push the library return back a day', false]] as const) {
      const turn = beginFirstLine({ channel: 'bot-shelf', message, korean, interactive: true, studying: false, limited: false, secret: false, engine: async () => ({ id: 'claude', quick: async (prompt: string) => { asked.push(prompt); return { text: '' } } }) as unknown as Engine, workdir: WORKDIR, signal: new AbortController().signal, show: () => {} })
      firstLineReady('bot-shelf')
      await turn
      endFirstLine('bot-shelf')
    }
    expect(asked[0]).toMatch(/at most 40 characters in Korean, /)
    expect(asked[0]).not.toMatch(/their language/)
    expect(asked[1]).toMatch(/at most 40 characters in their language, /)
    expect(asked[1]).not.toMatch(/in Korean/)
  })
})

describe('the quick step never changes the tier of a ChatGPT tool turn', () => {
  const hints = [undefined, 'fast', 'smart'] as const
  const efforts: (ReasoningEffort | undefined)[] = [undefined, 'low', 'medium', 'high']
  it.each(hints.flatMap(hint => efforts.map(effort => [hint ?? 'none', effort ?? 'unset'] as const)))('hint %s with settings effort %s', async (hintName, effortName) => {
    const modelHint = hintName === 'none' ? undefined : hintName
    const effort = effortName === 'unset' ? undefined : effortName
    const engine = new CodexEngine()
    const job = { workdir: WORKDIR, system: 'rules', prompt: '부두 번호 알려줘', tools: [], maxCalls: 2, ...(modelHint ? { modelHint } : {}), ...(effort ? { effort } : {}) }
    const expected = pickEngineTier(CODEX_TIER, modelHint, 'chosen-model', { ...(effort ? { effort } : {}), model: modelHint === 'fast' ? 'chosen-model' : undefined })
    for (const outcome of ['answered', 'handed'] as const) {
      fixture.ask.mockImplementationOnce(quickBy(outcome))
      await engine.quick('부두 번호 알려줘', { workdir: WORKDIR, timeoutMs: 1000 }).catch(() => undefined)
      await engine.runTools(job)
      const [turn, spec] = fixture.native.mock.lastCall! as [ToolSessionJob, { model?: string }]
      expect(turn.effort).toBe(expected.effort)
      expect(spec.model).toBe(expected.model)
    }
    expect(fixture.ask.mock.calls.every(call => (call[1] as { effort?: string }).effort === pickEngineTier(CODEX_TIER, MODEL_TIER.quick).effort)).toBe(true)
  })
})
