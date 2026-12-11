import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { appendBotTurn, createBot, createTask, initVault, listTasks, updateTask, type TeamMember } from 'core'
import { ko } from '../src/renderer/src/i18n-ko.js'
import { readList, roomSeen } from '../src/main/rooms.js'
import { rowLine } from '../src/renderer/src/list/rowLine.js'
import { openApprovals, openQuestion } from '../src/shared/task-waits.js'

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

it('a room row waits on the person exactly when its task has an approval or a question the person can still answer', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'list-waiting-')); scratch.push(dir)
  const paths = await initVault(dir, { git: false })
  const bot = await createBot(paths, { name: '바람' })
  const seen = roomSeen(new Date('2026-12-10T00:00:00.000Z'))
  await appendBotTurn(paths, bot.id, { role: 'user', text: '세탁소에 셔츠 맡겨줘', at: '2026-12-10T03:00:00.000Z' })
  const task = await createTask(paths, '세탁 맡기기', bot.id)
  const offered: Record<string, boolean> = {}
  const flagged: Record<string, boolean> = {}
  for (const state of ['queued', 'running', 'waiting', 'done', 'failed', 'stopped'] as const) {
    for (const question of [undefined, '몇 시에 맡길까요?']) {
      const stored = await updateTask(paths, task.id, value => {
        value.state = state
        if (question) value.question = question; else delete value.question
        value.approvals = [{ id: 'a1', words: 'Book pickup', url: 'https://example.test/pickup', host: 'example.test', at: '2026-12-10T03:00:01.000Z' }]
      })
      const key = `${state}${question ? '+question' : ''}`
      offered[key] = openApprovals(stored!).length > 0 || openQuestion(stored!)
      flagged[key] = !!(await readList(paths, [], [], [], seen)).people[0]!.rows.find(one => one.room === bot.id)!.needsPerson
    }
  }
  expect(flagged).toEqual(offered)
  expect(Object.keys(offered).filter(key => offered[key])).toEqual(['running', 'waiting', 'waiting+question'])
})

it('a row waits on the person only for what its room can show: the newest job approvals and waiting parts and any open gate card there', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'list-waiting-')); scratch.push(dir)
  const paths = await initVault(dir, { git: false })
  const bot = await createBot(paths, { name: '여울' })
  const other = await createBot(paths, { name: '나래' })
  const seen = roomSeen(new Date('2026-12-11T00:00:00.000Z'))
  await appendBotTurn(paths, bot.id, { role: 'user', text: '꽃집에 화분 주문 넣어줘', at: '2026-12-11T02:00:00.000Z' })
  const older = await createTask(paths, '화분 주문', bot.id)
  await updateTask(paths, older.id, value => {
    value.state = 'waiting'
    value.approvals.push({ id: 'p1', words: 'Place order', url: 'https://example.test/order', host: 'example.test', at: '2026-12-11T02:00:01.000Z' })
  })
  const open: string[] = []
  const flagged = async () => (await readList(paths, [], [], [], seen, room => open.includes(room))).people[0]!.rows.filter(one => one.needsPerson).map(one => one.room)
  expect(await flagged()).toEqual([bot.id])
  await updateTask(paths, older.id, value => {
    value.approvals[0]!.answer = 'approve'
    value.team = { members: [{ ...member('waiting'), botId: other.id }], hires: 1, maxHires: 6, maxDepth: 2, big: false }
  })
  expect(await flagged()).toEqual([bot.id])
  const newer = await createTask(paths, '배송 시간 확인', bot.id)
  await updateTask(paths, newer.id, value => { value.state = 'done' })
  expect((await listTasks(paths)).filter(one => one.botId === bot.id).at(-1)!.id).toBe(newer.id)
  expect(await flagged()).toEqual([])
  open.push(other.id)
  expect(await flagged()).toEqual([other.id])
  open.splice(0)
  expect(await flagged()).toEqual([])
})

it('a room whose job is held on a question for the person waits on them with no option turn in the thread', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'list-waiting-')); scratch.push(dir)
  const paths = await initVault(dir, { git: false })
  const bot = await createBot(paths, { name: '이슬' })
  const seen = roomSeen(new Date('2026-12-12T00:00:00.000Z'))
  await appendBotTurn(paths, bot.id, { role: 'user', text: '다음 달 독서 모임 장소 알아봐줘', at: '2026-12-12T01:00:00.000Z' })
  const task = await createTask(paths, '모임 장소', bot.id)
  const waits = async () => !!(await readList(paths, [], [], [], seen)).people[0]!.rows.find(one => one.room === bot.id)!.needsPerson
  await updateTask(paths, task.id, value => { value.state = 'waiting'; value.question = '몇 명이 오시나요?' })
  expect(await waits()).toBe(true)
  await updateTask(paths, task.id, value => { value.state = 'running'; delete value.question })
  expect(await waits()).toBe(false)
})
