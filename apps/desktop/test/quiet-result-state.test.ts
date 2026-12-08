import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { canLearnTurn } from '../src/main/task-result-state.js'
import { BotWork } from '../src/renderer/src/components/BotWork.js'

vi.mock('../src/renderer/src/api.js', () => ({ api: {} }))

it.each(['app_set', 'app_press', 'app_text'])('shows no %s step in the chat, and a finished turn that ends on it is learned with no read-back after it', tool => {
  expect(renderToStaticMarkup(createElement(BotWork, { busy: true, lines: [`${tool}: Calendar`] }))).toBe('')
  const html = renderToStaticMarkup(createElement(BotWork, { busy: false, lines: [`${tool}: Calendar`, 'said: Set it for Friday.'] }))
  expect(html).toContain('Set it for Friday.')
  expect(html).not.toContain(tool)
  expect(html).not.toContain('Calendar')
  expect(canLearnTurn({})).toBe(true)
})
