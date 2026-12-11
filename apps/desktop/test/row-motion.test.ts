import { expect, it } from 'vitest'
import { drawnOrder, nextRows, sectionLeaving, settled, type RowMotion } from '../src/renderer/src/list/rowMotion.js'

type Item = { room: string; line?: string }
const items = (...rooms: string[]): Item[] => rooms.map(room => ({ room }))
const marks = (state: RowMotion<Item>) => state.rows.map(one => one.motion ? `${one.item.room}:${one.motion}` : one.item.room)

it('marks nothing on the first content of a scope, whatever it holds', () => {
  expect(marks(nextRows(null, 'people\n', items('lead', 'mira', 'theo')))).toEqual(['lead', 'mira', 'theo'])
})

it('marks a row that was not in the previous content as entering, once, and keeps the mark until it settles', () => {
  const first = nextRows(null, 'people\n', items('lead', 'theo'))
  const second = nextRows(first, 'people\n', items('lead', 'mira', 'theo'))
  expect(marks(second)).toEqual(['lead', 'mira:enter', 'theo'])
  const again = nextRows(second, 'people\n', [{ room: 'lead' }, { room: 'mira', line: 'on it' }, { room: 'theo' }])
  expect(marks(again)).toEqual(['lead', 'mira:enter', 'theo'])
  expect(again.rows[1]!.item.line).toBe('on it')
  const done = settled(again, 'mira')
  expect(marks(done)).toEqual(['lead', 'mira', 'theo'])
  expect(marks(nextRows(done, 'people\n', items('lead', 'mira', 'theo')))).toEqual(['lead', 'mira', 'theo'])
})

it('marks nothing when the tab or the search changes, and drops rows that were leaving', () => {
  const first = nextRows(null, 'people\n', items('lead', 'mira'))
  const leaving = nextRows(first, 'people\n', items('lead'))
  expect(marks(nextRows(leaving, 'chats\n', items('lead', 'theo', 'nova')))).toEqual(['lead', 'theo', 'nova'])
  expect(marks(nextRows(first, 'people\nmi', items('mira')))).toEqual(['mira'])
  expect(marks(nextRows(nextRows(null, '', []), 'people\n', items('lead', 'mira')))).toEqual(['lead', 'mira'])
})

it('keeps a removed row in its place as leaving until it settles, then drops it', () => {
  const first = nextRows(null, 'people\n', items('lead', 'mira', 'theo', 'nova'))
  const second = nextRows(first, 'people\n', items('lead', 'nova'))
  expect(marks(second)).toEqual(['lead', 'mira:leave', 'theo:leave', 'nova'])
  expect(marks(nextRows(second, 'people\n', items('lead', 'nova', 'iris')))).toEqual(['lead', 'mira:leave', 'theo:leave', 'nova', 'iris:enter'])
  expect(marks(settled(second, 'mira'))).toEqual(['lead', 'theo:leave', 'nova'])
  expect(marks(nextRows(nextRows(first, 'people\n', items('mira', 'theo', 'nova')), 'people\n', items('mira', 'theo', 'nova')))).toEqual(['lead:leave', 'mira', 'theo', 'nova'])
})

it('brings a row back as entering when it returns while it was leaving', () => {
  const gone = nextRows(nextRows(null, 'people\n', items('lead', 'mira')), 'people\n', items('lead'))
  expect(marks(nextRows(gone, 'people\n', items('lead', 'mira')))).toEqual(['lead', 'mira:enter'])
})

it('keeps a section whose last row is leaving where it was drawn, between the sections around it', () => {
  type Owned = { room: string; owner: string }
  const owned = (...pairs: string[]): Owned[] => pairs.map(pair => ({ room: pair, owner: pair.split('/')[0]! }))
  const order = (live: string[], state: RowMotion<Owned>) => drawnOrder(live, state.rows.map(one => one.item.owner), one => one)
  const first = nextRows(null, 'people\n', owned('own/lead', 'iris/kite', 'noor/reed', 'noor/sage'))
  const middle = nextRows(first, 'people\n', owned('own/lead', 'noor/reed', 'noor/sage'))
  expect(order(['own', 'noor'], middle)).toEqual(['own', 'iris', 'noor'])
  expect(order(['own', 'noor'], settled(middle, 'iris/kite'))).toEqual(['own', 'noor'])
  const last = nextRows(first, 'people\n', owned('own/lead', 'iris/kite'))
  expect(order(['own', 'iris'], last)).toEqual(['own', 'iris', 'noor'])
  const both = nextRows(first, 'people\n', owned('own/lead'))
  expect(order(['own'], both)).toEqual(['own', 'iris', 'noor'])
})

it('a section is leaving only when every row it still shows is leaving', () => {
  expect(sectionLeaving([])).toBe(false)
  expect(sectionLeaving([{ motion: 'leave' }, { motion: 'leave' }])).toBe(true)
  expect(sectionLeaving([{ motion: 'leave' }, {}])).toBe(false)
  expect(sectionLeaving([{}])).toBe(false)
})

it('keeps a section with no rows in its live place while the section after it leaves', () => {
  const state = nextRows(nextRows(null, 'people\n', [{ room: 'kite', owner: 'iris' }, { room: 'reed', owner: 'noor' }]), 'people\n', [{ room: 'reed', owner: 'noor' }])
  expect(drawnOrder(['own', 'noor'], state.rows.map(one => one.item.owner), one => one)).toEqual(['own', 'iris', 'noor'])
  expect(drawnOrder(['own', 'noor'], [], one => one)).toEqual(['own', 'noor'])
})
