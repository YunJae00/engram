import { expect, it } from 'vitest'
import { appendBotTurn, createTask, readBotTranscript, updateTask, type DelegatedTask } from 'core'
import type { EngramEvent } from 'core'
import { setup } from './task-runner-fixture.js'
import { closeTask } from '../src/main/task-closing.js'

const said = (events: EngramEvent[]) => events.flatMap(e => e.type === 'chat:error' ? [e.message] : e.type === 'chat:done' ? [e.text] : [])

it('an unknown error before the task exists closes plainly in the language of the last thing the person said, stored once', async () => {
  for (const [said_, line] of [['재고 엑셀 합쳐줘', '일을 마무리하지 못했어요.'], ['Merge the stock sheets', 'I could not finish the work.']] as const) {
    const t = await setup(async () => undefined)
    await appendBotTurn(t.paths, 'bot-1', { role: 'user', text: said_, at: new Date().toISOString() })
    const events: EngramEvent[] = []
    await closeTask(t.paths, e => events.push(e), { channel: 'bot-bot-1', goal: said_, error: new Error('socket hang up') })
    expect(said(events)).toEqual([line])
    expect(events.map(event => event.type)).toEqual(['chat:done'])
    expect((await readBotTranscript(t.paths, 'bot-1')).filter(turn => turn.role === 'assistant').map(turn => turn.text)).toEqual(said(events))
  }
})

it('a failed task without an account error closes as a normal reply in the language of the last thing the person said', async () => {
  const t = await setup(async () => undefined)
  const task = await createTask(t.paths, 'Match the delivery dates', 'bot-1')
  const failed = await updateTask(t.paths, task.id, x => { x.state = 'failed' }) as DelegatedTask
  await appendBotTurn(t.paths, 'bot-1', { role: 'user', text: '납품 날짜 맞춰줘', at: new Date().toISOString() })
  const events: EngramEvent[] = []
  await closeTask(t.paths, e => events.push(e), { task: failed, channel: 'bot-bot-1' })
  expect(said(events)).toEqual(['일을 마무리하지 못했어요.'])
  expect(events.map(event => event.type)).toEqual(['chat:done'])
  const running: EngramEvent[] = []
  await closeTask(t.paths, e => running.push(e), { task: { ...failed, state: 'running' }, channel: 'bot-bot-1' })
  expect(running).toEqual([])
})

it('an exhausted delegated part names the unfinished work, retry, helper, and blocked handoff without claiming a usage limit', async () => {
  const t = await setup(async () => undefined)
  const task = await createTask(t.paths, '여수 항로 조사', 'bot-1')
  const failed = await updateTask(t.paths, task.id, x => {
    x.state = 'failed'
    x.team = { ask: '여수 항로 조사', hires: 2, maxHires: 4, maxDepth: 2, big: false, members: [{ id: 'm1', parentId: null, depth: 0, role: 'helper', brief: '여수 항로', state: 'done', unfinished: true, ended: 'no-result', attempts: 3, givenOver: '다온', misses: ['no-result', 'no-result'], then: { botId: 'b2', who: '서연', brief: '시간표 정리' }, sessionKey: 's1', hiredAt: new Date().toISOString() }] }
  }) as DelegatedTask
  await appendBotTurn(t.paths, 'bot-1', { role: 'user', text: '여수 항로 조사해 줘', at: new Date().toISOString() })
  const events: EngramEvent[] = []
  await closeTask(t.paths, e => events.push(e), { task: failed, channel: 'bot-bot-1' })
  expect(said(events)).toEqual(['다온: 결과 없이 끝났어요. 다른 팀원에게도 맡겼지만 마무리하지 못했어요. 이어받을 일도 시작하지 못했어요.'])
  expect(events.map(event => event.type)).toEqual(['chat:done'])
  expect((await readBotTranscript(t.paths, 'bot-1')).at(-1)).not.toHaveProperty('error', true)
})
