import { expect, it } from 'vitest'
import { roomGaps } from '../e2e/navigation.js'

const room = { left: 300, top: 48, right: 1040, bottom: 700 }
const side = (split: number, gap: number) => [
  { left: 300, top: 48, right: split, bottom: 700 },
  { left: split + gap, top: 48, right: 1040, bottom: 700 },
]

it('passes a room body split into two panes with at most a 1 px seam', () => {
  expect(roomGaps(room, side(670, 0))).toEqual([])
  expect(roomGaps(room, side(670.4, 0.7))).toEqual([])
  expect(roomGaps(room, side(670, 1))).toEqual([])
})

it('fails a seam wider than 1 px between side-by-side panes, even when its area is small', () => {
  expect(roomGaps(room, side(670, 2))).toHaveLength(1)
  expect(roomGaps(room, side(670, 1.2))).toHaveLength(1)
})

it('fails a strip left empty along any edge of the room body', () => {
  expect(roomGaps(room, [{ left: 300, top: 48, right: 1040, bottom: 698 }])).not.toEqual([])
  expect(roomGaps(room, [{ left: 303, top: 48, right: 1040, bottom: 700 }])).not.toEqual([])
  expect(roomGaps(room, [{ left: 300, top: 48, right: 1040, bottom: 699.5 }])).toEqual([])
})

it('fails a stacked layout with an empty band between the panes', () => {
  expect(roomGaps(room, [{ left: 300, top: 48, right: 1040, bottom: 400 }, { left: 300, top: 403, right: 1040, bottom: 700 }])).toHaveLength(1)
})
