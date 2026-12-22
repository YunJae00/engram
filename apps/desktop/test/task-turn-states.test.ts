import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { appendBotTurn, AuthError, createTask, EMPTY_REPLY, listTasks, QuotaError, readBotTranscript, transitionJob, updateTask } from 'core'
const heard = vi.hoisted(() => ({ events: [] as { type: string; text?: string }[] }))
vi.mock('../src/main/engine-health.js', () => ({ broadcast: (event: { type: string }) => { heard.events.push(event) }, tapBroadcast: () => undefined }))
import { done, setup } from './task-runner-fixture.js'
import { stopper } from '../src/main/turn-stop.js'
import { botChannel } from '../src/shared/place.js'
import type { Made, MakeJob } from '../src/main/team-runner.js'
import { signInMessage, usageLimitMessage } from '../src/main/usage-limit.js'
import type { TurnOutcome } from '../src/main/task-runner.js'

const { peerDesk, said } = await import('./peer-desk.js')

const BOT = 'bot-1', ROOM = `bot-${BOT}`
type Room = Awaited<ReturnType<typeof setup>>
type Step = (room: { say(text: string): Promise<void>; wait(): Promise<void> }, turn: number) => Promise<TurnOutcome | undefined>

async function room(ask: string, step: Step) {
  let wake: (() => void) | undefined
  let running: Promise<void> | undefined
  const say = async (text: string) => { heard.events.push({ type: 'chat:token', text }) }
  const wait = () => new Promise<void>(resolve => { wake = resolve })
  const t: Room = await setup(async (_request, turn) => {
    const now = step({ say, wait }, turn)
    running = now.then(() => undefined, () => undefined).finally(() => { running = undefined })
    return now
  })
  const stop = stopper(t.paths, {
    ends: () => running ? [running] : [],
    channels: () => running ? [ROOM] : [],
    goal: () => ask,
    abort: () => wake?.(),
    halt: channel => t.runner.stopChannel(channel),
  })
  await appendBotTurn(t.paths, BOT, { role: 'user', text: ask, at: new Date().toISOString() })
  heard.events.length = 0
  const started = t.chat(ask)
  const said = async (words?: string, where: string | undefined = ROOM) => {
    if (words) await appendBotTurn(t.paths, BOT, { role: 'user', text: words, at: new Date().toISOString(), aside: true })
    return stop(where)
  }
  const stored = async () => (await readBotTranscript(t.paths, BOT)).map(turn => turn.text)
  const state = async () => (await listTasks(t.paths)).at(-1)
  return { t, started, said, stored, state, running: () => !!running }
}

const answer = '이번 달 관리비 정산표를 만들었어요. [관리비](engram-artifact:fees.xlsx)'
const unchecked = { ...done(answer, 1), unfinished: true, unfinishedReason: 'Totals sheet half filled' }
const ask = '이번 달 관리비 정산표 만들고 합계 한 번 더 봐줘'

const stops: { id: string; step: Step; ready: (r: Awaited<ReturnType<typeof room>>) => Promise<unknown>; stored: string[] }[] = [
  { id: 'S1', step: async ({ wait }) => { await wait(); return undefined }, ready: async r => vi.waitFor(() => expect(r.running()).toBe(true)), stored: [ask, '멈춰', '멈췄어요.'] },
  { id: 'S2', step: async ({ wait }) => { heard.events.push({ type: 'chat:token', text: '정산표 칸을 채우는 중' }); await wait(); return undefined }, ready: async r => vi.waitFor(() => expect(r.running()).toBe(true)), stored: [ask, '멈춰', '멈췄어요.'] },
  { id: 'S3', step: async ({ say, wait }) => { await say(answer); await wait(); return { ...done(answer, 1), delivered: true } }, ready: async r => vi.waitFor(() => expect(r.running()).toBe(true)), stored: [ask, '멈춰', '멈췄어요.'] },
  { id: 'S4', step: async ({ say }) => { await say('어느 동 기준으로 할까요?'); return { ...done('어느 동 기준으로 할까요?'), asked: true } }, ready: async r => vi.waitFor(async () => expect((await r.state())?.state).toBe('waiting')), stored: [ask, '어느 동 기준으로 할까요?', '멈춰', '멈췄어요.'] },
  { id: 'S5', step: async ({ say, wait }, turn) => { if (turn === 1) { await say(answer); return unchecked } await wait(); return undefined }, ready: async r => vi.waitFor(() => { expect(r.t.sent).toHaveLength(2); expect(r.running()).toBe(true) }), stored: [ask, answer, '멈춰', '멈췄어요.'] },
]

for (const row of stops) {
  it(`${row.id}: a stop in this phase ends the task as stopped and stores exactly one stop line that survives a reload`, async () => {
    const r = await room(ask, row.step)
    await row.ready(r)
    await r.said('멈춰')
    await r.started.catch(() => undefined)
    await r.t.settle('stopped')
    expect(await r.stored()).toEqual(row.stored)
    expect(heard.events.filter(e => e.type === 'chat:done').map(e => e.text)).toEqual(['멈췄어요.'])
    expect(r.t.events.filter(e => e.type === 'chat:error')).toEqual([])
  })
}

it('S6: a stop said in words and the stop button at the same moment store one stop line', async () => {
  const r = await room(ask, async ({ say, wait }) => { await say(answer); await wait(); return { ...done(answer, 1), delivered: true } })
  await vi.waitFor(() => expect(r.running()).toBe(true))
  await appendBotTurn(r.t.paths, BOT, { role: 'user', text: '그만', at: new Date().toISOString(), aside: true })
  await Promise.all([r.said(), r.said()])
  await r.started.catch(() => undefined)
  await r.t.settle('stopped')
  expect((await r.stored()).filter(text => text === '멈췄어요.')).toHaveLength(1)
  expect(await r.said()).toBeUndefined()
  expect((await r.stored()).filter(text => text === '멈췄어요.')).toHaveLength(1)
})

it('S7: a stop when nothing is live in the room adds nothing', async () => {
  const r = await room(ask, async ({ say }) => { await say(answer); return { ...done(answer, 1), delivered: true } })
  await r.started
  await r.t.settle('done')
  const before = await r.stored()
  heard.events.length = 0
  await r.said()
  expect(await r.stored()).toEqual(before)
  expect(heard.events).toEqual([])
})

it('S8: the stop button in an English thread stores the English stop line', async () => {
  const english = 'Draft the monthly fee sheet and check the totals'
  const r = await room(english, async ({ wait }) => { await wait(); return undefined })
  await vi.waitFor(() => expect(r.running()).toBe(true))
  await r.said()
  await r.t.settle('stopped')
  expect(await r.stored()).toEqual([english, 'Stopped.'])
})

const failures: { id: string; after: boolean; fail: () => Promise<TurnOutcome | undefined>; line?: string; failed?: string }[] = [
  { id: 'F1', after: true, fail: async () => { throw new QuotaError('usage limit reached', 60_000) } },
  { id: 'F2', after: true, fail: async () => { throw new AuthError() } },
  { id: 'F3', after: true, fail: async () => { throw new Error('Computer access is unavailable for this connection.') } },
  { id: 'F4', after: true, fail: async () => undefined },
  { id: 'F5', after: false, fail: async () => { throw new QuotaError('usage limit reached', 60_000) }, line: usageLimitMessage(true) },
  { id: 'F6', after: false, fail: async () => { throw new AuthError() }, line: signInMessage(true) },
  { id: 'F7', after: false, fail: async () => { throw new Error('socket hang up') }, failed: 'socket hang up' },
  { id: 'F8', after: false, fail: async () => undefined, failed: EMPTY_REPLY },
]

for (const row of failures) {
  it(`${row.id}: a hidden turn ${row.after ? 'after' : 'before'} the answer that fails writes ${row.after ? 'nothing and keeps the answer' : 'exactly one line, stored'}`, async () => {
    const r = await room(ask, async ({ say }, turn) => {
      if (turn > 1) return row.fail()
      if (!row.after) return { ...done('', 1), unfinished: true, unfinishedReason: 'Rows not filled yet' }
      await say(answer)
      return unchecked
    })
    await r.started.catch(() => undefined)
    const task = await r.t.settle(row.after ? 'done' : 'failed')
    const errors = r.t.events.filter(e => e.type === 'chat:error')
    if (row.after) {
      expect(task.result).toBe(answer)
      expect(errors).toEqual([])
      expect(await r.stored()).toEqual([ask, answer])
    } else if (row.failed) {
      expect(errors).toHaveLength(1)
      expect(r.t.events.filter(e => e.type === 'chat:done')).toEqual([])
      expect(await r.stored()).toEqual([ask, row.failed])
      expect((await readBotTranscript(r.t.paths, BOT)).at(-1)).toMatchObject({ error: true })
    } else {
      expect(errors).toEqual([])
      expect(r.t.events.filter(e => e.type === 'chat:done').map(e => e.type === 'chat:done' ? e.text : '')).toContain(row.line)
      expect(await r.stored()).toEqual([ask, row.line])
    }
  })
}

const onDisk = (cache: string) => ({
  state: (JSON.parse(readFileSync(join(cache, 'tasks.json'), 'utf8')) as { tasks: { state: string }[] }).tasks.at(-1)!.state,
  texts: readFileSync(join(cache, 'bot-chats', `${BOT}.jsonl`), 'utf8').split('\n').filter(Boolean).map(line => (JSON.parse(line) as { text: string }).text),
})

for (const row of failures) {
  it(`${row.id} after a restart: the job read back from disk still knows whether its answer was delivered`, async () => {
    const sale = '중고 자전거 판매글 올릴 문구 다듬고 가격도 한 번 비교해줘'
    const draft = '판매글 문구를 다듬었어요. 가격은 비슷한 매물 기준으로 28만 원이 적당해요.'
    const before = await setup(async (_request, turn) => {
      if (turn > 1) return new Promise<undefined>(() => undefined)
      if (!row.after) return { ...done('', 1), unfinished: true, unfinishedReason: 'Price check not started' }
      return { ...done(draft, 1), unfinished: true, unfinishedReason: 'Price check half done' }
    })
    await appendBotTurn(before.paths, BOT, { role: 'user', text: sale, at: new Date().toISOString() })
    void before.chat(sale)
    await vi.waitFor(() => expect(before.sent).toHaveLength(2))
    const disk: { state: string; texts: string[] }[] = []
    const reopened = await setup(async () => row.fail(), undefined, before.paths, event => { if (event.type === 'tasks:changed') disk.push(onDisk(before.paths.cache)) })
    await reopened.runner.resume()
    const task = await reopened.settle(row.after ? 'done' : 'failed')
    const stored = (await readBotTranscript(reopened.paths, BOT)).map(turn => turn.text)
    if (row.after) {
      expect(task.result).toBe(draft)
      expect(reopened.events.filter(e => e.type === 'chat:error')).toEqual([])
      expect(stored).toEqual([sale, draft])
    } else {
      const line = row.failed ?? row.line
      expect(stored).toEqual([sale, line])
      const failed = disk.filter(seen => seen.state === 'failed')
      expect(failed.length).toBeGreaterThan(0)
      expect(failed.map(seen => seen.texts)).toEqual(failed.map(() => [sale, line]))
    }
  })
}

it('F9: an untrusted failure string does not become a sign-in line', async () => {
  const said = signInMessage(true)
  const r = await room(ask, async () => { return { answer: '', asked: false, unfinished: true, steps: 0, errored: said } })
  await r.started.catch(() => undefined)
  await r.t.settle('failed')
  expect(r.t.events.filter(e => e.type === 'chat:error')).toEqual([])
  expect(await r.stored()).toEqual([ask])
})

const minutes = '마을 도서관 운영회의 회의록 문서로 정리해 줘', notice = '도서관 휴관일 안내문', started = '회의록 문서 만들게요.'
type Desk = Awaited<ReturnType<typeof peerDesk>>
const ownPart = async (desk: Desk) => (await desk.jobs('누리'))[0]?.team?.members.find(m => m.own)
const working = (desk: Desk) => vi.waitFor(async () => { expect((await ownPart(desk))?.state).toBe('working'); expect((await desk.jobs('누리'))[0]!.state).toBe('waiting') })

const STOPPED = { state: 'released', ended: 'stopped' }
const ownStops: { id: string; builds?: string[]; make: (job: MakeJob, desk: Desk) => Promise<Made>; ready: (desk: Desk) => Promise<unknown>; before: string[]; parts: { state: string; ended?: string }[] }[] = [
  { id: 'S9', builds: [notice, minutes], make: () => new Promise(() => undefined), ready: working, before: [started], parts: [STOPPED, STOPPED] },
  { id: 'S10', make: () => new Promise(() => undefined), ready: working, before: [started], parts: [STOPPED] },
  { id: 'S11', make: async (job, desk) => { await working(desk); await desk.team.askFor(job.lane, async () => 'approve')!({ words: 'Open the library page', url: 'https://library.example/notes' }); return { answer: '' } }, ready: desk => vi.waitFor(async () => expect((await desk.jobs('누리')).flatMap(job => job.approvals.filter(card => !card.answer))).toHaveLength(1)), before: [started, expect.stringContaining('card:') as string], parts: [STOPPED] },
  { id: 'S12', make: async (_job, desk) => { await working(desk); return { answer: '회의록 문서를 만들었어요.' } }, ready: desk => vi.waitFor(() => expect(desk.turns.filter(turn => turn.report)).toHaveLength(1)), before: [started], parts: [{ state: 'released' }] },
]

for (const row of ownStops) {
  it(`${row.id}: a stop in this phase of the bot's own part ends the job as stopped with one stop line, and nothing of the part runs on`, async () => {
    const jobs: MakeJob[] = []
    const desk: Desk = await peerDesk(['누리'], async step => {
      if (step.extra?.report) return new Promise(() => undefined)
      for (const what of row.builds ?? [minutes]) await step.use('build', { what })
      return said(started)
    }, undefined, job => { jobs.push(job); return row.make(job, desk) })
    const channel = botChannel(desk.bots['누리']!.id)
    const stop = stopper(desk.paths, { ends: () => [], channels: () => [], goal: () => minutes, abort: () => undefined, halt: at => desk.tasks.stopChannel(at) })
    const asked = desk.chat('누리', minutes).catch(() => undefined)
    await row.ready(desk)
    await stop(channel)
    await asked
    await desk.idle()
    const [job] = await desk.jobs('누리')
    expect(job!.state).toBe('stopped')
    expect(job!.team!.members).toMatchObject(row.parts)
    expect(jobs.filter(one => !one.signal.aborted)).toEqual(row.id === 'S12' ? jobs : [])
    expect((await desk.room('누리')).filter(line => !line.startsWith('나>'))).toEqual([...row.before, '멈췄어요.'])
    expect(desk.events.filter(event => event.type === 'chat:error')).toEqual([])
  })
}

it('S9: a build that lands at any moment of a stop never leaves a part at work or waiting to start', async () => {
  for (let turns = 0; turns < 24; turns++) {
    const jobs: MakeJob[] = []
    let build = (): void => {}, begun = (): void => {}, built: Promise<unknown> = Promise.resolve()
    const asked = new Promise<void>(go => { build = go }), ready = new Promise<void>(go => { begun = go })
    const desk: Desk = await peerDesk(['누리'], async step => { begun(); await asked; built = step.use('build', { what: minutes }).catch(() => undefined); await built; return said(started) }, undefined, job => { jobs.push(job); return new Promise(() => undefined) })
    const chat = desk.chat('누리', minutes).catch(() => undefined)
    await ready
    build()
    for (let turn = 0; turn < turns; turn++) await new Promise(go => setImmediate(go))
    await Promise.all([desk.stop('누리'), chat])
    await built
    await desk.idle()
    expect((await desk.jobs('누리')).map(job => job.state)).toEqual(['stopped'])
    expect((await ownPart(desk)) ?? STOPPED).toMatchObject(STOPPED)
    expect(jobs.filter(job => !job.signal.aborted)).toEqual([])
  }
})

it('every row of the state table is walked by this file', () => {
  const table = readFileSync(new URL('../../../docs/spec/TASK-TURN-STATES.md', import.meta.url), 'utf8')
  const ids = [...table.matchAll(/^\| ([SF]\d+) \|/gm)].map(match => match[1])
  const walked = [...stops.map(row => row.id), 'S6', 'S7', 'S8', ...ownStops.map(row => row.id), ...failures.map(row => row.id), 'F9']
  expect(ids.sort()).toEqual(walked.sort())
})

describe('a stop that names no room', () => {
  it('S7: stops the turn at work and stores that room\'s one stop line', async () => {
    const r = await room(ask, async ({ wait }) => { await wait(); return undefined })
    await vi.waitFor(() => expect(r.running()).toBe(true))
    await r.said(undefined, undefined)
    await r.started.catch(() => undefined)
    await r.t.settle('stopped')
    expect(await r.stored()).toEqual([ask, '멈췄어요.'])
    expect(r.t.events.filter(e => e.type === 'chat:error')).toEqual([])
  })

  it('S8: a job waiting on its teammates with no turn at work is stopped with one stop line, and a room with nothing live gets none', async () => {
    const r = await room(ask, async () => done('가을한테 넘겼어요.'))
    await r.started
    const waiting = await r.t.settle('done')
    await updateTask(r.t.paths, waiting.id, task => { task.state = 'waiting'; task.awaitingEmployees = true })
    const idle = await createTask(r.t.paths, '어제 끝난 일', 'bot-idle')
    await updateTask(r.t.paths, idle.id, task => { Object.assign(task, transitionJob(task, { type: 'close-needed', key: `${idle.id}:lead`, covers: [] })); Object.assign(task, transitionJob(task, { type: 'drafting' })); Object.assign(task, transitionJob(task, { type: 'draft-ready', draft: '끝났어요.' })); Object.assign(task, transitionJob(task, { type: 'delivered' })); Object.assign(task, transitionJob(task, { type: 'terminal', state: 'done' })) })
    await Promise.all([r.said(undefined, undefined), r.said(undefined, undefined)])
    expect((await listTasks(r.t.paths)).map(task => task.state)).toEqual(['stopped', 'done'])
    expect((await r.stored()).filter(text => text === '멈췄어요.')).toHaveLength(1)
    expect(await readBotTranscript(r.t.paths, 'bot-idle')).toEqual([])
    expect(r.t.events.filter(e => e.type === 'chat:error')).toEqual([])
  })
})
