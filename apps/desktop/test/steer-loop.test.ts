import { expect, it } from 'vitest'
import { done, setup } from './task-runner-fixture.js'
import { readResume, turnRecord } from '../src/main/record-store.js'
import { addUnread, changeTasks, createTask, updateTask } from 'core'
import { createBotThreads } from '../src/renderer/src/lib/botThreads.js'

it('preserves an input arriving after the turn snapshot for the next model call', async () => {
  const t = await setup(async () => done('Done'))
  const job = await createTask(t.paths, 'Sort the receipts', 'one')
  await updateTask(t.paths, job.id, x => { x.state = 'running' })
  const note = (text: string) => changeTasks(t.paths, tasks => { addUnread(tasks.find(one => one.id === job.id)!, text) })
  await note('First instruction')
  const delivered = await readResume(t.paths, 'one', [])
  await note('Late instruction')
  await turnRecord(t.paths, 'one', 'Sort the receipts').end({ answer: 'First instruction recorded', steps: [], fellBack: false }, delivered.unread)
  expect((await readResume(t.paths, 'one', [])).unread).toEqual(['Late instruction'])
})

it('does not queue or judge instructions from retired resend events', () => {
  const store = createBotThreads('one')
  store.handleEvent({ type: 'chat:steer-returned', channel: 'bot-one', texts: ['Do not submit'] })
  store.handleEvent({ type: 'chat:steer-unapplied', channel: 'bot-one', texts: ['Do not submit'] })
  expect(store.thread('one').waiting).toEqual([])
  expect(store.thread('one').unapplied).toEqual([])
})

it('never creates another task or consumes a question from repeated returned steering', async () => {
  const t = await setup(async () => ({ ...done('Which account?'), asked: true }))
  const store = createBotThreads('one')
  await t.chat('Find the report')
  const waiting = await t.settle('waiting')
  for (let i = 0; i < 2; i++) {
    store.handleEvent({ type: 'chat:steer-returned', channel: 'bot-one', texts: ['Find the report'] })
    store.handleEvent({ type: 'chat:done', channel: 'bot-one', text: 'Which account?' })
  }
  expect(store.thread('one').waiting).toEqual([])
  expect(t.sent).toHaveLength(1)
  expect(waiting.turns).toBe(1)
  expect(t.notified).toEqual(['waiting: Find the report'])
})
