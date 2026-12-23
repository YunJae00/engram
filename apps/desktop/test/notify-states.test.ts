import { expect, it } from 'vitest'
import { listRows, turnKey, type ListBot, type ListInput } from '../../../packages/core/src/list-rows.js'

const bot = (id: string, turns: ListBot['turns']): ListBot => ({ id, name: id, createdAt: '2026-01-01T00:00:00.000Z', turns })
const a = { role: 'assistant' as const, text: 'one', at: '2026-01-02T00:00:01.000Z' }
const b = { ...a, text: 'two', at: '2026-01-02T00:00:02.000Z' }
const input = (over: Partial<ListInput>): ListInput => ({ bots: [], friends: [], circle: [], working: [], seen: {}, since: '2026-01-02T00:00:00.000Z', ...over })
const rowOf = (over: Partial<ListInput>, id = 'x') => listRows(input(over)).people[0]!.rows.find(row => row.room === id)!

it('a row counts the bot answers after the room was last seen, and working is its own flag', () => {
  expect(rowOf({ bots: [bot('x', [a, b])] })).toMatchObject({ unread: 2, working: false, line: 'two', mine: false })
  expect(rowOf({ bots: [bot('x', [a, b])], seen: { x: [turnKey(a)] } }).unread).toBe(1)
  expect(rowOf({ bots: [bot('x', [a, b])], seen: { x: [turnKey(b)] } }).unread).toBe(0)
  expect(rowOf({ bots: [bot('x', [a, b])], since: b.at }).unread).toBe(0)
  expect(rowOf({ bots: [bot('x', [a])], working: ['x'] })).toMatchObject({ unread: 1, working: true })
})

it('my own turns, progress lines and blank answers are never unread and never the row line', () => {
  const mine = { role: 'user' as const, text: 'mine', at: '2026-01-02T00:00:03.000Z' }
  const progress = { ...b, text: 'Reading the page', at: '2026-01-02T00:00:04.000Z', progress: true }
  const blank = { ...b, text: '  ', at: '2026-01-02T00:00:05.000Z' }
  expect(rowOf({ bots: [bot('x', [a, mine, progress, blank])] })).toMatchObject({ unread: 1, line: 'mine', mine: true, at: mine.at })
})

it('unread is kept per room', () => {
  const rows = listRows(input({ bots: [bot('x', [a, b]), bot('y', [a])], seen: { x: [turnKey(b)] } })).people[0]!.rows
  expect(rows.map(row => [row.room, row.unread])).toEqual([['x', 0], ['y', 1]])
})

it('a room seen as a set of rows counts a bot answer later stored above the rows it saw, and nothing it saw', () => {
  const asked = { id: 'u1', role: 'user' as const, text: 'which one?', at: '2026-01-02T00:00:03.000Z' }
  const late = { ...a, id: 'a1', by: { id: 'm', name: 'M' } }
  const landed = { ...b, id: 'b1', at: '2026-01-02T00:00:04.000Z' }
  expect(rowOf({ bots: [bot('x', [late, asked, landed])], seen: { x: ['u1', 'b1'] } }).unread).toBe(1)
  expect(rowOf({ bots: [bot('x', [late, asked, landed])], seen: { x: ['a1', 'u1', 'b1'] } }).unread).toBe(0)
})
