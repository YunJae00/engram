import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { REVEAL_STEP_MS, nextReveal } from '../src/renderer/src/lib/streamReveal.js'

it('a finished reply shows its tail within 100ms', () => {
  let at = 0
  let elapsed = 0
  while (at < 600) {
    at = nextReveal(at, 600, true)
    elapsed += REVEAL_STEP_MS
  }
  expect(elapsed).toBeLessThanOrEqual(100)
})

it('a streaming reply still reveals in small steps', () => {
  let at = 0
  while (at < 600) {
    const next = nextReveal(at, 600, false)
    expect(next).toBeGreaterThan(at)
    expect(next - at).toBeLessThanOrEqual(Math.max(2, (600 - at) / 2))
    at = next
  }
})

it('a reply that is still streaming is drawn with every word it has when it first appears', async () => {
  ;(globalThis as { window?: unknown }).window ??= { engram: {} }
  const { StreamingAnswer } = await import('../src/renderer/src/components/StreamingAnswer.js')
  const html = renderToStaticMarkup(createElement(StreamingAnswer, { text: '모종은 토요일 아침에 옮겨 심을게요.', done: false }))
  expect(html).toContain('모종은 토요일 아침에 옮겨 심을게요.')
})

it('a streaming reply keeps a finished paragraph still while the open one grows', async () => {
  ;(globalThis as { window?: unknown }).window ??= { engram: {} }
  const { StreamingAnswer } = await import('../src/renderer/src/components/StreamingAnswer.js')
  const html = renderToStaticMarkup(createElement(StreamingAnswer, { text: '모종은 토요일.\n\n아침에', done: false }))
  const open = html.slice(html.indexOf('stream-open'))
  expect(html).toContain('모종은 토요일.')
  expect(open).toContain('아침에')
  expect(open).not.toContain('모종은 토요일')
})
