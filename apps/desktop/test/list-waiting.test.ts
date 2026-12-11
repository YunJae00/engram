import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { appendBotTurn, createBot, createTask, initVault, updateTask, type TeamMember } from 'core'
import { ko } from '../src/renderer/src/i18n-ko.js'
import { readList, roomSeen } from '../src/main/rooms.js'
import { rowLine } from '../src/renderer/src/list/rowLine.js'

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

  const task = await createTask(paths, '보내기', bot.id)
  await updateTask(paths, task.id, value => {
    value.state = 'waiting'
    value.approvals.push({ id: 'a1', words: 'Send it', url: 'https://example.test/send', host: 'example.test', at: '2026-12-09T04:01:00.000Z' })
  })
  expect(await shown()).toEqual({ needsPerson: true, line: 'Waiting for your answer' })
  await updateTask(paths, task.id, value => { value.approvals[0]!.answer = 'approve' })
  expect(await shown()).toEqual({ needsPerson: undefined, line: 'You: 오후' })

  const helper = await createBot(paths, { name: '도담' })
  const flagged = async () => (await readList(paths, [], [], [], seen)).people[0]!.rows.filter(one => one.needsPerson).map(one => one.room)
  await updateTask(paths, task.id, value => {
    value.team = { members: [{ ...member('waiting'), botId: helper.id }], hires: 1, maxHires: 6, maxDepth: 2, big: false }
  })
  expect(await shown()).toEqual({ needsPerson: true, line: 'Waiting for your answer' })
  expect(await flagged()).toEqual([bot.id])
  await updateTask(paths, task.id, value => { value.team!.members[0]!.state = 'done' })
  expect(await shown()).toEqual({ needsPerson: undefined, line: 'You: 오후' })
  expect(await flagged()).toEqual([])
})
