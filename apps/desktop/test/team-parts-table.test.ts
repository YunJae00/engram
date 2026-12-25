import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, expect, it, vi } from 'vitest'
import { AuthError, QuotaError, LATE_CEILING_MS, TEAM_ANSWER_MS, changeLinks, continuationPrompt, createBot, createTask, listTasks, loadBots, partFact, readBotTranscript, updateTask, type AgentTool, type VaultPaths } from 'core'
import { updateBot } from 'core/src/bots'
import { type TurnKit } from '../src/main/team-runner.js'
import { teamRunner } from './peer-room.js'
import { PART_WATCH_MS } from '../src/main/stall-watch.js'
import { fakeClock } from './helpers/fake-clock.js'

beforeEach(() => { fakeClock() })

type Run = NonNullable<Parameters<typeof teamRunner>[0]['run']>
type Options = NonNullable<Parameters<Run>[2]>
const page = 'https://ferry.example/times'
const search: AgentTool = { name: 'search_web', acts: false, effect: 'read', description: '', argsSchema: {}, run: async () => `results for "ferry" at https://search.example/?q=ferry:\n- timetable — ${page} — Saturday — 2026-12-12` }
const moves: string[] = []
const move: AgentTool = { name: 'file_move', acts: false, effect: 'act', description: '', argsSchema: {}, run: async args => { moves.push(String((args as { to?: string }).to)); return '{"moved":true}' } }
const slowPage: AgentTool = { name: 'open_page', acts: false, effect: 'read', description: '', argsSchema: {}, run: () => new Promise<string>(() => undefined) }
const hang = (signal: AbortSignal | undefined): Promise<never> => new Promise((_, reject) => signal!.addEventListener('abort', () => reject(new Error('aborted'))))
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const hand = (tools: readonly AgentTool[], text: string) => tools.find(t => t.name === 'hand_back')!.run({ items: [{ text, sources: [page] }], status: 'done' }, { task: '' })
const found = { answer: '', steps: [], fellBack: false }
const lone = '완도 여객선 첫 배 시간'
const chain = [{ who: '서연', brief: '서연: 막배 시간' }, { brief: lone }], after = { who: '다온', brief: '그 시간에 맞춰 하루 일정 짜기' }
const mate = (options: Options): boolean => /서연|다온/.test(options.persona?.who ?? '')

async function desk(tag: string, run: Run, more: Partial<Parameters<typeof teamRunner>[0]> = {}, setupMs = 0, extra: AgentTool[] = []) {
  const root = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(root, { recursive: true })
  const paths = { cache: join(await mkdtemp(join(root, `engram-parts-${tag}-`)), '.engram') } as unknown as VaultPaths
  for (const name of ['오픈어스', '다온', '서연']) await updateBot(paths, (await createBot(paths, { name })).id, name === '오픈어스' ? {} : { label: '팀원' })
  const created = await createTask(paths, '완도 여객선 첫 배 시간 알아봐줘', 'b1')
  await updateTask(paths, created.id, t => { t.state = 'running'; t.turns = 1 })
  const team = teamRunner({ paths, askFor: () => undefined, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, run, ...more })
  const kit: TurnKit = { engine: {} as TurnKit['engine'], workdir: {} as TurnKit['workdir'], guided: false, said: () => '', toolsFor: async lane => { if (setupMs && lane.includes('~')) await wait(setupMs); return [...team.tools(lane, kit, () => undefined), search, move, ...extra] } }
  const reported: string[] = []
  team.reportTo(channel => { reported.push(channel) })
  const task = async () => (await listTasks(paths)).find(t => t.id === created.id)!
  const members = async () => (await task()).team?.members ?? []
  const assign = (parts: Record<string, unknown>[], then?: Record<string, unknown>) => team.tools('bot-b1', kit, () => undefined).find(t => t.name === 'assign')!.run({ ask: '완도 여객선', parts, ...(then ? { then } : {}) }, { task: '' })
  const settled = async () => { await vi.waitFor(() => expect(reported.length).toBeGreaterThan(0)); return members() }
  return { team, task, members, assign, settled, reported, paths }
}

it('never-started: an attempt with no response by the start window is cut and the same brief runs once more', async () => {
  let runs = 0
  const w = await desk('never', async (deps, _prompt, options: Options = {}) => {
    if (mate(options)) { await hand(deps.tools, '막배는 저녁 여섯 시예요.'); return found }
    options.onStart?.()
    if (++runs === 1) return hang(options.signal)
    await hand(deps.tools, '첫 배는 아침 일곱 시예요.'); return found
  })
  const at = Date.now()
  await w.assign(chain, after)
  const one = (await w.settled()).find(m => m.role === 'helper')
  expect(runs).toBe(2)
  expect(one).toMatchObject({ state: 'done', attempts: [{ by: lone, ended: 'never-started' }] })
  expect(Date.now() - at).toBeGreaterThanOrEqual(PART_WATCH_MS.start)
  expect(partFact(one!)).toMatchObject({ as: 'found', by: lone })
})

it('slow first response: a first word after the silence window but inside the start window is not a stall', async () => {
  let runs = 0
  const w = await desk('slow', async (deps, _prompt, options: Options = {}) => {
    runs++
    await wait(PART_WATCH_MS.silence + 1_000)
    options.onStart?.(); await hand(deps.tools, '첫 배는 아침 일곱 시예요.'); return found
  })
  await w.assign([{ who: '다온', brief: '완도 여객선 첫 배 시간' }])
  const [one] = await w.settled()
  expect(runs).toBe(1)
  expect(one).toMatchObject({ state: 'done' })
  expect(one).not.toHaveProperty('attempts')
  expect(one).not.toHaveProperty('ended')
})

it('slow setup: tool loading longer than the start window, then a first response on time after dispatch, is neither never-started nor retried', async () => {
  let runs = 0
  const w = await desk('setup', async (deps, _prompt, options: Options = {}) => {
    runs++
    options.onStart?.()
    await wait(PART_WATCH_MS.start / 2)
    options.onToken?.('첫'); await hand(deps.tools, '첫 배는 아침 일곱 시예요.'); return found
  }, { answerMs: 120_000 }, PART_WATCH_MS.start * 120_000 / TEAM_ANSWER_MS + 1_000)
  await w.assign([{ who: '다온', brief: '완도 여객선 첫 배 시간' }])
  const [one] = await w.settled()
  expect(runs).toBe(1)
  expect(one).toMatchObject({ state: 'done' })
  expect(one).not.toHaveProperty('attempts')
  expect(one).not.toHaveProperty('ended')
})

it('not yet dispatched: a wait inside the engine longer than the start window before the start signal is not judged by the start window', async () => {
  let runs = 0
  const w = await desk('queued', async (deps, _prompt, options: Options = {}) => {
    runs++
    await wait(PART_WATCH_MS.start * 120_000 / TEAM_ANSWER_MS + 1_000)
    options.onStart?.(); options.onToken?.('첫'); await hand(deps.tools, '첫 배는 아침 일곱 시예요.'); return found
  }, { answerMs: 120_000 })
  await w.assign([{ who: '다온', brief: '완도 여객선 첫 배 시간' }])
  const [one] = await w.settled()
  expect(runs).toBe(1)
  expect(one).toMatchObject({ state: 'done' })
  expect(one).not.toHaveProperty('attempts')
})

it('a helper cut off for time after it read something is told to finish in the run it read in, and what it hands back there is its result', async () => {
  const prompts: string[] = [], sessions: (string | undefined)[] = []
  const w = await desk('helper-close', async (deps, prompt, options: Options = {}) => {
    prompts.push(prompt); sessions.push(options.session)
    options.onStart?.(); options.onToken?.('첫')
    await deps.tools.find(tool => tool.name === 'search_web')!.run({ query: 'ferry' }, { task: '' })
    void deps.tools.find(tool => tool.name === 'open_page')!.run({ url: page }, { task: '' })
    await new Promise<void>(go => options.finishNow!.addEventListener('abort', () => go(), { once: true }))
    await hand(deps.tools, '토요일 첫 배는 아침 일곱 시예요.'); return found
  }, {}, 0, [slowPage])
  await w.assign([{ brief: lone }])
  const [one] = await w.settled()
  expect(prompts).toHaveLength(1)
  expect(sessions).toEqual([one!.sessionKey])
  expect(one).toMatchObject({ state: 'done', handBack: { status: 'done', items: [{ text: '토요일 첫 배는 아침 일곱 시예요.', sources: [page] }] } })
  expect(one).not.toHaveProperty('ended')
})

it('a helper cut off for time that read nothing is not told to finish and ends as out of time', async () => {
  let runs = 0, told: boolean | undefined
  const w = await desk('helper-empty', async (deps, _prompt, options: Options = {}) => { runs++; options.onStart?.(); options.onToken?.('첫'); options.signal!.addEventListener('abort', () => { told = options.finishNow!.aborted }, { once: true }); void deps.tools.find(tool => tool.name === 'open_page')!.run({ url: page }, { task: '' }); return hang(options.signal) }, {}, 0, [slowPage])
  await w.assign([{ brief: lone }])
  const [one] = await w.settled()
  expect(runs).toBe(1)
  expect(told).toBe(false)
  expect(one).toMatchObject({ ended: 'timed-out' })
})

it('never dispatched: an attempt the engine never takes ends once as timed out at the late ceiling and is not retried', async () => {
  let runs = 0
  const w = await desk('unsent', async (_deps, _prompt, options: Options = {}) => { runs++; return hang(options.signal) })
  const at = Date.now()
  await w.assign([{ who: '다온', brief: '완도 여객선 첫 배 시간' }])
  await vi.waitFor(async () => expect((await w.members())[0]).toMatchObject({ ended: 'timed-out' }))
  expect(Date.now() - at).toBeGreaterThanOrEqual(LATE_CEILING_MS)
  await vi.advanceTimersByTimeAsync(PART_WATCH_MS.start * 2)
  expect(runs).toBe(1)
  expect((await w.members())[0]).not.toHaveProperty('attempts')
})

it.each([14_000, 16_000, PART_WATCH_MS.start - 100])('start signal at dispatch, first content at %i ms: inside the start window it is neither stalled nor retried', async quiet => {
  let runs = 0
  const w = await desk('quiet', async (deps, _prompt, options: Options = {}) => {
    runs++
    options.onStart?.()
    await wait(quiet)
    options.onToken?.('첫'); await hand(deps.tools, '첫 배는 아침 일곱 시예요.'); return found
  })
  const at = Date.now()
  await w.assign([{ who: '다온', brief: '완도 여객선 첫 배 시간' }])
  const [one] = await w.settled()
  expect(runs).toBe(1)
  expect(Date.now() - at).toBeLessThan(PART_WATCH_MS.start)
  expect(one).toMatchObject({ state: 'done' })
  expect(one).not.toHaveProperty('attempts')
  expect(one).not.toHaveProperty('ended')
})

it('start signal with no content: the attempt ends as never started at the start window, not as a stall at the silence window', async () => {
  let runs = 0
  const w = await desk('mute', async (deps, _prompt, options: Options = {}) => {
    if (mate(options)) { await hand(deps.tools, '막배는 저녁 여섯 시예요.'); return found }
    options.onStart?.()
    if (++runs === 1) return hang(options.signal)
    options.onToken?.('첫'); await hand(deps.tools, '첫 배는 아침 일곱 시예요.'); return found
  }, { answerMs: 60_000 })
  const at = Date.now()
  await w.assign(chain, after)
  const one = (await w.settled()).find(m => m.role === 'helper')
  expect(runs).toBe(2)
  expect(one).toMatchObject({ state: 'done', attempts: [{ by: lone, ended: 'never-started' }] })
  expect(Date.now() - at).toBeGreaterThanOrEqual(Math.floor(PART_WATCH_MS.start * 60_000 / TEAM_ANSWER_MS))
})

it('true stall: silence after the first response ends the attempt as stalled and it is retried', async () => {
  let runs = 0
  const w = await desk('stall', async (deps, _prompt, options: Options = {}) => {
    if (mate(options)) { await hand(deps.tools, '막배는 저녁 여섯 시예요.'); return found }
    options.onStart?.(); options.onToken?.('첫')
    if (++runs === 1) return hang(options.signal)
    await hand(deps.tools, '첫 배는 아침 일곱 시예요.'); return found
  }, { answerMs: 60_000 })
  const at = Date.now()
  await w.assign(chain, after)
  const one = (await w.settled()).find(m => m.role === 'helper')
  expect(runs).toBe(2)
  expect(one).toMatchObject({ state: 'done', attempts: [{ by: lone, ended: 'stalled' }] })
  expect(Date.now() - at).toBeLessThan(PART_WATCH_MS.start * 60_000 / TEAM_ANSWER_MS)
})

it('slow page: a reading tool that runs past the silence window is not a stall, and its end counts as heard', async () => {
  let runs = 0
  const silence = PART_WATCH_MS.silence * 120_000 / TEAM_ANSWER_MS
  const slow: AgentTool = { ...search, name: 'open_page', run: async () => { await wait(silence + 10_000); return `opened ${page}: 첫 배 07:00` } }
  const w = await desk('slow-page', async (deps, _prompt, options: Options = {}) => {
    if (mate(options)) { await hand(deps.tools, '막배는 저녁 여섯 시예요.'); return found }
    runs++
    options.onStart?.(); options.onToken?.('첫')
    await deps.tools.find(t => t.name === 'open_page')!.run({ url: page }, { task: '' })
    await wait(silence - 1_000)
    await hand(deps.tools, '첫 배는 아침 일곱 시예요.'); return found
  }, { answerMs: 120_000 }, 0, [slow])
  await w.assign(chain, after)
  const one = (await w.settled()).find(m => m.role === 'helper')
  expect(runs).toBe(1)
  expect(one).toMatchObject({ state: 'done' })
  expect(one).not.toHaveProperty('attempts')
})

it('approval hold: silence while the person is asked never counts as a stall', async () => {
  let runs = 0, asking = false
  const w = await desk('hold', async (deps, _prompt, options: Options = {}) => {
    runs++
    options.onStart?.(); options.onToken?.('첫')
    asking = true; await wait(PART_WATCH_MS.silence * 2); asking = false
    options.onUsage?.(10); await hand(deps.tools, '첫 배는 아침 일곱 시예요.'); return found
  }, { waitingForPerson: () => asking, answerMs: 120_000 })
  await w.assign([{ who: '다온', brief: '완도 여객선 첫 배 시간' }])
  const [one] = await w.settled()
  expect(runs).toBe(1)
  expect(one).toMatchObject({ state: 'done' })
  expect(one).not.toHaveProperty('attempts')
})

it('empty hand-back, helper attribution and token charging: a named part is not tried again, an unnamed helper gets one fresh attempt under one budget', async () => {
  let own = 0, runs = 0
  const budgets: number[] = [], keys: (string | undefined)[] = []
  const w = await desk('empty', async (deps, _prompt, options: Options = {}) => {
    options.onStart?.()
    if (options.persona?.who.includes('다온')) { own++; return { answer: '', steps: [], fellBack: false } }
    budgets.push(options.tokenBudget ?? 0); keys.push(options.session); options.onUsage?.(300)
    if (++runs < 2) return { answer: '', steps: [], fellBack: false }
    await hand(deps.tools, '첫 배는 아침 일곱 시예요.'); return found
  })
  await w.assign([{ who: '다온', brief: '완도 여객선 첫 배 시간' }, { brief: '완도 여객선 막배 시간' }])
  const [one, two] = await w.settled()
  expect([own, runs]).toEqual([1, 2])
  expect(one).toMatchObject({ role: '다온', ended: 'no-result', sessionKey: '' })
  expect(one).not.toHaveProperty('attempts')
  expect(one).not.toHaveProperty('helper')
  expect(partFact(one!)).toMatchObject({ as: 'ended', by: '다온' })
  expect(two).toMatchObject({ role: 'helper', attempts: [{ by: '완도 여객선 막배 시간', ended: 'no-result' }] })
  expect(two).not.toHaveProperty('helper')
  expect(partFact(two!)).toMatchObject({ as: 'found', by: '완도 여객선 막배 시간', count: 1 })
  expect(keys).toEqual([two!.sessionKey, `${two!.sessionKey}-1`])
  expect(budgets[1]).toBe(budgets[0]! - 300)
  expect((await w.task()).tokensUsed).toBe(600)
  expect(continuationPrompt(await w.task(), 'report')).not.toContain('a helper took it over')
})

it('thrown error: a failed call is one recoverable end, retried once with the same brief', async () => {
  let runs = 0
  const prompts: string[] = []
  const w = await desk('throw', async (deps, prompt, options: Options = {}) => {
    prompts.push(prompt)
    options.onStart?.()
    if (++runs === 1) throw new Error('socket hang up')
    await hand(deps.tools, '첫 배는 아침 일곱 시예요.'); return found
  })
  await w.assign([{ brief: '완도 여객선 첫 배 시간' }])
  const [one] = await w.settled()
  expect(runs).toBe(2)
  expect(one).toMatchObject({ state: 'done', attempts: [{ by: lone, ended: 'error' }] })
  expect(prompts[1]).toContain('완도 여객선 첫 배 시간')
})

it.each([['auth', () => new AuthError('sign-in required')], ['quota', () => new QuotaError('plan allowance used up')]])('typed %s failure: never retried, named or unnamed', async (_kind, make) => {
  let runs = 0
  const w = await desk('typed', async (_deps, _prompt, options: Options = {}) => { runs++; options.onStart?.(); throw make() })
  await w.assign([{ who: '다온', brief: '완도 여객선 첫 배 시간' }, { brief: '완도 여객선 막배 시간' }])
  const [one, two] = await w.settled()
  expect(runs).toBe(2)
  expect(one).toMatchObject({ role: '다온', ended: 'error' })
  expect(two).toMatchObject({ role: 'helper', unfinished: true, ended: 'error' })
  for (const part of [one, two]) expect(part).not.toHaveProperty('attempts')
})

it('stop: nothing runs afterwards, the finished part keeps its result and the stopped part is not failed', async () => {
  let runs = 0
  const w = await desk('stop', async (deps, prompt, options: Options = {}) => {
    runs++
    options.onStart?.()
    if (prompt.split('\n\nThe job board')[0]!.includes('서연')) { await hand(deps.tools, '막배는 저녁 여섯 시예요.'); return found }
    return hang(options.signal)
  })
  await w.assign([{ who: '다온', brief: '다온: 첫 배 시간' }, { who: '서연', brief: '서연: 막배 시간' }])
  await vi.waitFor(async () => expect((await w.members()).find(m => m.role === '서연')?.handBack).toBeTruthy())
  await w.team.stop('bot-b1')
  await vi.advanceTimersByTimeAsync(PART_WATCH_MS.start * 4)
  const members = await w.members()
  expect(runs).toBe(2)
  expect(members.map(m => partFact(m))).toMatchObject([{ as: 'ended', reason: 'stopped' }, { as: 'found', count: 1 }])
  expect(members[0]).not.toHaveProperty('attempts')
  const marker = (await readBotTranscript(w.paths, 'b1', Infinity)).filter(turn => turn.sent).map(turn => turn.sent!.state)
  expect(marker.sort()).toEqual(['done', 'stopped'])
})

it('due: a part still talking at the job due is ended as timed out and never retried', async () => {
  let runs = 0
  const w = await desk('due', async (_deps, _prompt, options: Options = {}) => {
    runs++
    options.onStart?.()
    for (;;) { await Promise.race([wait(5_000), hang(options.signal)]); options.onUsage?.(1) }
  })
  await w.assign([{ who: '다온', brief: '완도 여객선 첫 배 시간' }])
  await vi.waitFor(async () => expect((await w.members())[0]).toMatchObject({ ended: 'timed-out' }))
  await vi.advanceTimersByTimeAsync(PART_WATCH_MS.start * 2)
  expect(runs).toBe(1)
  expect((await w.members())[0]).not.toHaveProperty('attempts')
})

it('then-chain: the next teammate starts only from a recorded hand-back and its room shows the brief it received', async () => {
  const prompts: string[] = []
  const w = await desk('then', async (deps, prompt, options: Options = {}) => {
    prompts.push(prompt)
    options.onStart?.()
    await hand(deps.tools, prompts.length === 1 ? '첫 배는 아침 일곱 시예요.' : '일곱 시 배에 맞춘 일정이에요.'); return found
  })
  await w.assign([{ who: '다온', brief: '완도 여객선 첫 배 시간' }], { who: '서연', brief: '그 시간에 맞춰 하루 일정 짜기' })
  await vi.waitFor(async () => expect((await w.members()).length).toBe(2))
  const [, next] = await w.settled()
  expect(prompts[1]).toContain('첫 배는 아침 일곱 시예요.')
  expect(next).toMatchObject({ role: '서연', state: 'done' })
  expect((await readBotTranscript(w.paths, next!.botId!, Infinity)).find(turn => turn.role === 'user' && turn.part === next!.id)?.text).toBe('그 시간에 맞춰 하루 일정 짜기')
})

it('then-chain: an unnamed helper cannot be the part that hands over; a teammate\'s plain answer without a hand-back comes home as its result and is handed on', async () => {
  const prompts: string[] = []
  const w = await desk('then-empty', async (_deps, prompt, options: Options = {}) => { prompts.push(prompt); options.onStart?.(); return { answer: '아마 일곱 시쯤일 거예요.', steps: [], fellBack: false } })
  expect(JSON.parse(await w.assign([{ brief: lone }], after))).toEqual({ started: [], refused: [{ reason: 'then-needs-after' }] })
  expect(await w.members()).toEqual([])
  await w.assign([{ who: '서연', brief: lone }], after)
  const [first, next, ...rest] = await w.settled()
  expect(first).toMatchObject({ role: '서연', result: '아마 일곱 시쯤일 거예요.' })
  expect(first).not.toHaveProperty('handBack')
  expect(next).toMatchObject({ role: '다온', givenBy: { part: first!.id } })
  expect(rest).toEqual([])
  expect(prompts[1]).toContain('아마 일곱 시쯤일 거예요.')
})

type Did = 'nothing' | 'read' | 'acted' | 'asked'
const asks = '첫 배 타는 부두가 어디야?'
const kinds: [string, boolean, Did, 'throw' | 'empty', number, boolean][] = [
  ['lookup part that read then threw', false, 'read', 'throw', 2, true],
  ['lookup part that came back empty', false, 'nothing', 'empty', 2, true],
  ['acting part that did nothing and threw', true, 'nothing', 'throw', 2, true],
  ['acting part that only read and threw', true, 'read', 'throw', 2, true],
  ['acting part that did nothing and came back empty', true, 'nothing', 'empty', 2, true],
  ['acting part that acted and then threw', true, 'acted', 'throw', 1, false],
  ['acting part that acted and came back empty', true, 'acted', 'empty', 1, false],
  ['lookup part that asked a teammate and then threw', false, 'asked', 'throw', 1, false],
  ['lookup part that asked a teammate and came back empty', false, 'asked', 'empty', 1, false],
  ['acting part that asked a teammate and then threw', true, 'asked', 'throw', 1, false],
]
it.each(kinds)('retry scope, %s', async (_name, make, did, end, runsWanted, retried) => {
  let runs = 0
  moves.length = 0
  const answers: string[] = [], named = did === 'asked'
  const w = await desk('kind', async (deps, _prompt, options: Options = {}) => {
    options.onStart?.(); options.onToken?.('첫')
    if (options.persona?.who.includes('서연')) { await hand(deps.tools, '3번 부두예요.'); return found }
    if (++runs > 1) { await hand(deps.tools, '첫 배는 아침 일곱 시예요.'); return found }
    if (did === 'read') await deps.tools.find(t => t.name === 'search_web')!.run({ query: 'ferry' }, { task: '' })
    if (did === 'acted') await deps.tools.find(t => t.name === 'file_move')!.run({ to: '정리함' }, { task: '' })
    if (did === 'asked') answers.push(await deps.tools.find(t => t.name === 'ask_teammate')!.run({ who: '서연', question: asks }, { task: '' }))
    if (end === 'throw') throw new Error('socket hang up')
    return { answer: '', steps: [], fellBack: false }
  })
  await changeLinks(w.paths, links => { links.rules.push({ from: '팀원', to: '팀원' }) })
  const daon = (await loadBots(w.paths)).find(bot => bot.name === '다온')!.id
  const own = await createTask(w.paths, lone, daon)
  await updateTask(w.paths, own.id, t => { t.state = 'running'; t.turns = 1 })
  await w.assign([{ ...(named ? { who: '다온' } : {}), brief: lone, ...(make ? { make: true } : {}) }])
  await vi.waitFor(() => expect(w.reported).toContain('bot-b1'))
  const [one, ...rest] = await w.members()
  expect(rest).toEqual([])
  expect(one!.role).toBe(named ? '다온' : 'helper')
  expect(one!.lookup ?? false).toBe(!make)
  expect(runs).toBe(runsWanted)
  expect(answers.map(answer => (JSON.parse(answer) as { delivered: boolean }).delivered)).toEqual(named ? [true] : [])
  await vi.waitFor(async () => expect(((await listTasks(w.paths)).find(t => t.id === own.id)!.team?.members ?? []).map(child => [child.role, child.askedBy, child.state])).toEqual(named ? [['서연', daon, 'done']] : []))
  expect(moves).toEqual(did === 'acted' ? ['정리함'] : [])
  if (retried) expect(one).toMatchObject({ state: 'done', attempts: [{ by: lone, ended: end === 'throw' ? 'error' : 'no-result' }] })
  else {
    expect(one).not.toHaveProperty('attempts')
    expect(partFact(one!)).toMatchObject({ as: 'ended', reason: end === 'throw' ? 'error' : 'no-result', by: named ? '다온' : lone })
  }
})

it('retry scope: an acting part whose retry acts and fails is not run a third time', async () => {
  let runs = 0
  moves.length = 0
  const w = await desk('kind-twice', async (deps, _prompt, options: Options = {}) => {
    options.onStart?.(); options.onToken?.('첫')
    if (++runs === 2) await deps.tools.find(t => t.name === 'file_move')!.run({ to: '정리함' }, { task: '' })
    throw new Error('socket hang up')
  })
  await w.assign([{ brief: '받은 파일 정리함으로 옮기기', make: true }])
  const [one] = await w.settled()
  expect(runs).toBe(2)
  expect(moves).toEqual(['정리함'])
  expect(one).toMatchObject({ unfinished: true, ended: 'error', attempts: [{ by: '받은 파일 정리함으로 옮기기', ended: 'error' }] })
  expect(one).not.toHaveProperty('helper')
})
