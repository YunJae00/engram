import { createElement } from 'react'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { held } from '../src/renderer/src/components/Leaving.js'

const card = (key: string, title: string) => createElement('section', { key, title })

it('a resolved card stays as it was and leaves, a new one enters beside it, and nothing is held without motion', () => {
  const first = held([], [card('lunch', '점심 예약'), card('cab', '택시 부르기')], () => true)
  expect(first.map(one => [one.key, one.leaving])).toEqual([['lunch', false], ['cab', false]])
  const after = held(first, [card('cab', '택시 부르기'), card('gift', '선물 주문')], () => true)
  expect(after.map(one => [one.key, one.leaving])).toEqual([['lunch', true], ['cab', false], ['gift', false]])
  expect(after[0]!.node).toBe(first[0]!.node)
  expect(held(after, [card('lunch', '점심 예약')], () => true).map(one => [one.key, one.leaving])).toEqual([['lunch', false], ['cab', true], ['gift', true]])
  expect(held(first, [], () => false)).toEqual([])
})

it('every card that asks the person is drawn through the one leave path', () => {
  const dir = join(__dirname, '../src/renderer/src/components')
  const drawing = readdirSync(dir).filter(name => name.endsWith('.tsx') && name !== 'DecisionCard.tsx' && readFileSync(join(dir, name), 'utf8').includes('<DecisionCard'))
  expect(drawing.length).toBeGreaterThan(4)
  for (const name of drawing) {
    const source = readFileSync(join(dir, name), 'utf8')
    expect(source, name).toContain('<Leaving scope=')
    expect(source, name).not.toMatch(/return null|leaving=|onMotionEnd/)
  }
})
