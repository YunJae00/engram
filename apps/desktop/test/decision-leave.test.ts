import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { held, Leave } from '../src/renderer/src/components/Leaving.js'
import { DecisionCard } from '../src/renderer/src/components/DecisionCard.js'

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

it('every card that asks the person is drawn through the one leave path: each exported card component returns a Leaving hold on every path, so an answered card cannot vanish without its exit motion', () => {
  const dir = join(__dirname, '../src/renderer/src/components')
  const drawing = readdirSync(dir).filter(name => name.endsWith('.tsx') && name !== 'DecisionCard.tsx' && /<DecisionCard\b/.test(readFileSync(join(dir, name), 'utf8')))
  expect(drawing).toContain('TaskApprovals.tsx')
  expect(drawing.length).toBeGreaterThan(5)
  for (const name of drawing) {
    const source = readFileSync(join(dir, name), 'utf8')
    expect(source, name).not.toMatch(/return null|leaving=|onMotionEnd/)
    const exported = source.split(/\n(?=export function |function )/).filter(part => /^export function [A-Z]/.test(part) && !/^export function DecisionCards\b/.test(part))
    expect(exported.length, name).toBeGreaterThan(0)
    for (const part of exported) {
      const returns = [...part.matchAll(/\breturn\s*\(?\s*<(\w*)/g)].map(one => one[1])
      expect(returns.length, name).toBeGreaterThan(0)
      expect(returns.every(tag => tag === 'Leaving'), `${name}: ${returns.join(', ')}`).toBe(true)
    }
  }
})

it('a card on its way out takes no key, click or focus, so an answered ask cannot be answered twice', () => {
  const card = (leave: (() => void) | null) => renderToStaticMarkup(createElement(Leave.Provider, { value: leave }, createElement(DecisionCard, {
    icon: null, label: '확인', title: '꽃 배달 주문', entered: true,
    actions: createElement('button', { onClick: () => undefined }, '주문'),
  })))
  expect(card(() => undefined)).toMatch(/^<section [^>]*inert=""/)
  expect(card(null)).not.toContain('inert')
})
