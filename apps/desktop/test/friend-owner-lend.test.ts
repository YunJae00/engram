import { expect, it } from 'vitest'
import { listTasks, ownerCard } from 'core'
import { approvalView } from '../src/shared/task-waits.js'
import { cards, setup } from './task-runner-fixture.js'

it('the owner card a friend\'s question raises answers tell, always tell or don\'t tell from the button the owner pressed', async () => {
  for (const [pressed, said] of [['approve', 'approve'], ['approve-task', 'always'], ['decline', 'cancel']] as const) {
    const { paths, runner, call } = await setup(async () => undefined)
    const asked = runner.lend('friend-aa', 'bot-1', '대패', { words: '합판 값 알려줘도 될까요?', url: ownerCard('누리', { item: '목재 단가' }) }, 60_000, new AbortController().signal)
    const task = await cards(paths, 1)
    await call('tasks:decide', task.id, task.approvals[0]!.id, pressed)
    expect(await asked, pressed).toBe(said)
    const [held] = await listTasks(paths)
    expect([held!.botId, held!.state, approvalView(held)], pressed).toEqual(['bot-1', 'stopped', 'hidden'])
  }
})

it('an owner card raised after launch outlives the launch sweep of earlier jobs and still takes the owner\'s answer', async () => {
  const { paths, runner, call } = await setup(async () => undefined)
  const asked = runner.lend('friend-bb', 'bot-1', '대패', { words: '토요일 공방 비어 있다고 알려줘도 될까요?', url: ownerCard('누리', { says: '토요일 공방 일정' }) }, 60_000, new AbortController().signal)
  await cards(paths, 1)
  await runner.resume()
  const [task] = await listTasks(paths)
  expect(task!.state).toBe('running')
  await call('tasks:decide', task!.id, task!.approvals[0]!.id, 'approve')
  expect(await asked).toBe('approve')
})

it('a card raised in this run stays open through the late start-up recovery, and the person\'s answer is the one the asker gets', async () => {
  const { paths, runner, call } = await setup(async () => undefined)
  const owner = runner.lend('friend-aa', 'bot-1', '대패', { words: '합판 값 알려줘도 될까요?', url: ownerCard('누리', { says: '합판 값' }) }, 60_000, new AbortController().signal)
  const lent = await cards(paths, 1)
  const part = runner.partCards({ botId: 'bot-2', goal: '가마 예약', scheduled: false }).ask(async () => 'approve', 60_000)({ words: 'Book the kiln slot', url: 'https://kiln.example/book' })
  const held = await cards(paths, 1, lent.id)
  await runner.resume()
  expect((await listTasks(paths)).map(t => [t.id, t.state])).toEqual([[lent.id, 'running'], [held.id, 'running']])
  await call('tasks:decide', lent.id, lent.approvals[0]!.id, 'approve')
  await call('tasks:decide', held.id, held.approvals[0]!.id, 'approve')
  expect([await owner, await part]).toEqual(['approve', 'approve'])
})
