import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, it, vi } from 'vitest'
import { leave, leaves, type LeavingNode } from '../src/renderer/src/lib/decisionMotion.js'
import { fakeClock } from './helpers/fake-clock.js'

const css = (name: string) => readFileSync(fileURLToPath(new URL(`../src/renderer/src/${name}`, import.meta.url)), 'utf8')

function node(attributes: Record<string, string>, inner: LeavingNode[] = []): LeavingNode & { attributes: Record<string, string>; removed: number; done?: () => void; inner: LeavingNode[] } {
  const self = {
    attributes: { ...attributes }, removed: 0, inner, done: undefined as (() => void) | undefined,
    cloneNode: () => node(self.attributes, self.inner.map(one => one.cloneNode(true))),
    setAttribute: (name: string, value: string) => { self.attributes[name] = value },
    removeAttribute: (name: string) => { delete self.attributes[name] },
    getAttribute: (name: string) => self.attributes[name] ?? null,
    querySelectorAll: () => self.inner,
    remove: () => { self.removed++ },
    addEventListener: (_type: 'animationend', done: () => void) => { self.done = done },
  }
  return self
}
type Fake = ReturnType<typeof node>
const approval = () => node({ class: 'chat-approval decision-stack', 'data-testid': 'task-approvals' }, [node({ class: 'decision-card ask', 'data-testid': 'task-approval-a1' }), node({ class: 'primary', id: 'go' })])
const choice = () => node({ class: 'decision-card ask', 'data-testid': 'choice-card' }, [node({ class: 'secondary decision-option', 'data-key': '1' })])

it.each([['approval', approval], ['choice', choice]])('an exiting %s card stays as an inert, unfocusable copy for the token time and is then taken away once', (_name, make) => {
  fakeClock(0)
  try {
    const placed: Fake[] = []
    const live = make()
    const copy = leave(live, one => placed.push(one as Fake), 220) as Fake
    expect(placed).toEqual([copy])
    expect(copy).not.toBe(live)
    expect(copy.attributes).toMatchObject({ inert: '', 'aria-hidden': 'true', 'data-motion': 'exit' })
    expect([copy, ...copy.inner as Fake[]].some(one => 'data-testid' in one.attributes || 'id' in one.attributes)).toBe(false)
    expect(live.attributes['data-motion']).toBeUndefined()
    expect(live.attributes['inert']).toBeUndefined()
    vi.advanceTimersByTime(219)
    expect(copy.removed).toBe(0)
    vi.advanceTimersByTime(1)
    expect(copy.removed).toBe(1)
    copy.done?.()
    expect(copy.removed).toBe(1)
  } finally { vi.useRealTimers() }
})

it('takes the copy away when its animation ends, before the timer, and only once', () => {
  fakeClock(0)
  try {
    const copy = leave(choice(), () => undefined, 220) as Fake
    vi.advanceTimersByTime(100)
    copy.done?.()
    expect(copy.removed).toBe(1)
    vi.advanceTimersByTime(500)
    expect(copy.removed).toBe(1)
  } finally { vi.useRealTimers() }
})

it('with reduced motion the card is simply gone: no copy, no timer, no animation', () => {
  fakeClock(0)
  try {
    const placed: LeavingNode[] = []
    expect(leave(approval(), one => placed.push(one), 0)).toBeUndefined()
    expect(placed).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})

it('a rapid re-ask leaves the old copy and never copies a copy again', () => {
  const first = leave(choice(), () => undefined, 220) as Fake
  expect(leaves(choice())).toBe(true)
  expect(leaves(approval())).toBe(true)
  expect(leaves(first)).toBe(false)
  expect(leaves(node({ class: 'bubble-msg assistant' }))).toBe(false)
})

it('choice and approval cards enter and leave on the one 220 ms token, and reduced motion turns both off', () => {
  expect(css('tokens.css')).toMatch(/--motion-slow:\s*220ms/)
  const card = css('decision-card.css')
  expect(card).toContain(".decision-card[data-motion='enter'] { animation: fade-in var(--motion-slow) var(--ease); }")
  expect(card).toContain(".decision-motion [data-motion='exit'] { animation: fade-out var(--motion-slow) var(--ease) forwards; pointer-events: none; }")
  expect([...card.matchAll(/animation:[^;]*/g)].map(match => match[0])).toEqual(['animation: fade-in var(--motion-slow) var(--ease)', 'animation: fade-out var(--motion-slow) var(--ease) forwards'])
  expect(css('motion.css')).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\*[^{]*\{ animation: none !important;/)
})

it('every decision and approval card in a room is mounted inside the one motion boundary, and no gate component is wrapped from within', () => {
  const view = css('views/RoomView.tsx')
  const inside = [...view.matchAll(/<DecisionMotion>([\s\S]*?)<\/DecisionMotion>/g)].map(match => match[1]!).join('\n')
  for (const card of ['<Choices ', '<ThreadAsks ', '<PermissionCard ', '<TaskApprovals ']) expect(view.split(card).length - 1, card).toBe(inside.split(card).length - 1)
  expect(inside.split('<TaskApprovals ').length - 1).toBe(1)
  for (const gate of ['TaskApprovals', 'PermissionCard', 'PressGate', 'SubmitGate', 'ThreadAsks']) expect(css(`components/${gate}.tsx`), gate).not.toMatch(/DecisionMotion|decisionMotion/)
})
