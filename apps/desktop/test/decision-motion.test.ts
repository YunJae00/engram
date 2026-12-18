import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, it, vi } from 'vitest'
import { leave, leaves, removeInPlace, settle, type LeavingNode } from '../src/renderer/src/lib/decisionMotion.js'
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

it('a card taken out of the room leaves its copy in the same removal, so no layout ever sees its slot empty; other nodes and reduced motion pass straight through', () => {
  const steps: string[] = []
  const parent = {
    removeChild: <T>(child: T): T => { steps.push(`remove ${(child as Fake).attributes?.['data-testid'] ?? 'text'}`); return child },
    insertBefore: (node: unknown, before: unknown) => { steps.push(`insert ${(node as Fake).attributes['data-motion']} before ${(before as Fake | null)?.attributes['data-testid'] ?? 'end'}`); return node },
  }
  const holding = new Set<LeavingNode>()
  let ms = 220
  removeInPlace(parent as unknown as Node, holding, () => ms)
  removeInPlace(parent as unknown as Node, holding, () => ms)
  const card = Object.assign(approval(), { nodeType: 1, nextSibling: Object.assign(choice(), { nodeType: 1 }) })
  ;(parent as unknown as Node).removeChild(card as unknown as Node)
  expect(steps).toEqual(['insert exit before choice-card', 'remove task-approvals'])
  expect([...holding].map(one => (one as Fake).attributes['data-motion'])).toEqual(['exit'])
  steps.length = 0
  ;(parent as unknown as Node).removeChild(Object.assign(node({ class: 'bubble-msg assistant', 'data-testid': 'bubble' }), { nodeType: 1, nextSibling: null }) as unknown as Node)
  ;(parent as unknown as Node).removeChild({ nodeType: 3, nextSibling: null } as unknown as Node)
  ms = 0
  ;(parent as unknown as Node).removeChild(Object.assign(choice(), { nodeType: 1, nextSibling: null }) as unknown as Node)
  expect(steps).toEqual(['remove bubble', 'remove text', 'remove choice-card'])
  expect(holding.size).toBe(1)
})

type Placed = Fake & { held: unknown[]; append(copy: unknown): void; previousElementSibling: unknown; nextElementSibling: unknown; isConnected: boolean }
const row = (...nodes: Fake[]): Placed[] => {
  const placed = nodes as Placed[]
  placed.forEach((one, at) => Object.assign(one, { previousElementSibling: placed[at - 1] ?? null, nextElementSibling: placed[at + 1] ?? null, isConnected: true, held: [], append: (copy: unknown) => { one.held.push(copy) } }))
  return placed
}

it.each([
  ['the first of two approvals is declined', ['ghost', 'live'], [], undefined],
  ['the last approval is declined', ['live', 'ghost'], [], undefined],
  ['a card is asked again into the slot right after its copy', ['ghost', 'new', 'live'], [1], 1],
  ['a card is asked again into the slot right before its copy', ['live', 'new', 'ghost'], [1], 1],
  ['a new card mounts elsewhere while a copy holds its slot', ['ghost', 'live', 'new'], [2], undefined],
  ['another copy arrives beside a holding copy', ['ghost', 'ghost'], [1], undefined],
] as const)('a leaving copy holds its slot and only gives it to a live card that takes it: %s', (_name, kinds, addedAt, taker) => {
  const nodes = row(...kinds.map(kind => kind === 'ghost' ? leave(choice(), () => undefined, 220) as Fake : choice()))
  const holding = new Set<LeavingNode>(nodes.filter((_one, at) => kinds[at] === 'ghost'))
  settle(holding, addedAt.map(at => nodes[at]!))
  const first = nodes[kinds.indexOf('ghost')]!
  expect(first.attributes['data-slot']).toBe(taker === undefined ? undefined : 'overlay')
  expect(holding.has(first)).toBe(taker === undefined)
  for (const [at, one] of nodes.entries()) {
    expect(one.held, String(at)).toEqual(at === taker ? [first] : [])
    expect('style' in one.attributes).toBe(false)
    if (kinds[at] !== 'ghost') expect(one.attributes['data-slot']).toBeUndefined()
  }
})

it('a copy that already left gives no slot away and is forgotten', () => {
  const [gone, fresh] = row(leave(choice(), () => undefined, 220) as Fake, choice())
  gone!.isConnected = false
  const holding = new Set<LeavingNode>([gone!])
  settle(holding, [fresh!])
  expect(gone!.attributes['data-slot']).toBeUndefined()
  expect(fresh!.held).toEqual([])
  expect(holding.size).toBe(0)
})

it('a holding copy keeps the box of the card it copies, and a copy that gave its slot away is out of flow', () => {
  const rules = Object.fromEntries([...css('decision-card.css').matchAll(/^(\.decision-motion [^{]*) \{ ([^}]*) \}$/gm)].map(match => [match[1]!, match[2]!.split(';').map(one => one.trim().split(':')[0]!).filter(Boolean)]))
  expect(rules).toEqual({
    ".decision-motion [data-motion='exit']": ['animation', 'pointer-events'],
    ".decision-motion [data-motion='exit'][data-slot='overlay']": ['position', 'inset', 'margin'],
    ".decision-motion :has(> [data-slot='overlay'])": ['position'],
  })
  expect(css('decision-card.css')).toContain(".decision-motion [data-motion='exit'][data-slot='overlay'] { position: absolute; inset: 0; margin: 0; }")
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
  expect(inside.split('<ThreadAsks ').length - 1).toBe(1)
  expect(view).not.toContain('<TaskApprovals ')
  for (const gate of ['TaskApprovals', 'PermissionCard', 'PressGate', 'SubmitGate', 'ThreadAsks']) expect(css(`components/${gate}.tsx`), gate).not.toMatch(/DecisionMotion|decisionMotion/)
})
