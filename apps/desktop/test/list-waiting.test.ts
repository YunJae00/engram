import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { appendBotTurn, createBot, createTask, initVault, listTasks, readBotTranscript, updateTask, type TeamMember } from 'core'
import { ko } from '../src/renderer/src/i18n-ko.js'
import { readList, roomSeen } from '../src/main/rooms.js'
import { rowLine } from '../src/renderer/src/list/rowLine.js'
import { asksPerson, gateTask, roomAsk, waitingParts } from '../src/shared/task-waits.js'
import type { DelegatedTaskDto } from '../src/shared/types.js'
import type { BotMessage } from '../src/renderer/src/lib/botThreads.js'

vi.mock('../src/renderer/src/api.js', () => ({ api: { tasksList: async () => [], onEvent: () => () => undefined } }))
const { roomPin, seeReply } = await import('../src/renderer/src/components/Choices.js')
const { DecisionCards } = await import('../src/renderer/src/components/ThreadAsks.js')

const scratch: string[] = []
afterEach(async () => { await Promise.all(scratch.splice(0).map(dir => rm(dir, { recursive: true, force: true }))) })

const member = (state: TeamMember['state']): TeamMember => ({ id: 'm1', parentId: null, depth: 1, role: '조사', brief: '일정', botId: '', state, sessionKey: 's-m1', hiredAt: '2026-12-09T04:00:00.000Z' })

it('the list line says the bot is waiting for each source, then returns to the preview once that source is resolved', async () => {
  expect(ko['list.needsYou']).toBe('답을 기다려요')
  const dir = await mkdtemp(join(tmpdir(), 'list-waiting-')); scratch.push(dir)
  const paths = await initVault(dir, { git: false })
  const bot = await createBot(paths, { name: '모아' })
  const seen = roomSeen(new Date('2026-12-09T00:00:00.000Z'))
  const shown = async () => {
    const row = (await readList(paths, [], [], [], seen)).people[0]!.rows.find(one => one.room === bot.id)!
    return { needsPerson: row.needsPerson, line: rowLine(row) }
  }
  await appendBotTurn(paths, bot.id, { role: 'user', text: '보내줘', at: '2026-12-09T04:00:00.000Z' })
  await appendBotTurn(paths, bot.id, { role: 'assistant', text: '언제 받으실래요?', at: '2026-12-09T04:00:01.000Z', options: ['오전', '오후'] })
  expect(await shown()).toEqual({ needsPerson: true, line: 'Waiting for your answer' })
  await appendBotTurn(paths, bot.id, { role: 'user', text: '오후', at: '2026-12-09T04:00:02.000Z' })
  expect(await shown()).toEqual({ needsPerson: undefined, line: 'You: 오후' })
  await appendBotTurn(paths, bot.id, { role: 'assistant', text: '포장은 어떻게 할까요?', at: '2026-12-09T04:00:03.000Z', question: true })
  expect(await shown()).toEqual({ needsPerson: true, line: 'Waiting for your answer' })
  await appendBotTurn(paths, bot.id, { role: 'user', text: '선물 포장', at: '2026-12-09T04:00:04.000Z' })
  expect(await shown()).toEqual({ needsPerson: undefined, line: 'You: 선물 포장' })

  const task = await createTask(paths, '보내기', bot.id)
  await updateTask(paths, task.id, value => {
    value.state = 'waiting'
    value.approvals.push({ id: 'a1', words: 'Send it', url: 'https://example.test/send', host: 'example.test', at: '2026-12-09T04:01:00.000Z' })
  })
  expect(await shown()).toEqual({ needsPerson: true, line: 'Waiting for your answer' })
  await updateTask(paths, task.id, value => { value.approvals[0]!.answer = 'approve' })
  expect(await shown()).toEqual({ needsPerson: undefined, line: 'You: 선물 포장' })

  const helper = await createBot(paths, { name: '도담' })
  const flagged = async () => (await readList(paths, [], [], [], seen)).people[0]!.rows.filter(one => one.needsPerson).map(one => one.room)
  await updateTask(paths, task.id, value => {
    value.team = { members: [{ ...member('waiting'), botId: helper.id }], hires: 1, maxHires: 6, maxDepth: 2, big: false }
  })
  expect(await shown()).toEqual({ needsPerson: true, line: 'Waiting for your answer' })
  expect(await flagged()).toEqual([bot.id])
  await updateTask(paths, task.id, value => { value.team!.members[0]!.state = 'done' })
  expect(await shown()).toEqual({ needsPerson: undefined, line: 'You: 선물 포장' })
  expect(await flagged()).toEqual([])
})

const ask = (id: string, at: string) => ({ id, words: 'Book pickup', url: 'https://example.test/pickup', host: 'example.test', at })
const waitLog = (at: string) => [{ at, line: 'Waiting for your answer' }]

it('a room row waits on the person exactly while its job shows a card that asks: an open approval, or a question it holds', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'list-waiting-')); scratch.push(dir)
  const paths = await initVault(dir, { git: false })
  const bot = await createBot(paths, { name: '바람' })
  const seen = roomSeen(new Date('2026-12-10T00:00:00.000Z'))
  await appendBotTurn(paths, bot.id, { role: 'user', text: '세탁소에 셔츠 맡겨줘', at: '2026-12-10T03:00:00.000Z' })
  const task = await createTask(paths, '세탁 맡기기', bot.id)
  const flagged: string[] = []
  for (const state of ['queued', 'running', 'waiting', 'done', 'failed', 'stopped'] as const) {
    for (const question of [undefined, '몇 시에 맡길까요?']) {
      await updateTask(paths, task.id, value => {
        value.state = state
        if (question) value.question = question; else delete value.question
        value.approvals = [ask('a1', '2026-12-10T03:00:01.000Z')]
      })
      if ((await readList(paths, [], [], [], seen)).people[0]!.rows.find(one => one.room === bot.id)!.needsPerson) flagged.push(`${state}${question ? '+question' : ''}`)
    }
  }
  expect(flagged).toEqual(['running', 'running+question', 'waiting', 'waiting+question', 'failed'])
})

it('a row reads approvals, questions and waiting parts from the room\'s newest job, the one whose card the room shows, plus any open gate card there', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'list-waiting-')); scratch.push(dir)
  const paths = await initVault(dir, { git: false })
  const bot = await createBot(paths, { name: '여울' })
  const other = await createBot(paths, { name: '나래' })
  const seen = roomSeen(new Date('2026-12-11T00:00:00.000Z'))
  await appendBotTurn(paths, bot.id, { role: 'user', text: '꽃집에 화분 주문 넣어줘', at: '2026-12-11T02:00:00.000Z' })
  const team = (state: TeamMember['state'], extra: Partial<TeamMember> = {}) => ({ members: [{ ...member(state), botId: other.id, ...extra }], hires: 1, maxHires: 6, maxDepth: 2, big: false })
  const older = await createTask(paths, '화분 주문', bot.id)
  await updateTask(paths, older.id, value => { value.state = 'waiting'; value.approvals.push(ask('p1', '2026-12-11T02:00:01.000Z')) })
  const open: string[] = []
  const flagged = async () => (await readList(paths, [], [], [], seen, room => open.includes(room))).people[0]!.rows.filter(one => one.needsPerson).map(one => one.room)
  expect(await flagged()).toEqual([bot.id])
  const newer = await createTask(paths, '배송 시간 확인', bot.id)
  expect(gateTask(await listTasks(paths), bot.id)!.id).toBe(newer.id)
  await updateTask(paths, older.id, value => { value.team = team('waiting') })
  expect(await flagged()).toEqual([])
  await updateTask(paths, newer.id, value => { value.state = 'waiting'; value.team = team('waiting') })
  expect(await flagged()).toEqual([bot.id])
  await updateTask(paths, newer.id, value => { value.team = team('waiting', { parentId: 'm0' }) })
  expect(await flagged()).toEqual([])
  await updateTask(paths, newer.id, value => { value.team = team('waiting', { parentId: 'm0', askedBy: 'lead' }) })
  expect(await flagged()).toEqual([bot.id])
  await updateTask(paths, newer.id, value => { value.state = 'running' })
  expect(await flagged()).toEqual([bot.id])
  await updateTask(paths, newer.id, value => { value.state = 'waiting'; delete value.team; value.question = '몇 시에 받으세요?' })
  expect(await flagged()).toEqual([bot.id])
  await updateTask(paths, newer.id, value => { value.state = 'done'; delete value.question })
  expect(await flagged()).toEqual([])
  open.push(other.id)
  expect(await flagged()).toEqual([other.id])
  open.splice(0)
  expect(await flagged()).toEqual([])
})

it('a question is answered by a reply after that ask only: a new job asking the same words later waits on the person again', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'list-waiting-')); scratch.push(dir)
  const paths = await initVault(dir, { git: false })
  const bot = await createBot(paths, { name: '이슬' })
  const seen = roomSeen(new Date('2026-12-12T00:00:00.000Z'))
  const waits = async () => !!(await readList(paths, [], [], [], seen)).people[0]!.rows.find(one => one.room === bot.id)!.needsPerson
  await appendBotTurn(paths, bot.id, { role: 'user', text: '다음 달 독서 모임 장소 알아봐줘', at: '2026-12-12T01:00:00.000Z' })
  const first = await createTask(paths, '모임 장소', bot.id)
  await updateTask(paths, first.id, value => { value.state = 'waiting'; value.question = '몇 명이 오시나요?'; value.log = waitLog('2026-12-12T01:00:05.000Z') })
  expect(await waits()).toBe(true)
  await appendBotTurn(paths, bot.id, { role: 'user', text: '참 커피도 사 와', at: '2026-12-12T01:00:07.000Z', aside: true })
  expect(await waits()).toBe(true)
  await appendBotTurn(paths, bot.id, { role: 'user', text: '여섯 명', at: '2026-12-12T01:00:09.000Z' })
  expect(await waits()).toBe(false)
  await updateTask(paths, first.id, value => { value.state = 'done'; delete value.question })
  const second = await createTask(paths, '모임 장소 다시', bot.id)
  await updateTask(paths, second.id, value => { value.state = 'waiting'; value.question = '몇 명이 오시나요?'; value.log = waitLog('2026-12-12T01:05:00.000Z') })
  expect(await waits()).toBe(true)
})

it('the list row and the room it opens agree for every thread and job state: a flagged room shows exactly one card that asks, an unflagged room none', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'list-waiting-')); scratch.push(dir)
  const paths = await initVault(dir, { git: false })
  const helper = await createBot(paths, { name: '별' })
  const seen = roomSeen(new Date('2026-12-12T00:00:00.000Z'))
  const asking = new Set(['답이 필요해요', 'Your answer is needed'])
  const threads: Record<string, Parameters<typeof appendBotTurn>[2][]> = {
    quiet: [{ role: 'user', text: '캠핑 장비 빌릴 곳 찾아줘', at: '2026-12-12T05:00:00.000Z' }, { role: 'assistant', text: '두 곳 찾았어요.', at: '2026-12-12T05:00:02.000Z' }],
    choice: [{ role: 'user', text: '캠핑 장비 빌릴 곳 찾아줘', at: '2026-12-12T05:00:00.000Z' }, { role: 'assistant', text: 'ASK: {"question":"어느 쪽으로 빌릴까요?","options":["성수","망원"]}', at: '2026-12-12T05:00:02.000Z' }],
    typed: [{ role: 'user', text: '캠핑 장비 빌릴 곳 찾아줘', at: '2026-12-12T05:00:00.000Z' }, { role: 'assistant', text: 'ASK: {"question":"몇 명이 쓰세요?","options":[]}', at: '2026-12-12T05:00:02.000Z' }],
    plain: [{ role: 'user', text: '캠핑 장비 빌릴 곳 찾아줘', at: '2026-12-12T05:00:00.000Z' }, { role: 'assistant', text: '몇 명이 쓰세요?', at: '2026-12-12T05:00:02.000Z' }],
    sent: [{ role: 'user', text: '캠핑 장비 빌릴 곳 찾아줘', at: '2026-12-12T05:00:00.000Z' }],
    replied: [{ role: 'assistant', text: 'ASK: {"question":"몇 명이 쓰세요?","options":[]}', at: '2026-12-12T05:00:02.000Z' }, { role: 'user', text: '네 명', at: '2026-12-12T05:00:09.000Z' }],
  }
  const disagree: string[] = []
  const seenFlags = new Set<string>()
  for (const [name, turns] of Object.entries(threads)) {
    const bot = await createBot(paths, { name: `방${name}` })
    for (const turn of turns) await appendBotTurn(paths, bot.id, turn)
    const job = await createTask(paths, '장비 대여', bot.id)
    for (const state of ['running', 'waiting', 'done', 'failed'] as const) for (const question of [undefined, '몇 명이 쓰세요?']) for (const approval of [false, true]) for (const part of [undefined, 'waiting', 'done'] as const) for (const gate of [false, true]) {
      const stored = await updateTask(paths, job.id, value => {
        value.state = state
        value.log = waitLog('2026-12-12T05:00:03.000Z')
        if (question) value.question = question; else delete value.question
        value.approvals = approval ? [ask('g1', '2026-12-12T05:00:03.000Z')] : []
        if (part) value.team = { members: [{ ...member(part), botId: helper.id, ...part === 'waiting' ? { result: '어느 날짜로 빌릴까요?' } : {} }], hires: 1, maxHires: 6, maxDepth: 2, big: false }; else delete value.team
      })
      const flagged = !!(await readList(paths, [], [], [], seen, room => gate && room === bot.id)).people[0]!.rows.find(one => one.room === bot.id)!.needsPerson
      const messages = (await readBotTranscript(paths, bot.id)) as BotMessage[]
      const task = stored as unknown as DelegatedTaskDto
      const pin = roomPin(messages, messages.at(-1)?.role === 'user', task, seeReply({}, task, messages).replied, gate, { draft: '', onPick: () => undefined, focusComposer: () => undefined })
      const html = renderToStaticMarkup(createElement(DecisionCards, { botId: bot.id, held: { loaded: true, task }, ask: pin.slot, questionShown: pin.questionShown, failureShown: pin.failureShown }))
      const cards = [...html.matchAll(/<section class="decision-card[^>]*>/g)].map(one => one[0]).filter(tag => /data-testid="(decision-choice|task-approval-[^"]*)"/.test(tag) || asking.has(/aria-label="([^"]*)"/.exec(tag)?.[1] ?? '')).length
      const where = `${name}/${state}/${question ? 'q' : '-'}/${approval ? 'a' : '-'}/${part ?? '-'}/${gate ? 'g' : '-'}`
      if (flagged) seenFlags.add(name)
      if (gate ? !flagged || cards > 1 : cards !== (flagged ? 1 : 0)) disagree.push(`${where}: row ${flagged}, cards ${cards}`)
      if (state === 'running' && !question && !approval && part === 'waiting' && !flagged) disagree.push(`${where}: a running job's waiting part is not on the row`)
    }
  }
  expect(disagree).toEqual([])
  expect([...seenFlags].sort()).toEqual(['choice', 'plain', 'quiet', 'replied', 'sent', 'typed'])
  expect(readFileSync(new URL('../src/renderer/src/components/TaskApprovals.tsx', import.meta.url), 'utf8')).toContain('task: tasks.filter((one) => one.botId === botId).at(-1) ?? null')
})

it('the list, room card and handoff marker agree on mixed part states', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'list-part-state-')); scratch.push(dir)
  const paths = await initVault(dir, { git: false })
  const bot = await createBot(paths, { name: '모아' })
  const helper = await createBot(paths, { name: '도담' })
  const seen = roomSeen(new Date('2026-12-10T00:00:00.000Z'))
  const task = await createTask(paths, '일정 찾기', bot.id)
  const { roomJobs } = await import('../src/main/room-jobs.js')
  const { markerState } = await import('../src/renderer/src/lib/sentTurn.js')
  for (const [first, second, expected] of [
    ['working', 'waiting', 'waiting'],
    ['waiting', 'waiting', 'waiting'],
    ['working', 'working', 'running'],
    ['failed', 'waiting', 'waiting'],
    ['failed', 'working', 'running'],
    ['failed', 'failed', 'failed'],
  ] as const) {
    await updateTask(paths, task.id, value => {
      value.state = 'running'
      value.team = { members: [{ ...member(first), botId: helper.id, background: true }, { ...member(second), id: 'm2', botId: helper.id, background: true }], hires: 2, maxHires: 6, maxDepth: 2, big: false }
    })
    const current = (await listTasks(paths)).find(one => one.id === task.id)!
    const row = (await readList(paths, [], [], [], seen)).people[0]!.rows.find(one => one.room === bot.id)!
    const card = roomPin([], false, current as DelegatedTaskDto, false, false, { draft: '', onPick: () => undefined, focusComposer: () => undefined }).slot
    const marker = markerState({ job: task.id, parts: ['m1', 'm2'], state: 'running' }, roomJobs([current], bot.id))
    expect(marker).toBe(expected)
    expect(!!row.needsPerson).toBe(expected === 'waiting')
    expect(!!card).toBe(expected === 'waiting')
  }
})

it('part state is folded only in the shared decision', () => {
  const state = readFileSync(new URL('../src/shared/task-waits.ts', import.meta.url), 'utf8')
  const marker = readFileSync(new URL('../src/renderer/src/lib/sentTurn.ts', import.meta.url), 'utf8')
  expect(state).toContain('export function workState(')
  expect(state).toContain('export const waitingParts =')
  expect(marker).toContain('workState(parts)')
  expect(marker).not.toMatch(/const fold|states\.some\(|state === 'waiting'/)
  for (const file of ['../src/main/rooms.ts', '../src/renderer/src/components/Choices.tsx', '../src/renderer/src/lib/sentTurn.ts']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8')
    expect(source).not.toMatch(/(?:part|member)\.state\s*===\s*'waiting'|\.filter\([^\n]*(?:parentId|askedBy)/)
  }
})

it('a nested wait only counts when the person asked for it', async () => {
  const { markerState } = await import('../src/renderer/src/lib/sentTurn.js')
  for (const [state, parentId, askedBy, waiting] of [
    ['waiting', null, undefined, true],
    ['waiting', 'parent', undefined, false],
    ['waiting', 'parent', 'person', true],
    ['running', null, undefined, false],
    ['done', null, undefined, false],
    ['failed', null, undefined, false],
  ] as const) {
    const part = { id: 'child', state, parentId, ...(askedBy ? { askedBy } : {}) }
    const task = { id: 'job', state: 'running', approvals: [], log: [], team: { members: [part] } }
    const room = roomAsk({ asking: false, task, replied: false, settled: undefined, failed: false, gate: false })
    const marker = markerState({ job: 'job', parts: ['child'], state: 'running' }, { jobs: [{ id: 'job', parts: [part] }] })
    expect(waitingParts([part]).length > 0).toBe(waiting)
    expect(asksPerson(room)).toBe(waiting)
    expect(marker === 'waiting').toBe(waiting)
  }
})
