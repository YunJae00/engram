import { expect, it } from 'vitest'
import { listTasks, recordPlaybook } from 'core'
import { done, setup } from './task-runner-fixture.js'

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

it('a scheduled run that says nothing ends done with no notice, while one that answers is told as before and a plain empty turn still fails', async () => {
  const t = await setup(async request => done(request.message.includes('우편함') ? '' : '택배 두 개가 도착했어요.'))
  await t.runner.chat({ botId: 'bot-1', engineId: '', message: '우편함에 새로 온 거 있으면 말해줘', history: [], scheduled: true })
  expect((await listTasks(t.paths)).at(-1)).toMatchObject({ state: 'done', result: '' })
  expect(t.notified).toEqual([])
  await t.runner.chat({ botId: 'bot-1', engineId: '', message: '택배 온 거 있어?', history: [], scheduled: true })
  expect(t.notified).toEqual(['done: 택배 온 거 있어?'])
  await t.runner.chat({ botId: 'bot-2', engineId: '', message: '우편함 정리해줘', history: [] })
  expect((await listTasks(t.paths)).at(-1)!.state).toBe('failed')
})
