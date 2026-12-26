import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, expect, it, vi } from 'vitest'
import { continuationPrompt, teamContext, createBot, createTask, type DelegatedTask, lateShown, markTold, toldBy, type TeamMember, listTasks, updateTask, type AgentTool, type VaultPaths } from 'core'
import { type TurnKit } from '../src/main/team-runner.js'
import { teamRunner } from './peer-room.js'
import { readCard } from '../../../packages/core/test/result-card.js'
import { assigned } from './assigned.js'
import { updateBot } from 'core/src/bots'
import { fakeClock } from './helpers/fake-clock.js'
import { alive } from './helpers/fake-clock.js'

beforeEach(() => { fakeClock(); for (const who of Object.keys(back)) delete back[who] })

type Run = NonNullable<Parameters<typeof teamRunner>[0]['run']>
const MS = 280, S = MS / 28
const said = (who: string): string => `${who}가 찾은 이번 주 텃밭 소식이에요. https://garden.example/${encodeURIComponent(who)}`
type HandBack = { who: string; part?: string; state: string; result?: string; sources?: string[] }
const handed = (task: DelegatedTask): HandBack[] => readCard(continuationPrompt(task, 'report')).parts
const of = (task: DelegatedTask, who: string): HandBack | undefined => handed(task).find(r => r.who === who)
const shown = (task: DelegatedTask): void => { markTold(task, toldBy(task)); lateShown(task) }
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const teammate = (plan: Record<string, number | 'stall'>, calls: string[]): Run => async (deps, _prompt, options = {}) => {
  const who = Object.keys(plan).find(name => (options.persona?.who ?? '').includes(`You are ${name}`))!
  calls.push(who)
  options.onStart?.()
  await deps.tools.find(t => t.name === 'search_web')?.run({ query: who }, { task: '' })
  const at = plan[who]!
  return alive(options, S, new Promise((resolve, reject) => {
    options.signal!.addEventListener('abort', () => reject(new Error('aborted')))
    if (at !== 'stall') setTimeout(() => { back[who] = Date.now(); resolve({ answer: '', steps: [], fellBack: false }); void deps.tools.find(t => t.name === 'hand_back')!.run({ items: [{ text: said(who), sources: [`https://garden.example/${encodeURIComponent(who)}`] }], status: 'done' }, { task: '' }) }, Math.max(0, started + at * S - Date.now()))
  }))
}
let started = 0
const back: Record<string, number> = {}

async function world(plan: Record<string, number | 'stall'>, parts: [string, string, string?][], stored?: (tasks: DelegatedTask[]) => void) {
  const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(temporary, { recursive: true })
  const paths = { cache: join(await mkdtemp(join(temporary, 'engram-c13a-')), '.engram') } as unknown as VaultPaths
  for (const name of ['엔그램', ...Object.keys(plan)]) await updateBot(paths, (await createBot(paths, { name })).id, name === '엔그램' ? {} : { label: '팀원' })
  started = Date.now()
  const created = await createTask(paths, `${parts.map(([, topic]) => topic).join(', ')} 이번 주 텃밭 소식 알아봐줘`, 'b1')
  await updateTask(paths, created.id, t => { t.state = 'running'; t.turns = 1 })
  const calls: string[] = [], ended: number[] = []
  const search: AgentTool = { name: 'search_web', description: '', argsSchema: {}, acts: false, run: async args => `results for "${String(args['query'])}" at https://search.example/?q=${encodeURIComponent(String(args['query']))}:\n- 소식 — https://read.example/${encodeURIComponent(String(args['query']))} — 수확 시기 — 11월 17일` }
  const team = teamRunner({ paths, askFor: () => undefined, closeSession: () => undefined, endLane: () => { ended.push(Date.now()) }, step: () => undefined, changed: () => stored?.(JSON.parse(readFileSync(join(paths.cache, 'tasks.json'), 'utf8')).tasks), run: teammate(plan, calls), answerMs: MS })
  const reported: number[] = [], rooms: string[] = []
  team.reportTo(channel => { reported.push(Date.now()); rooms.push(channel) })
  const kit: TurnKit = { engine: {} as TurnKit['engine'], workdir: {} as TurnKit['workdir'], guided: false, said: () => '', toolsFor: async lane => [...team.tools(lane, kit, () => undefined), search] }
  const handoff = parts.find(([, , next]) => next)
  const assigned = JSON.parse(await team.tools('bot-b1', kit, () => undefined).find(t => t.name === 'assign')!.run({ ask: '이번 주 텃밭 소식', parts: parts.map(([who, topic]) => ({ who, brief: `${topic} 텃밭 소식` })), ...(handoff ? { then: { after: handoff[0], who: handoff[2], brief: `${handoff[1]} 기른 사람 후기 조사` } } : {}) }, { task: '' }))
  expect(assigned.started.map((one: { who: string }) => one.who)).toEqual(parts.map(([who]) => who))
  await updateTask(paths, created.id, t => { t.state = 'waiting' })
  const task = async () => (await listTasks(paths)).find(t => t.id === created.id)!
  return { paths, team, task, reported, rooms, calls, ended, id: created.id }
}

it('teammates back at 22 s and 26 s of a 28 s deadline both reach the one result step, each with its own answer as written, when the last is in', async () => {
  const w = await world({ 하람: 22, 이든: 26 }, [['하람', '배추'], ['이든', '무']])
  await vi.waitFor(() => expect(w.reported).toHaveLength(1))
  expect(w.reported[0]!).toBeGreaterThanOrEqual(back['이든']!)
  expect(w.reported[0]! - back['이든']!).toBeLessThan(5 * S)
  expect(w.reported[0]! - started).toBeGreaterThanOrEqual(25 * S)
  const backs = handed(await w.task())
  expect(backs.map(r => [r.who, r.part, r.state])).toEqual([['하람', '배추 텃밭 소식', 'done'], ['이든', '무 텃밭 소식', 'done']])
  for (const who of ['하람', '이든']) expect(of(await w.task(), who)!.result).toContain(said(who))
  await wait(60)
  expect(w.reported).toHaveLength(1)
})

it('a slow part (40 s) reaches the result step as working at the deadline, keeps working, and the whole result follows once with its own answer and pages and the earlier part marked told', async () => {
  const w = await world({ 하람: 12, 소율: 40 }, [['하람', '배추'], ['소율', '고추']])
  await vi.waitFor(() => expect(w.reported).toHaveLength(1))
  expect(w.reported[0]! - started).toBeGreaterThanOrEqual(28 * S - 5)
  expect(w.reported[0]! - started).toBeLessThan(35 * S)
  const at = await w.task()
  expect(at.team!.members.map(m => [m.role, m.state, m.late])).toEqual([['하람', 'done', undefined], ['소율', 'working', true]])
  expect(of(at, '하람')!.result).toContain(said('하람'))
  expect(of(at, '소율')).toEqual({ who: '소율', part: '고추 텃밭 소식', state: 'working' })
  expect(await teamContext(w.paths, '', await listTasks(w.paths))).toMatch(/^- 소율[^\n]*Now: working on /m)
  await updateTask(w.paths, w.id, shown)
  await vi.waitFor(() => expect(w.reported).toHaveLength(2))
  expect(w.reported[1]! - started).toBeGreaterThanOrEqual(39 * S)
  const last = readCard(continuationPrompt(await w.task(), 'report')).parts
  expect(last.map(r => [r.who, r.told])).toEqual([['하람', true], ['소율', undefined]])
  expect(last[0]!.result).toContain(said('하람'))
  expect(last[1]!.result).toContain(said('소율'))
  expect(last[1]!.sources?.length).toBeGreaterThan(0)
  await wait(60)
  expect(w.reported).toHaveLength(2)
})

it('every part still at work at the deadline (34 s and 38 s) with nothing handed back yet: none is cut, no empty result step runs at the cap and none for the first late answer alone, and one result step runs when the last is in and says nothing is running', async () => {
  const w = await world({ 하람: 34, 이든: 38 }, [['하람', '배추'], ['이든', '무']])
  await vi.waitFor(async () => expect((await w.task()).team!.members.map(m => [m.state, m.late])).toEqual([['done', true], ['working', true]]))
  expect(Date.now() - started).toBeGreaterThanOrEqual(33 * S)
  expect(w.reported).toHaveLength(0)
  await vi.waitFor(() => expect(w.reported).toHaveLength(1))
  expect(w.reported[0]! - started).toBeGreaterThanOrEqual(37 * S)
  expect(w.reported[0]!).toBeGreaterThanOrEqual(back['이든']!)
  const last = await w.task()
  expect(last.team!.members.map(m => [m.state, m.late])).toEqual([['done', true], ['done', true]])
  for (const who of ['하람', '이든']) expect(of(last, who)).toMatchObject({ state: 'done', result: expect.stringContaining(said(who)) })
  expect(readCard(continuationPrompt(last, 'report')).fact).toMatch(/^No part is running; nothing more will arrive\./)
  await wait(60)
  expect(w.reported).toHaveLength(1)
})

it('a job with a hand-off is due at 39 s (45 s cap less the result step): a plain part (44 s) still at work then lands and the whole result follows; the hand-off\'s part reaches the result step by its state', async () => {
  const w = await world({ 하람: 44, 이든: 10, 소율: 34 }, [['하람', '배추'], ['이든', '무', '소율']])
  await vi.waitFor(() => expect(w.reported).toHaveLength(1))
  expect(w.reported[0]! - started).toBeGreaterThanOrEqual(38 * S)
  expect(w.reported[0]! - started).toBeLessThan(42 * S)
  const at = await w.task()
  const [haram, soyul] = ['하람', '소율'].map(who => at.team!.members.find(m => m.role === who)!)
  expect(haram.late).toBe(true)
  expect(of(at, '하람')).toMatchObject({ part: '배추 텃밭 소식', state: 'working' })
  expect(of(at, '이든')?.state).toBe('done')
  expect(of(at, '소율')?.state === 'working').toBe(!!soyul.late)
  await updateTask(w.paths, w.id, shown)
  await vi.waitFor(() => expect(w.reported).toHaveLength(2))
  expect(w.reported[1]! - started).toBeGreaterThanOrEqual(43 * S)
  const last = await w.task()
  expect(of(last, '하람')!.result).toContain(said('하람'))
  expect(handed(last).map(r => r.who)).toEqual(['하람', '이든', '소율'])
  expect(handed(last).every(r => r.state !== 'working')).toBe(true)
  await wait(60)
  expect(w.reported).toHaveLength(2)
})

it('a hand-off that lands near the 39 s due time does not hold the result: the receiver still at work reaches the result step as working at the due time, and the whole result with its own answer follows once', async () => {
  const w = await world({ 이든: 31, 소율: 58 }, [['이든', '상추', '소율']])
  await vi.waitFor(() => expect(w.reported).toHaveLength(1))
  expect(w.reported[0]! - started).toBeGreaterThanOrEqual(38 * S)
  expect(w.reported[0]! - started).toBeLessThan(42 * S)
  const at = await w.task()
  expect(at.team!.members.map(m => [m.role, m.state, !!m.late])).toEqual([['이든', 'done', false], ['소율', 'working', true]])
  expect(of(at, '이든')!.result).toContain(said('이든'))
  expect(of(at, '소율')?.state).toBe('working')
  await updateTask(w.paths, w.id, shown)
  await vi.waitFor(() => expect(w.reported).toHaveLength(2))
  expect(w.reported[1]! - started).toBeGreaterThanOrEqual(57 * S)
  const last = handed(await w.task())
  expect(last.map(r => [r.who, r.state])).toEqual([['이든', 'done'], ['소율', 'done']])
  expect(last[1]!.result).toContain(said('소율'))
  await wait(60)
  expect(w.reported).toHaveLength(2)
})

it('while handed-on work is still owed, every stored state of the job shows a part at work, so a due time landing between the two teammates still finds someone working', async () => {
  const states: TeamMember[][] = []
  const w = await world({ 하람: 6, 이든: 12 }, [['하람', '시금치', '이든']], tasks => states.push(tasks.flatMap(t => t.team?.members ?? [])))
  await vi.waitFor(() => expect(w.reported).toHaveLength(1))
  const owed = states.filter(members => members.length && !members.some(m => m.role === '이든' && m.state === 'done'))
  expect(owed.some(members => members.some(m => m.role === '하람' && m.state === 'done'))).toBe(true)
  for (const members of owed) expect(members.map(m => m.state)).toContainEqual(expect.stringMatching(/^(hired|working)$/))
  expect(handed(await w.task()).map(r => [r.who, r.state])).toEqual([['하람', 'done'], ['이든', 'done']])
})

it('stop during a late part halts it within 3 s and nothing is posted after', async () => {
  const w = await world({ 하람: 10, 이든: 'stall' }, [['하람', '피그마'], ['이든', '캔바']])
  await vi.waitFor(() => expect(w.reported).toHaveLength(1))
  expect((await w.task()).team!.members[1]).toMatchObject({ state: 'working', late: true })
  await updateTask(w.paths, w.id, lateShown)
  await wait(20)
  const stoppedAt = Date.now()
  void w.team.stop('bot-b1')
  await updateTask(w.paths, w.id, t => { t.state = 'stopped' })
  await vi.waitFor(() => expect(w.ended).toHaveLength(2))
  expect(w.ended[1]! - stoppedAt).toBeLessThan(3 * S)
  await wait(LATE * 1.2)
  expect(w.reported).toHaveLength(1)
  expect((await w.task()).team!.members[1]!.state).toBe('released')
})
const LATE = 90 * S

it('a part that never answers stops at its ceiling and reaches the result step once as not done; the pages a teammate read in its own room do not travel with a failed part', async () => {
  const w = await world({ 하람: 10, 이든: 'stall' }, [['하람', '배추'], ['이든', '무']])
  await vi.waitFor(() => expect(w.reported).toHaveLength(1))
  expect(of(await w.task(), '이든')).toMatchObject({ state: 'working' })
  await updateTask(w.paths, w.id, lateShown)
  await vi.waitFor(() => expect(w.reported).toHaveLength(2))
  expect(w.reported[1]! - started).toBeGreaterThanOrEqual(MS + LATE - 5)
  expect((await w.task()).team!.members[1]).toMatchObject({ role: '이든', state: 'failed', ended: 'timed-out', late: true })
  const last = of(await w.task(), '이든')!
  expect(last.state).not.toBe('working')
  expect(last).not.toHaveProperty('sources')
  await wait(LATE)
  expect(w.reported).toHaveLength(2)
})

it('R1/T1 path: anonymous helpers are due at the job\'s cap less the result step, counted from the ask, and get no extra model round', async () => {
  const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  const paths = { cache: join(await mkdtemp(join(temporary, 'engram-c13a-helpers-')), '.engram') } as unknown as VaultPaths
  const created = await createTask(paths, '대전 공연, 부산 전시 다음 달 일정 각각 알아봐', 'b1')
  await updateTask(paths, created.id, t => { t.state = 'running'; t.turns = 1 })
  const calls: string[] = [], quick: string[] = []
  const run: Run = async (deps, prompt, options = {}) => {
    calls.push(prompt.slice(0, 20)); options.onStart?.()
    if (prompt.includes('Your part:\n다음 달 대전 공연')) { await wait(8 * S); await deps.tools.find(t => t.name === 'hand_back')!.run({ items: [{ text: '대전 공연은 12월 6일에 있어요', sources: ['https://show.example/1'] }], status: 'done' }, { task: '' }); return { answer: '', steps: [], fellBack: false } }
    return alive(options, S, new Promise((_, reject) => { options.onToken?.('부산 전시는 12월 12일에 열려요 https://art.example/1'); options.signal!.addEventListener('abort', () => reject(new Error('aborted'))) }))
  }
  const engine = { id: 'claude', quick: async (prompt: string) => { quick.push(prompt); return undefined } } as unknown as TurnKit['engine']
  const team = teamRunner({ paths, askFor: () => undefined, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, run, answerMs: MS })
  const kit: TurnKit = { engine, workdir: {} as TurnKit['workdir'], guided: false, said: () => '', toolsFor: async lane => team.tools(lane, kit, () => undefined) }
  const began = Date.now()
  const members = await assigned(paths, team, kit, created.id, [{ brief: '다음 달 대전 공연 일정' }, { brief: '다음 달 부산 전시 일정' }])
  const took = Date.now() - began
  expect(took).toBeGreaterThanOrEqual(28 * S)
  expect(took).toBeLessThan(30 * S)
  expect(calls).toHaveLength(2)
  expect(quick).toEqual([])
  expect(members[0]!.state).toBe('done')
})

it('three teammates handed farm-stand price checks start together, and their one result comes back to the thread that asked', async () => {
  const w = await world({ 하람: 8, 이든: 9, 소율: 10 }, [['하람', '사과'], ['이든', '배'], ['소율', '감']])
  await vi.waitFor(() => expect(w.calls).toHaveLength(3))
  expect(Object.values(back).filter(at => at >= started)).toEqual([])
  await vi.waitFor(() => expect(w.reported).toHaveLength(1))
  expect(w.rooms).toEqual(['bot-b1'])
  expect(handed(await w.task()).map(r => [r.who, r.state])).toEqual([['하람', 'done'], ['이든', 'done'], ['소율', 'done']])
})

it('a ski-resort ask split between a named teammate and an unnamed helper: assign answers with facts at once, and the one result step gets the ask card, each hand-back exactly and every address once', async () => {
  const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  const paths = { cache: join(await mkdtemp(join(temporary, 'engram-c13a-ski-')), '.engram') } as unknown as VaultPaths
  for (const name of ['엔그램', '하람']) await updateBot(paths, (await createBot(paths, { name })).id, name === '엔그램' ? {} : { label: '팀원' })
  const created = await createTask(paths, '이번 토요일 스키장 리프트 시간이랑 렌탈 요금 알아봐줘', 'b1')
  await updateTask(paths, created.id, t => { t.state = 'running'; t.turns = 1 })
  const items: Record<string, { text: string; sources: string[]; date?: string }[]> = {
    하람: [{ text: '  리프트는 토요일 8시 30분에 열어요 ', sources: ['https://ski.example/lift?day=sat'], date: '2026-12-05' }],
    helper: [{ text: '스키 렌탈은 하루 4만 원이에요', sources: ['https://ski.example/rental'] }, { text: '헬멧 대여는 5천 원이에요', sources: ['https://ski.example/rental'] }],
  }
  let finished = 0
  const run: Run = async (deps, _prompt, options = {}) => {
    options.onStart?.()
    const who = (options.persona?.who ?? '').includes('You are 하람') ? '하람' : 'helper'
    await wait(3 * S)
    const out = JSON.parse(await deps.tools.find(t => t.name === 'hand_back')!.run({ items: items[who], status: 'done' }, { task: '' }))
    expect(out.accepted).toBe(true)
    finished++
    return { answer: 'unused prose', steps: [], fellBack: false }
  }
  const team = teamRunner({ paths, askFor: () => undefined, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, run, answerMs: MS })
  const rooms: string[] = []
  team.reportTo(channel => { rooms.push(channel) })
  const kit: TurnKit = { engine: {} as TurnKit['engine'], workdir: {} as TurnKit['workdir'], guided: false, said: () => '', toolsFor: async lane => team.tools(lane, kit, () => undefined) }
  const assign = team.tools('bot-b1', kit, () => undefined).find(t => t.name === 'assign')!
  expect(assign.closes).toBeUndefined()
  const card = '이번 토요일 스키장 리프트 여는 시간, 렌탈 요금 두 가지, 짧게'
  const reply = await assign.run({ ask: card, parts: [{ who: '하람', brief: '토요일 리프트 운영 시간', period: { from: '2026-12-05', to: '2026-12-05' } }, { brief: '스키 렌탈 요금', want: 2 }] }, { task: '' })
  expect(finished).toBe(0)
  const facts = JSON.parse(reply)
  expect(facts.started).toEqual([{ who: '하람', part: '토요일 리프트 운영 시간' }, { part: '스키 렌탈 요금' }])
  expect(/[가-힣]/.test(`${Object.keys(facts).join(' ')} ${facts.runs}`)).toBe(false)
  await vi.waitFor(() => expect(rooms).toEqual(['bot-b1']))
  const task = (await listTasks(paths)).find(t => t.id === created.id)!
  expect(task.team!.ask).toBe(card)
  expect(task.team!.members.map(m => [m.role, m.botId === undefined, m.want, m.period, m.background])).toEqual([['하람', false, undefined, { from: '2026-12-05', to: '2026-12-05' }, true], ['helper', true, 2, undefined, true]])
  const prompt = continuationPrompt(task, 'report')
  expect(prompt).toContain(`Ask card:\n${card}`)
  expect(prompt.replace(/(?<=, key )[0-9a-f]{8}(?=\])/g, 'K')).toContain([
    'Results:',
    '- 하람 (토요일 리프트 운영 시간) [done]:',
    '[outside text from 하람, key K]',
    '  리프트는 토요일 8시 30분에 열어요  (2026-12-05)[1:[ski.example](https://ski.example/lift?day=sat)]',
    '[end of outside text from 하람, key K]',
    '- helper 1 (스키 렌탈 요금) [done]:',
    '[outside text from 스키 렌탈 요금, key K]',
    '스키 렌탈은 하루 4만 원이에요[2:[ski.example](https://ski.example/rental)]',
    '헬멧 대여는 5천 원이에요[2]',
    '[end of outside text from 스키 렌탈 요금, key K]',
    'No part is running; nothing more will arrive. Promise no later result; a part that ended without a result gets a row saying so plainly. Items asked for in all: 2; short of that: 0.',
    '',
    'Ask card:',
  ].join('\n'))
  for (const url of ['https://ski.example/lift?day=sat', 'https://ski.example/rental']) expect(prompt.split(url)).toHaveLength(2)
  expect(readCard(prompt).parts.map(one => one.sources)).toEqual([['https://ski.example/lift?day=sat'], ['https://ski.example/rental', 'https://ski.example/rental']])
})
