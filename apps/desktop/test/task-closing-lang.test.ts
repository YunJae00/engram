import { expect, it } from 'vitest'
import { createTask, transitionJob } from 'core'
import { setup } from './task-runner-fixture.js'
import { closingLang, taskLimitMessage } from '../src/main/task-closing.js'

it('uses the last person message to choose the task limit line language', () => {
  expect(taskLimitMessage(closingLang([{ role: 'user', text: '재고 엑셀 합쳐줘' }], 'Merge the stock sheets') === 'ko')).toContain('여기까지')
  expect(taskLimitMessage(closingLang([{ role: 'user', text: 'Merge the stock sheets' }], '재고 엑셀 합쳐줘') === 'ko')).toContain('limit')
})

it('does not make an unanswered task terminal without a delivered close', async () => {
  const world = await setup(async () => undefined)
  const task = await createTask(world.paths, '납품 날짜 맞춰줘', 'bot-1')
  expect(transitionJob(task, { type: 'terminal', state: 'failed' }).state).toBe('queued')
  expect(transitionJob(task, { type: 'state', state: 'waiting' }).state).toBe('waiting')
})
