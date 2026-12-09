import { expect, test } from 'vitest'
import { holdWaiting, stillWaiting, type WaitingEvent } from '../src/main/waiting-events.js'

const step = (routineId: string, index: number): WaitingEvent => ({ type: 'routine:step', routineId, channel: `bot-${routineId}`, index, total: 3, label: `step ${index}` })

test('a window opened later gets each run\'s latest step, then what it is waiting on, and nothing that was settled', () => {
  holdWaiting(step('payroll', 0))
  holdWaiting({ type: 'routine:wall', routineId: 'payroll', channel: 'bot-payroll', wall: 'login' })
  holdWaiting(step('invoices', 0))
  holdWaiting(step('payroll', 1))
  holdWaiting({ type: 'routine:wall', routineId: 'payroll', channel: 'bot-payroll', wall: 'captcha' })
  holdWaiting({ type: 'press:ask', channel: 'bot-orders', words: 'Place order', host: 'shop.test' })
  holdWaiting({ type: 'chat:done', channel: 'bot-orders', text: 'done' })
  const all = stillWaiting(() => true)
  expect(all.map(event => event.type === 'press:ask' ? `ask ${event.channel}` : `${event.type} ${event.routineId}${event.type === 'routine:step' ? ` ${event.index}` : ''}`))
    .toEqual(['routine:step invoices 0', 'routine:step payroll 1', 'routine:wall payroll', 'ask bot-orders'])
  expect(all[2]).toMatchObject({ wall: 'captcha' })
  expect(stillWaiting(event => event.type !== 'press:ask' && event.routineId === 'invoices')).toEqual([step('invoices', 0)])
  expect(stillWaiting(() => true)).toEqual([step('invoices', 0)])
})
