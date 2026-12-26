import { readFileSync, readdirSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: () => () => undefined } }))
import { motionEase, motionMs } from '../src/renderer/src/lib/motion.js'
import { BotMessages } from '../src/renderer/src/components/BotMessages.js'
import { DecisionCard } from '../src/renderer/src/components/DecisionCard.js'
import { added, arrival, arrivedAt, entry } from '../src/renderer/src/lib/arrival.js'

const sheet = readFileSync(new URL('../src/renderer/src/tokens.css', import.meta.url), 'utf8')
const declared = new Map([...sheet.matchAll(/(--(?:motion|ease)[\w-]*):\s*([^;]+);/g)].map(match => [match[1]!, match[2]!]))
const page = (reduced: boolean, values: Map<string, string> = declared) => {
  vi.stubGlobal('document', { documentElement: {} })
  vi.stubGlobal('matchMedia', () => ({ matches: reduced }))
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: (name: string) => ` ${values.get(name) ?? ''}` }))
}
afterEach(() => vi.unstubAllGlobals())

it('a scripted wait reads its length from the duration token, in either unit, and is zero under reduced motion', () => {
  page(false)
  for (const name of ['--motion-fast', '--motion', '--motion-slow', '--motion-enter'] as const) expect(motionMs(name), name).toBe(parseFloat(declared.get(name)!))
  page(false, new Map([['--motion', '0.4s']]))
  expect(motionMs('--motion')).toBe(400)
  page(true)
  expect(motionMs('--motion-enter')).toBe(0)
})

it('a scripted move follows the easing token: it starts at rest, ends on target, never goes back, and bends the way the curve says', () => {
  page(false)
  for (const name of ['--ease', '--ease-in-out', '--ease-exit'] as const) {
    const ease = motionEase(name), steps = Array.from({ length: 21 }, (_, at) => ease(at / 20))
    expect(steps[0], name).toBeCloseTo(0, 4)
    expect(steps[20], name).toBeCloseTo(1, 4)
    for (let at = 1; at < steps.length; at++) expect(steps[at]!, `${name} ${at}`).toBeGreaterThanOrEqual(steps[at - 1]!)
  }
  expect(motionEase('--ease')(0.25)).toBeGreaterThan(0.5)
  expect(motionEase('--ease-exit')(0.5)).toBeLessThan(0.5)
  page(false, new Map([['--ease', 'cubic-bezier(0.25, 0.1, 0.25, 1)']]))
  expect(motionEase('--ease')(0.5)).toBeCloseTo(0.8024, 3)
})

it('what a room adds after a turn sits in that turn\'s arrival, so it enters only with a turn that arrived', () => {
  const note = (message: { text: string }) => createElement('p', { className: 'bubble-caption' }, `note ${message.text || 'pending'}`)
  const html = renderToStaticMarkup(createElement(BotMessages, { scope: 'harbor', messages: [{ role: 'user', text: 'first' }, { role: 'assistant', text: '', streaming: true }], busy: true, after: note }))
  expect(html).toContain('<div class="turn-after"><p class="bubble-caption">note first</p></div>')
  expect(html.match(/turn-after/g)).toHaveLength(1)
  expect(html).not.toContain('note pending')
  expect(html).not.toContain('arrived')
  const quiet = renderToStaticMarkup(createElement(BotMessages, { scope: 'harbor', messages: [{ role: 'user', text: 'first' }], busy: false, after: () => null }))
  expect(quiet).not.toContain('turn-after')
})

it('nothing drawn when a room opens has arrived, every waiting line of a turn in flight included', () => {
  const open = arrival(null, 'harbor', 4, [2, 4])
  expect([0, 2, 3, 4].map(key => arrivedAt(open, key))).toEqual([false, false, false, false])
  expect(arrivedAt(arrival(null, 'harbor', 4, []), 3)).toBe(false)
  expect(arrivedAt(null, 9)).toBe(false)
  expect(arrival(open, undefined, 4, [4])).toBeNull()
})

it('what comes after the open has arrived: the answer that takes a waiting line\'s place, a later turn and a later waiting line', () => {
  const open = arrival(null, 'harbor', 4, [2, 4])
  const stillWaiting = arrival(open, 'harbor', 4, [2, 4])
  expect(stillWaiting).toBe(open)
  const answered = arrival(stillWaiting, 'harbor', 5, [2])
  expect([2, 3, 4].map(key => arrivedAt(answered, key))).toEqual([false, false, true])
  const asked = arrival(answered, 'harbor', 6, [6])
  expect([2, 3, 5, 6].map(key => arrivedAt(asked, key))).toEqual([true, false, true, true])
  const idleThenBusy = arrival(arrival(open, 'harbor', 4, []), 'harbor', 4, [4])
  expect(arrivedAt(idleThenBusy, 4)).toBe(true)
  const quietOpen = arrival(arrival(null, 'harbor', 4, []), 'harbor', 4, [4])
  expect(arrivedAt(quietOpen, 4)).toBe(true)
  const reopened = arrival(answered, 'pier', 5, [5])
  expect([4, 5].map(key => arrivedAt(reopened, key))).toEqual([false, false])
})

it('a note a room adds under a turn it had already drawn arrives on its own, and a note drawn when the room opens does not', () => {
  const open = added(null, 'jetty', [0, 2])
  expect([0, 1, 2].map(key => arrivedAt(open, key))).toEqual([false, false, false])
  const same = added(open, 'jetty', [0, 2])
  expect(same).toBe(open)
  const noted = added(same, 'jetty', [2])
  expect([0, 1, 2].map(key => arrivedAt(noted, key))).toEqual([true, false, false])
  const cleared = added(noted, 'jetty', [0, 1, 2, 3])
  expect([0, 1, 3].map(key => arrivedAt(cleared, key))).toEqual([true, false, false])
  expect(arrivedAt(added(cleared, 'jetty', [0, 2, 3]), 1)).toBe(false)
  expect(arrivedAt(added(noted, 'slip', [2]), 0)).toBe(false)
  expect(added(noted, undefined, [])).toBeNull()
  const source = readFileSync(new URL('../src/renderer/src/components/BotMessages.tsx', import.meta.url), 'utf8')
  expect(source.match(/turn-after/g)).toHaveLength(4)
  expect(source).toMatch(/noted = arrived \|\| arrivedAt\(notes\.current, firstKey \+ i\)/)
  expect(source).toMatch(/className=\{noted \? 'turn-after arrived' : 'turn-after'\}/)
})

it('a line a room adds under the whole thread arrives when it is added, and one drawn when the room opens does not', () => {
  const line = createElement('p', { className: 'bubble-caption' }, 'moored')
  const html = renderToStaticMarkup(createElement(BotMessages, { scope: 'jetty', messages: [{ role: 'user', text: 'first' }], busy: false, foot: line }))
  expect(html).toContain('<div class="turn-after"><p class="bubble-caption">moored</p></div>')
  expect(html).not.toContain('arrived')
  expect(renderToStaticMarkup(createElement(BotMessages, { scope: 'jetty', messages: [], busy: false, foot: false }))).not.toContain('turn-after')
  const bare = added(null, 'jetty', [0, -Infinity])
  expect(arrivedAt(bare, -Infinity)).toBe(false)
  expect(arrivedAt(added(bare, 'jetty', [0]), -Infinity)).toBe(true)
  expect(arrivedAt(added(null, 'jetty', [0]), -Infinity)).toBe(false)
  const source = readFileSync(new URL('../src/renderer/src/components/BotMessages.tsx', import.meta.url), 'utf8')
  expect(source).toMatch(/\.\.\.foot \? \[\] : \[FOOT\]/)
  expect(source).toMatch(/\{foot && <div className=\{arrivedAt\(notes\.current, FOOT\) \? 'turn-after arrived' : 'turn-after'\}>\{withRise\(foot, arrivedAt\(notes\.current, FOOT\)\)\}<\/div>\}/)
  const room = readFileSync(new URL('../src/renderer/src/views/RoomView.tsx', import.meta.url), 'utf8')
  expect(room).toMatch(/<AskCaption state=\{asked\.get\(message\.turn\)\} lang=\{lang\} \/>.*foot=\{foot\}/)
})

it('a busy room opened on a turn in flight draws no row for a reply that has no words yet, and nothing in it has arrived', () => {
  const mate = { id: 'm1', name: 'Rowan' }
  const stored = [{ role: 'user' as const, text: 'tide table' }, { role: 'assistant' as const, text: '', streaming: true, by: mate }, { role: 'assistant' as const, text: '', streaming: true }]
  for (const messages of [stored, stored.slice(0, 2), stored.slice(0, 1)]) {
    const html = renderToStaticMarkup(createElement(BotMessages, { scope: 'quay', messages, busy: true }))
    expect(html).not.toMatch(/activity-|bots-typing|bubble-turn theirs|bubble-speaker/)
    expect(html.match(/bubble-turn mine/g)).toHaveLength(1)
    expect(html).not.toContain('arrived')
  }
})

it('no sheet starts an entrance from a turn being live: only arrival does', () => {
  const dir = new URL('../src/renderer/src/', import.meta.url)
  const sheets = readdirSync(dir).filter(name => name.endsWith('.css'))
  expect(sheets).toContain('room.css')
  for (const name of sheets) for (const rule of readFileSync(new URL(name, dir), 'utf8').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (/\.live(?![\w-])/.test(rule[1]!) && !/:not\([^)]*\.live/.test(rule[1]!)) expect(rule[2], `${name}: ${rule[1]!.trim()}`).not.toMatch(/\banimation/)
  }
  expect(readFileSync(new URL('room.css', dir), 'utf8')).toMatch(/\.arrived\s*>[^{]*\{[^}]*animation:\s*enter-up/)
})

it('what the person sends is drawn whole in its first frame: no entrance fades or moves a bubble of theirs and a row that arrives is laid out at its real height, never at a placeholder, while a row of a bot still rises in', () => {
  const dir = new URL('../src/renderer/src/', import.meta.url)
  for (const name of readdirSync(dir).filter(name => name.endsWith('.css'))) for (const rule of readFileSync(new URL(name, dir), 'utf8').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/\banimation\s*:/.test(rule[2]!)) continue
    for (const part of rule[1]!.split(/,(?![^(]*\))/)) {
      const reaches = /\.(?:bubble-turn\.mine|bubble-msg\.user)(?![\w-])/.test(part) || (/\.bubble-turn(?![\w.-])/.test(part) && /\.bubble-msg(?![\w.-])|:is\([^)]*\.bubble-msg(?![\w.-])/.test(part))
      expect(reaches, `${name}: ${part.trim()}`).toBe(false)
    }
  }
  expect(readFileSync(new URL('room.css', dir), 'utf8')).toMatch(/\.bubble-turn\.arrived \{ content-visibility: visible; \}/)
  expect(readFileSync(new URL('room.css', dir), 'utf8')).toMatch(/:is\(\.bubble-turn\.theirs, \.turn-after\)\.arrived > :is\(\.bubble-msg,[^)]*\)[^{]*\{ animation: enter-up var\(--motion-slow\) var\(--ease\); \}/)
})

it('a friend room state line rises on the slow token only when it arrives, and a selected new row settles on a lighter fill', () => {
  const room = readFileSync(new URL('../src/renderer/src/room.css', import.meta.url), 'utf8')
  expect(room).toMatch(/\.room-state\[data-motion='rise'\]\s*\{[^}]*animation:\s*enter-up var\(--motion-slow\) var\(--ease\)/)
  expect(room).toMatch(/\.turn-after\.arrived:not\(:empty\)\s*\{[^}]*display:\s*flex[^}]*gap:\s*var\(--space-1\)/)
  expect(room).not.toMatch(/\.turn-after\.arrived\s*\{/)
  const messages = readFileSync(new URL('../src/renderer/src/components/BotMessages.tsx', import.meta.url), 'utf8')
  expect(messages).toMatch(/withRise\(trailing\[i\], noted\)/)
  const list = readFileSync(new URL('../src/renderer/src/list.css', import.meta.url), 'utf8')
  expect(list).toMatch(/\.list-row\[data-motion='enter'\] > \.list-row-main\[aria-current\]\s*\{[^}]*settle-current var\(--motion-settle\)/)
  expect(list).toMatch(/:is\(\.list-row, \.list-section-head\)\[data-motion='leave'\]\s*\{ position: absolute;[^}]*exit-up var\(--motion-slow\) var\(--ease-exit\)/)
  const light = sheet.match(/\[data-theme='light'\]\s*\{([^}]+)\}/)![1]!
  const settle = Number(light.match(/--fill-settle:\s*rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)/)![1])
  const current = Number(light.match(/--fill-settle-current:\s*rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)/)![1])
  expect(current).toBeLessThan(settle)
})

it('the status line comes and goes by opacity and transform alone in a slot that keeps its height, its words carry no motion of their own, and its dots are still under reduced motion', () => {
  const html = renderToStaticMarkup(createElement(BotMessages, { scope: 'quay', messages: [{ role: 'user', text: 'weigh the crates' }], busy: true }))
  expect(html).not.toMatch(/activity-|bots-typing/)
  const css = readFileSync(new URL('../src/renderer/src/room.css', import.meta.url), 'utf8'), motion = readFileSync(new URL('../src/renderer/src/motion.css', import.meta.url), 'utf8')
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(rule => /\.activity-/.test(rule[1]!))
  expect(rules.filter(rule => /\banimation/.test(rule[2]!)).map(rule => rule[1]!.trim())).toEqual(['.activity-line', '.activity-line[data-motion=\'exit\']', '.activity-dots i', '.activity-dots i:nth-child(2)', '.activity-dots i:nth-child(3)'])
  expect(rules.find(rule => rule[1]!.trim() === '.activity-line')![2]).toContain('animation: enter-up var(--motion) var(--ease);')
  expect(rules.find(rule => rule[1]!.trim() === '.activity-line[data-motion=\'exit\']')![2]).toMatch(/position: absolute;.*animation: fade-out var\(--motion\) var\(--ease-exit\) forwards;/)
  expect(rules.find(rule => rule[1]!.trim() === '.activity-slot')![2]).toMatch(/position: absolute;.*height: var\(--space-6\);/)
  for (const rule of rules) expect(rule[2], rule[1]).not.toMatch(/transition|(?:^|[;\s])(?:height|max-height|margin|padding)[^;]*\banimation/)
  for (const name of ['enter-up', 'fade-out', 'dot-wave']) expect(new RegExp(`@keyframes ${name} \\{(.*)\\}`).exec(motion)![1]!.match(/[a-z-]+(?=:)/g)!.every(property => property === 'opacity' || property === 'transform'), name).toBe(true)
  expect(motion).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\*, \*::before, \*::after[^}]*animation: none !important;/)
  expect(css).not.toContain('activity-gone')
})

it('a card that is there when its room has loaded stays at rest, and one that turns up afterwards enters once', () => {
  expect(entry(null, undefined, ['berth'])).toBeNull()
  const open = entry(null, 'wharf', ['berth'])
  expect(open?.entered).toEqual([])
  const same = entry(open, 'wharf', ['berth'])
  expect(same?.entered).toEqual([])
  const second = entry(same, 'wharf', ['berth', 'mooring'])
  expect(second?.entered).toEqual(['mooring'])
  expect(entry(second, 'wharf', ['berth', 'mooring'])?.entered).toEqual(['mooring'])
  const gone = entry(second, 'wharf', ['berth'])
  expect(gone?.entered).toEqual([])
  expect(entry(gone, 'wharf', ['berth', 'mooring'])?.entered).toEqual(['mooring'])
  expect(entry(entry(null, 'wharf', []), 'wharf', ['berth'])?.entered).toEqual(['berth'])
  expect(entry(second, 'slipway', ['berth', 'mooring'])?.entered).toEqual([])
  expect(entry(entry(second, undefined, ['mooring']), 'wharf', ['mooring'])?.entered).toEqual([])
  const card = (entered: boolean) => renderToStaticMarkup(createElement(DecisionCard, { icon: null, label: 'tide', title: 'low at six', entered }))
  expect(card(true)).toContain('data-motion="enter"')
  expect(card(false)).not.toContain('data-motion')
  const dir = new URL('../src/renderer/src/', import.meta.url)
  for (const name of readdirSync(dir).filter(name => name.endsWith('.css'))) for (const rule of readFileSync(new URL(name, dir), 'utf8').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (/\.(?:decision|permission)-card(?![\w-])/.test(rule[1]!) && !/\[data-motion/.test(rule[1]!)) expect(rule[2], `${name}: ${rule[1]!.trim()}`).not.toMatch(/\banimation/)
  }
  expect(readFileSync(new URL('decision-card.css', dir), 'utf8')).toMatch(/\.decision-card\[data-motion='enter'\]\s*\{[^}]*animation:\s*fade-in/)
  const cards = readdirSync(new URL('components/', dir)).filter(name => /<DecisionCard\b/.test(readFileSync(new URL(`components/${name}`, dir), 'utf8')))
  expect(cards).toHaveLength(7)
  for (const name of cards.filter(name => name !== 'ApprovalRow.tsx')) expect(readFileSync(new URL(`components/${name}`, dir), 'utf8')).toMatch(/useEntered\(/)
  const row = readFileSync(new URL('components/ApprovalRow.tsx', dir), 'utf8')
  expect(row.match(/entered=\{[^}]*\}/g)).toEqual(['entered={entered}', 'entered={entered}', 'entered={arrived}', 'entered={arrived}', 'entered={arrived}'])
  expect(readFileSync(new URL('components/BotMessages.tsx', dir), 'utf8')).toMatch(/<ApprovalRow [^>]*arrived=\{arrivedAt\(open\.current, firstKey \+ i\)\}/)
})

