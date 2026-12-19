import { expect, it } from 'vitest'
import { listTasks, recordPlaybook, updateTask, type TeamMember } from 'core'
import { done, setup } from './task-runner-fixture.js'
import { taskLimitMessage } from '../src/main/task-closing.js'

it('starts scheduled work from a saved route and explicitly waits for expired login', async () => {
  const t = await setup(async () => done('Observed'))
  await recordPlaybook(t.paths, 'Read the daily report', [
    { tool: 'open_page', args: { url: 'https://work.example/report' }, observation: 'Report page' },
    { tool: 'read_open_page', args: {}, observation: 'Report' },
    { tool: 'look', args: {}, observation: 'Confirmed' },
  ])
  await t.runner.chat({ botId: 'bot-1', engineId: '', message: 'Read the daily report', history: [], scheduled: true })
  expect(t.sent[0]?.extra?.context).toContain('https://work.example/report')
  expect(t.sent[0]?.extra?.context).toContain('Start from its saved procedure or the page already open here')
  expect(t.sent[0]?.extra?.context).toContain('when the sign-in has expired, ask the person and stop')
  expect(t.sent[0]?.extra?.context?.split('\n\n')[0]).not.toMatch(/\b[a-z]+_[a-z_]+\b/)
})

it('a scheduled run with no answer fails after one more try, with no limit line, while an answer is delivered', async () => {
  const t = await setup(async request => done(request.message.includes('우편함') ? '' : '택배 두 개가 도착했어요.'))
  await t.runner.chat({ botId: 'bot-1', engineId: '', message: '우편함에 새로 온 거 있으면 말해줘', history: [], scheduled: true })
  const empty = (await listTasks(t.paths)).at(-1)!
  expect(empty.state).toBe('failed')
  expect(empty.result ?? '').not.toBe(taskLimitMessage(true))
  expect(t.sent).toHaveLength(2)
  await t.runner.chat({ botId: 'bot-1', engineId: '', message: '택배 온 거 있어?', history: [], scheduled: true })
  expect(t.notified).toEqual(['failed: 우편함에 새로 온 거 있으면 말해줘', 'done: 택배 온 거 있어?'])
  await t.runner.chat({ botId: 'bot-2', engineId: '', message: '우편함 정리해줘', history: [] })
  expect((await listTasks(t.paths)).at(-1)!.state).toBe('failed')
})

it('a scheduled run that says nothing but handed work to a teammate waits for it, and the teammate\'s result is told then', async () => {
  const member: TeamMember = { id: 'm1', parentId: null, depth: 1, role: '하린', brief: '이번 주 새 공지 모으기', botId: 'harin', lookup: true, background: true, state: 'working', sessionKey: 'team-x-m1', hiredAt: new Date().toISOString() }
  const t = await setup(async (_request, turn, extra) => {
    if (turn === 1) { await updateTask(t.paths, (await listTasks(t.paths)).at(-1)!.id, job => { job.team = { members: [member], hires: 1, maxHires: 8, maxDepth: 3, big: false } }); return done('') }
    return extra?.report ? done('하린이 공지 두 건을 모았어요.') : undefined
  })
  await t.runner.chat({ botId: 'bot-1', engineId: '', message: '학교 홈페이지 새 공지 모아줘', history: [], scheduled: true })
  expect((await listTasks(t.paths)).at(-1)).toMatchObject({ state: 'waiting', awaitingEmployees: true })
  expect(t.notified).toEqual([])
  const id = (await listTasks(t.paths)).at(-1)!.id
  await updateTask(t.paths, id, job => { Object.assign(job.team!.members[0]!, { state: 'done', result: '공지 두 건 https://school.example/notice' }) })
  await t.runner.report(id, 'bot-bot-1')
  expect((await listTasks(t.paths)).at(-1)).toMatchObject({ state: 'done', result: '하린이 공지 두 건을 모았어요.' })
  expect(t.notified).toEqual(['done: 학교 홈페이지 새 공지 모아줘'])
})
