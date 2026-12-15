import { expect, test } from 'vitest'
import { INBOX_PRIORITY, nextItem, type InboxItem, type InboxKind } from '../src/bot-inbox.js'

const KINDS = Object.keys(INBOX_PRIORITY) as InboxKind[]
const ORDER: InboxKind[] = ['user', 'bot_reply', 'bot', 'scheduled']
const at = (n: number): string => new Date(Date.UTC(2026, 11, 15, 3, 0, n)).toISOString()
const item = (kind: InboxKind, n: number, extra: Partial<InboxItem> = {}): InboxItem => ({ id: `${kind}-${n}`, botId: 'b1', kind, state: 'queued', text: `${kind} ${n}`, createdAt: at(n), attempts: 0, ...extra })
const none = (): undefined => undefined
const drain = (items: InboxItem[], other: Parameters<typeof nextItem>[1] = none): string[] => {
  const left = items.map(one => ({ ...one })), out: string[] = []
  for (let next = nextItem(left, other); next; next = nextItem(left, other)) { out.push(next.id); left.find(one => one.id === next!.id)!.state = 'done' }
  return out
}
const orders = <T>(list: T[]): T[][] => list.length < 2 ? [list] : list.flatMap((one, index) => orders([...list.slice(0, index), ...list.slice(index + 1)]).map(rest => [one, ...rest]))

test('the four kinds are the ones the order names', () => {
  expect([...KINDS].sort((a, b) => INBOX_PRIORITY[a] - INBOX_PRIORITY[b])).toEqual(ORDER)
})

test('every enqueue order of the four kinds drains as user, bot_reply, bot, scheduled', () => {
  const all = orders(KINDS)
  expect(all).toHaveLength(24)
  for (const order of all) expect(drain(order.map((kind, n) => item(kind, n))).map(id => id.split('-')[0])).toEqual(ORDER)
})

test('both reply forms sit in the reply place, oldest first', () => {
  const items = [item('scheduled', 0), item('bot', 1), item('bot_reply', 2, { id: 'report:t-9' }), item('bot_reply', 3, { id: 'reply:t-4:m1' }), item('user', 4)]
  expect(drain(items)).toEqual(['user-4', 'report:t-9', 'reply:t-4:m1', 'bot-1', 'scheduled-0'])
})

test('inside a kind the order is createdAt, then id', () => {
  for (const kind of KINDS) {
    expect(drain([item(kind, 5), item(kind, 2), item(kind, 9)])).toEqual([`${kind}-2`, `${kind}-5`, `${kind}-9`])
    expect(drain([item(kind, 1, { id: 'b' }), item(kind, 1, { id: 'a' }), item(kind, 1, { id: 'c' })])).toEqual(['a', 'b', 'c'])
  }
})

test('a requeued or resumed item of each kind keeps its place by kind and createdAt', () => {
  for (const kind of KINDS) for (const back of [{ attempts: 1, claimedAt: at(50) }, { taskId: 't-1' }]) {
    const items = [...KINDS.map((one, n) => item(one, 10 + n)), item(kind, 1, { id: 'back', ...back })]
    const drained = drain(items)
    expect(drained.map(id => id === 'back' ? kind : id.split('-')[0])).toEqual(ORDER.flatMap(one => one === kind ? [one, one] : [one]))
    expect(drained.indexOf('back')).toBe(drained.indexOf(`${kind}-${10 + KINDS.indexOf(kind)}`) - 1)
  }
})

test('only queued items are candidates', () => {
  expect(nextItem([item('user', 1, { state: 'claimed' }), item('user', 2, { state: 'waiting' }), item('bot', 3, { state: 'done' }), item('scheduled', 4)], none)?.id).toBe('scheduled-4')
  expect(nextItem([], none)).toBeUndefined()
})

test('a held head gives nothing, and a passed or closed predecessor frees it', () => {
  const ref = { botId: 'b0', id: 'first' }
  const held = [item('user', 1, { after: ref }), item('scheduled', 0)]
  const before = (extra: Partial<InboxItem>) => (asked: { botId: string; id: string }) => asked.botId === 'b0' && asked.id === 'first' ? item('user', 0, { id: 'first', botId: 'b0', ...extra }) : undefined
  for (const state of ['queued', 'claimed', 'waiting'] as const) expect(nextItem(held, before({ state }))).toBeUndefined()
  expect(nextItem(held, before({ state: 'queued', passed: true }))?.id).toBe('user-1')
  for (const state of ['done', 'failed', 'dropped'] as const) expect(nextItem(held, before({ state }))?.id).toBe('user-1')
  expect(nextItem(held, none)?.id).toBe('user-1')
})
