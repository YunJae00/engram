import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { PaneGrip } from '../src/renderer/src/components/PaneGrip.js'
import { PANEL } from '../src/renderer/src/components/WorkPanel.js'
import { draggedWidth, keyedWidth } from '../src/renderer/src/lib/paneWidth.js'

vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: () => () => undefined } }))

const span = { least: 200, start: 300, most: 400 }

it('an edge follows the pointer: a pane on the left grows to the right, one on the right grows to the left, and neither leaves its limits', () => {
  expect(draggedWidth(300, 40, 'left', span)).toBe(340)
  expect(draggedWidth(300, 40, 'right', span)).toBe(260)
  expect(draggedWidth(300, 900, 'left', span)).toBe(400)
  expect(draggedWidth(300, 900, 'right', span)).toBe(200)
})

it('the arrow keys move the edge the way they point, Home and End go to the limits, and any other key is left alone', () => {
  expect(keyedWidth('ArrowRight', 300, 'left', span)).toBe(316)
  expect(keyedWidth('ArrowRight', 300, 'right', span)).toBe(284)
  expect(keyedWidth('ArrowLeft', 300, 'right', span)).toBe(316)
  expect(keyedWidth('ArrowLeft', 205, 'left', span)).toBe(200)
  expect(keyedWidth('Home', 300, 'left', span)).toBe(200)
  expect(keyedWidth('End', 300, 'right', span)).toBe(400)
  expect(keyedWidth('Tab', 300, 'left', span)).toBeNull()
})

it('the edge can be reached by keyboard and says how wide the pane is', () => {
  const html = renderToStaticMarkup(createElement(PaneGrip, { side: 'left', width: 310, span, onWidth: () => undefined }))
  for (const part of ['role="separator"', 'tabindex="0"', 'aria-label="', 'aria-valuenow="310"', 'aria-valuemin="200"', 'aria-valuemax="400"']) expect(html).toContain(part)
})

it('the work panel starts at the width of its token', () => {
  expect(readFileSync(new URL('../src/renderer/src/tokens.css', import.meta.url), 'utf8')).toContain(`--panel-width: ${PANEL.start}px;`)
})
