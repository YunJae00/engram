import { expect, it } from 'vitest'
import { appendBotTurn, createTask, EngineCallError, readBotTranscript, updateTask, type DelegatedTask } from 'core'
import type { EngramEvent } from 'core'
import { setup } from './task-runner-fixture.js'
import { closeTask } from '../src/main/task-closing.js'

const said = (events: EngramEvent[]) => events.flatMap(e => e.type === 'chat:error' ? [e.message] : e.type === 'chat:done' ? [e.text] : [])

it('an unknown error never becomes a host-written answer', async () => {
  for (const said_ of ['재고 엑셀 합쳐줘', 'Merge the stock sheets']) {
    const t = await setup(async () => undefined)
    await appendBotTurn(t.paths, 'bot-1', { role: 'user', text: said_, at: new Date().toISOString() })
    const events: EngramEvent[] = []
    await closeTask(t.paths, e => events.push(e), { channel: 'bot-bot-1', goal: said_, error: new Error('socket hang up') })
    expect(said(events)).toEqual([])
    expect((await readBotTranscript(t.paths, 'bot-1')).filter(turn => turn.role === 'assistant')).toEqual([])
  }
})

it('a failed task without an account error adds no host-written reply', async () => {
  const t = await setup(async () => undefined)
  const task = await createTask(t.paths, 'Match the delivery dates', 'bot-1')
  const failed = await updateTask(t.paths, task.id, x => { x.state = 'failed' }) as DelegatedTask
  await appendBotTurn(t.paths, 'bot-1', { role: 'user', text: '납품 날짜 맞춰줘', at: new Date().toISOString() })
  const events: EngramEvent[] = []
  await closeTask(t.paths, e => events.push(e), { task: failed, channel: 'bot-bot-1' })
  expect(said(events)).toEqual([])
  const running: EngramEvent[] = []
  await closeTask(t.paths, e => running.push(e), { task: { ...failed, state: 'running' }, channel: 'bot-bot-1' })
  expect(running).toEqual([])
})

it('an exhausted delegated part does not let the host compose the result', async () => {
  const t = await setup(async () => undefined)
  const task = await createTask(t.paths, '여수 항로 조사', 'bot-1')
  const failed = await updateTask(t.paths, task.id, x => {
    x.state = 'failed'
    x.team = { ask: '여수 항로 조사', hires: 2, maxHires: 4, maxDepth: 2, big: false, members: [{ id: 'm1', parentId: null, depth: 0, role: 'helper', brief: '여수 항로', state: 'done', unfinished: true, ended: 'no-result', attempts: 3, givenOver: '다온', misses: ['no-result', 'no-result'], then: { botId: 'b2', who: '서연', brief: '시간표 정리' }, sessionKey: 's1', hiredAt: new Date().toISOString() }] }
  }) as DelegatedTask
  await appendBotTurn(t.paths, 'bot-1', { role: 'user', text: '여수 항로 조사해 줘', at: new Date().toISOString() })
  const events: EngramEvent[] = []
  await closeTask(t.paths, e => events.push(e), { task: failed, channel: 'bot-bot-1' })
  expect(said(events)).toEqual([])
  expect((await readBotTranscript(t.paths, 'bot-1')).at(-1)).not.toHaveProperty('error', true)
})

it('stores an account closing only once when two endings race', async () => {
  const t = await setup(async () => undefined)
  await appendBotTurn(t.paths, 'bot-1', { role: 'user', text: '항만별 점검 결과를 모아 줘', at: new Date().toISOString() })
  const events: EngramEvent[] = []
  const end = { channel: 'bot-bot-1', error: new EngineCallError('auth', 'auth') }
  await closeTask(t.paths, e => events.push(e), end)
  await closeTask(t.paths, e => events.push(e), end)
  expect(said(events)).toHaveLength(1)
  expect((await readBotTranscript(t.paths, 'bot-1')).filter(turn => turn.role === 'assistant')).toHaveLength(1)
  await appendBotTurn(t.paths, 'bot-1', { role: 'user', text: '서쪽 항만도 확인해 줘', at: new Date().toISOString() })
  await closeTask(t.paths, e => events.push(e), end)
  expect(said(events)).toHaveLength(2)
})
