import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ANSWER_NOW, continuationPrompt, createBot, createTask, listTasks, runToolSession, TEAM_ANSWER_MS, updateTask, type AgentTool, type DelegatedTask, type VaultPaths } from 'core'
import * as core from 'core'
vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))
import { type TurnKit } from '../src/main/team-runner.js'
import { teamRunner } from './peer-room.js'
import { assigned } from './assigned.js'
import { readCard } from '../../../packages/core/test/result-card.js'
import { unwrapped } from '../../../packages/core/test/outside-text.js'
import { updateBot } from 'core/src/bots'
import { fakeClock } from './helpers/fake-clock.js'

beforeEach(() => { fakeClock() })

type Run = NonNullable<Parameters<typeof teamRunner>[0]['run']>
type Report = { who: string; part?: string; state: string; result?: string }
const handed = (task: DelegatedTask): Report[] => readCard(continuationPrompt(task, 'report')).parts
const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const vault = async (tag: string): Promise<VaultPaths> => { await mkdir(temporary, { recursive: true }); return { cache: join(await mkdtemp(join(temporary, `engram-stack14-${tag}-`)), '.engram') } as unknown as VaultPaths }
const ASK = '거제랑 남해 오늘 여객선 운항 여부 하람이랑 이든이가 하나씩 맡아서 봐줘'
const PARTS = [{ who: '하람', brief: '거제 오늘 여객선 운항 여부' }, { who: '이든', brief: '남해 오늘 여객선 운항 여부' }]
const GEOJE = '거제 여객선은 오늘 첫 배부터 정상 운항해요. https://ferry.example.kr/geoje'
const crew = async (tag: string, run: Run) => {
  const paths = await vault(tag)
  for (const name of ['엔그램', '하람', '이든']) await updateBot(paths, (await createBot(paths, { name })).id, name === '엔그램' ? {} : { label: '팀원' })
  const created = await createTask(paths, ASK, 'b1')
  await updateTask(paths, created.id, t => { t.state = 'running'; t.turns = 1 })
  const quick: string[] = []
  const team = teamRunner({ paths, askFor: () => undefined, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, run })
  const kit: TurnKit = { engine: { id: 'claude', quick: async (prompt: string) => { quick.push(prompt); return undefined } } as unknown as TurnKit['engine'], workdir: {} as TurnKit['workdir'], guided: false, said: () => ASK, toolsFor: async lane => team.tools(lane, kit, () => undefined) }
  const assign = team.tools('bot-b1', kit, () => undefined).find(t => t.name === 'assign')!
  let reported!: () => void
  const report = new Promise<void>(resolve => { reported = resolve })
  team.reportTo(() => reported())
  const task = async () => (await listTasks(paths)).find(t => t.id === created.id)!
  return { team, assign, quick, report, task, id: created.id }
}
const back = async (tools: readonly AgentTool[], text: string) => { await tools.find(t => t.name === 'hand_back')!.run({ items: [{ text, sources: [text.match(/https?:\/\/\S+/)![0]] }], status: 'done' }, { task: '' }); return { answer: '', steps: [], fellBack: false } }
const whoOf = (persona = ''): '하람' | '이든' | 'helper' => persona.includes('이든') ? '이든' : persona.includes('하람') ? '하람' : 'helper'
afterEach(() => { vi.useRealTimers() })

describe('stack-14 merge: one clock', () => {
  it('the hand-back costs no model call of the host: two parts reach the result step in their own words well before 35 s, and assign never closes the turn', async () => {
    const words = { 하람: GEOJE, 이든: '남해 여객선은 오늘 오후 배가 결항이에요. https://ferry.example.kr/namhae' }
    const runs: string[] = []
    const { assign, quick, report, task } = await crew('clock', async (deps, _prompt, options = {}) => { options.onStart?.(); const who = whoOf(options.persona?.who); runs.push(who); return back(deps.tools, words[who]) })
    const began = Date.now()
    const raw = await assign.run({ ask: ASK, parts: PARTS }, { task: ASK })
    expect((JSON.parse(raw) as { started: { who: string }[] }).started.map(one => one.who)).toEqual(['하람', '이든'])
    expect(JSON.stringify(JSON.parse(raw), (key, value) => key === 'who' || key === 'part' ? '' : value)).not.toMatch(/[가-힣]/)
    await report
    expect(Date.now() - began).toBeLessThan(TEAM_ANSWER_MS)
    expect(handed(await task()).map(one => [one.who, one.part, one.state, one.result])).toEqual([['하람', '거제 오늘 여객선 운항 여부', 'done', words.하람], ['이든', '남해 오늘 여객선 운항 여부', 'done', words.이든]])
    expect(runs.sort()).toEqual(['이든', '하람'])
    expect(quick).toEqual([])
    expect(assign.closes).toBeUndefined()
  })
})

describe('stack-14 merge: a part retried empty reaches the writer as a missing part', () => {
  it('c14a retries the empty unnamed part once; it is then handed back as unfinished beside the part that has words, and nothing is written or asked by the host', async () => {
    const runs: Record<string, number> = { 하람: 0, 이든: 0, helper: 0 }
    const { assign, quick, report, task } = await crew('retry', async (deps, _prompt, options = {}) => {
      options.onStart?.()
      const who = whoOf(options.persona?.who)
      runs[who]!++
      return who === '하람' ? back(deps.tools, GEOJE) : { answer: '', steps: [], fellBack: false }
    })
    await assign.run({ ask: ASK, parts: [PARTS[0], { brief: PARTS[1]!.brief }] }, { task: ASK })
    await report
    expect(runs).toEqual({ 하람: 1, 이든: 0, helper: 2 })
    expect((await task()).team!.members.map(m => [m.role, m.attempts?.map(one => one.ended)])).toEqual([['하람', undefined], ['helper', ['no-result']]])
    const backs = handed(await task())
    expect(backs.map(one => [one.who, one.state])).toEqual([['하람', 'done'], ['helper 1', 'ended:no-result']])
    expect(backs[0]!.result).toBe(GEOJE)
    expect(backs[1]!.result).toBeUndefined()
    expect(continuationPrompt(await task(), 'report')).toContain('its name, what they found, its source link; nothing after it.\n')
    expect(quick).toEqual([])
  })
})

describe('stack-14 merge: stop', () => {
  beforeEach(() => { fakeClock(1_000) })
  const hanging = (signal: AbortSignal | undefined): Promise<never> => new Promise<never>((_, reject) => signal!.addEventListener('abort', () => reject(new Error('aborted'))))
  it('a stop during a search round starts no further round and returns at once', async () => {
    let searches = 0, started: (() => void) | undefined
    const searching = new Promise<void>(resolve => { started = resolve })
    const search: AgentTool = { name: 'search_web', description: '', argsSchema: {}, run: async (_args, context) => { searches++; started!(); return hanging(context.signal) } }
    const { team, assign, id } = await crew('stop-search', async (_deps, _prompt, options = {}) => { options.onStart?.(); await search.run({ query: '여객선 운항' }, { task: '', signal: options.signal }); return { answer: GEOJE, steps: [], fellBack: false } })
    await assign.run({ ask: ASK, parts: PARTS.slice(0, 1) }, { task: ASK })
    await searching
    const at = Date.now()
    await team.stop('bot-b1')
    await team.reportPending(id)
    expect(Date.now() - at).toBeLessThan(500)
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(searches).toBe(1)
  })

  it('a stop while one part is done and the other still writes ends the background job at once, with no further model call of any kind', async () => {
    let runs = 0, started: (() => void) | undefined
    const writing = new Promise<void>(resolve => { started = resolve })
    const { team, assign, quick, id } = await crew('stop-wait', async (deps, _prompt, options = {}) => {
      options.onStart?.(); runs++
      if (whoOf(options.persona?.who) === '하람') return back(deps.tools, GEOJE)
      started!()
      return hanging(options.signal)
    })
    await assign.run({ ask: ASK, parts: PARTS }, { task: ASK })
    await writing
    const at = Date.now()
    await team.stop('bot-b1')
    await team.reportPending(id)
    expect(Date.now() - at).toBeLessThan(500)
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(runs).toBe(2)
    expect(quick).toEqual([])
  })
})

describe('stack-14 merge: R1/T1 call count', () => {
  it('unnamed helper parts with two parts that bring data: 2 model calls, 0 quick calls (stack-13: 2 and 0)', async () => {
    const paths = await vault('count')
    const created = await createTask(paths, '강릉, 속초 오늘 바다 날씨 각각 알아봐', 'b1')
    await updateTask(paths, created.id, t => { t.state = 'running'; t.turns = 1 })
    const calls: string[] = [], quick: string[] = []
    const run: Run = async (deps, prompt, options = {}) => {
      calls.push(prompt.slice(0, 20)); options.onStart?.()
      return back(deps.tools, prompt.includes('Your part:\n강릉') ? '강릉 바다는 잔잔해요 https://sea.example.kr/gangneung' : '속초는 풍랑주의보가 있어요 https://sea.example.kr/sokcho')
    }
    const engine = { id: 'claude', quick: async (prompt: string) => { quick.push(prompt); return undefined } } as unknown as TurnKit['engine']
    const team = teamRunner({ paths, askFor: () => undefined, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, run })
    const kit: TurnKit = { engine, workdir: {} as TurnKit['workdir'], guided: false, said: () => '', toolsFor: async lane => team.tools(lane, kit, () => undefined) }
    await assigned(paths, team, kit, created.id, [{ brief: '강릉 바다 날씨' }, { brief: '속초 바다 날씨' }])
    console.log(`[stack14] R1/T1 unnamed helper parts: ${calls.length} model calls, ${quick.length} quick calls`)
    expect(calls).toHaveLength(2)
    expect(quick).toEqual([])
  })
})

describe('stack-14: the item judge reads the one deadline', () => {
  it('no judge has a clock of its own: a lookup\'s tool calls come back as they are until the part is told to finish, and are refused once it is', async () => {
    for (const gone of ['judgeTime', 'LOOKUP_RESERVE_MS', 'WIDEN_MS']) expect(gone in core, gone).toBe(false)
    let calls = 0
    const page = 'results for "q" at https://search.example/?q=1:\n- 군산 빵집 새 지점 — https://bread.example.kr/1 — 11월 3일'
    const tool: AgentTool = { name: 'search_web', effect: 'read', description: '', argsSchema: {}, run: async () => { calls++; return page } }
    const finish = new AbortController(), got: string[] = []
    const engine = { id: 'mock', runTools: async (job: { tools: { run(args: Record<string, unknown>): Promise<unknown> }[] }) => {
      for (const query of ['군산 빵집', '군산 빵집 개업']) got.push(unwrapped(String(await job.tools[0]!.run({ query }))))
      finish.abort()
      got.push(unwrapped(String(await job.tools[0]!.run({ query: '군산 제과점' }))))
      return { answer: 'ok' }
    } }
    await runToolSession({ engine: engine as never, workdir: '/x', tools: [tool] }, '군산 빵집 새 지점', { lookup: true, finishNow: finish.signal })
    expect(got[0]).toBe(page)
    expect(got[1]).toBe(page)
    expect(got[2]).toBe(ANSWER_NOW)
    expect(calls).toBe(2)
  })
})
