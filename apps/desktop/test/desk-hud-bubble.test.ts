import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { DeskHudDto } from '../src/shared/desktop.js'

vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: vi.fn(() => () => {}), desktopHud: vi.fn(async () => null), desktopHudHover: vi.fn(async () => undefined), taskDecide: vi.fn(async () => undefined) } }))
import { HudBubble, hudSpot } from '../src/renderer/src/views/ControlOverlay.js'

const view = { width: 1280, height: 800 }
const box = { width: 280, height: 60 }
const confirm: DeskHudDto = { lane: 'bot-b1', kind: 'confirm', text: 'Allow "Send" in "Ledger"? Sending: weekly totals. This may send or change data.', card: { task: 't1', id: 'a1', lang: 'ko' } }

function nodes(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(nodes)
  if (!isValidElement<Record<string, unknown>>(node)) return []
  return [node, ...nodes(node.props['children'] as ReactNode)]
}

describe('desk hud bubble', () => {
  it('renders the planner sentence verbatim beside the pointer, with no buttons', () => {
    const html = renderToStaticMarkup(createElement(HudBubble, { hud: { lane: 'bot-b1', kind: 'waiting', text: '로그인은 <직접> 해 주세요.' }, point: { x: 100, y: 100 }, box, view }))
    expect(html).toContain('data-kind="waiting"')
    expect(html).toContain('로그인은 &lt;직접&gt; 해 주세요.')
    expect(html).toContain('translate(114px, 112px)')
    expect(html).not.toContain('<button')
  })

  it('draws nothing without a hud or before the pointer is known', () => {
    expect(renderToStaticMarkup(createElement(HudBubble, { hud: null, point: { x: 1, y: 1 }, box, view }))).toBe('')
    expect(renderToStaticMarkup(createElement(HudBubble, { hud: confirm, point: null, box, view }))).toBe('')
  })

  it('flips to the other side of the pointer at the right and bottom edges', () => {
    expect(hudSpot({ x: 100, y: 100 }, box, view)).toEqual({ x: 114, y: 112 })
    expect(hudSpot({ x: 1200, y: 100 }, box, view)).toEqual({ x: 906, y: 112 })
    expect(hudSpot({ x: 100, y: 780 }, box, view)).toEqual({ x: 114, y: 708 })
    expect(hudSpot({ x: 5, y: 5 }, { width: 2000, height: 2000 }, view)).toEqual({ x: 0, y: 0 })
  })

  it('shows a card with the words the room card shows and two answers, 취소 and 허용', () => {
    const html = renderToStaticMarkup(createElement(HudBubble, { hud: confirm, point: { x: 100, y: 100 }, box, view }))
    expect(html).toContain('Ledger에서')
    expect(html).toContain('weekly totals')
    expect(html).toContain('>취소</button>')
    expect(html).toContain('>허용</button>')
    expect(html).not.toMatch(/Allow|Sending/)
  })

  it('answers only from a click on one of its two buttons, never from a key', () => {
    const decide = vi.fn()
    const tree = nodes(HudBubble({ hud: confirm, point: { x: 100, y: 100 }, box, view, decide }))
    expect(tree.filter(node => Object.keys(node.props).some(key => /^on(Key|Focus|Blur)/.test(key)))).toEqual([])
    const buttons = tree.filter(node => node.type === 'button')
    expect(buttons.map(button => button.props['data-testid'])).toEqual(['hud-cancel', 'hud-allow'])
    ;(buttons[1]!.props['onClick'] as () => void)()
    ;(buttons[0]!.props['onClick'] as () => void)()
    expect(decide.mock.calls).toEqual([['approve'], ['decline']])
  })
})
