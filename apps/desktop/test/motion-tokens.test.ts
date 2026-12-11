import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: () => () => undefined } }))
import { motionEase, motionMs } from '../src/renderer/src/lib/motion.js'
import { BotMessages } from '../src/renderer/src/components/BotMessages.js'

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
  const html = renderToStaticMarkup(createElement(BotMessages, { scope: 'harbor', messages: [{ role: 'user', text: 'first' }], busy: true, workLines: [], after: note }))
  expect(html).toContain('<div class="turn-after"><p class="bubble-caption">note first</p></div>')
  expect(html).toContain('<div class="turn-after arrived"><p class="bubble-caption">note pending</p></div>')
  const quiet = renderToStaticMarkup(createElement(BotMessages, { scope: 'harbor', messages: [{ role: 'user', text: 'first' }], busy: false, workLines: [], after: () => null }))
  expect(quiet).not.toContain('turn-after')
})
