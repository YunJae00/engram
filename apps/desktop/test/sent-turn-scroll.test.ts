import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: () => () => undefined, roomJobs: async () => ({ jobs: [] }) } }))
import { BotMessages } from '../src/renderer/src/components/BotMessages.js'
import type { BotMessage } from '../src/renderer/src/lib/botThreads.js'

it('a request in the receiving room is one log line with the request under it, with no link or button that opens another room', () => {
  const request: BotMessage = { role: 'user', text: '다락방 전구 규격 알아봐 줘', at: '2026-12-12T00:00:00.000Z', by: { id: 'b-fern', name: '고사리' }, job: 'j7', part: 'p2', key: 'brief:j7:p2' }
  const html = renderToStaticMarkup(createElement(BotMessages, { scope: 'b-moss', messages: [request], busy: false, workLines: [], jobs: { jobs: [{ id: 'j7', parts: [{ id: 'p2', brief: request.text, receiver: { id: 'b-moss', name: '이끼' }, state: 'running' }] }] } }))
  expect(html.match(/data-testid="request-line"/g)).toHaveLength(1)
  expect(html).toContain('data-turn="brief:j7:p2"')
  expect(html).not.toContain('aria-expanded')
  expect(html).toContain('<span class="request-from">고사리가 맡긴 일</span>')
  expect(html).toContain('<div class="sent-brief" data-testid="request-brief"><p>다락방 전구 규격 알아봐 줘</p></div>')
  expect(html).not.toMatch(/<a |href=|data-motion="aimed"|bubble-msg/)
  expect(html.match(/<button/g)).toBeNull()
})
