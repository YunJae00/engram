import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import type { EngramEvent } from '../src/shared/types.js'

vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: () => () => undefined } }))
const { createBotThreads } = await import('../src/renderer/src/lib/botThreads.js')
const { resendFailed, sendBotMessage } = await import('../src/renderer/src/lib/attachments.js')
const { BotMessages } = await import('../src/renderer/src/components/BotMessages.js')
const { chatTrouble } = await import('../src/renderer/src/lib/connectionStatus.js')

type Messages = Parameters<typeof BotMessages>[0]['messages']
const draw = (messages: Messages, busy = false) => renderToStaticMarkup(createElement(BotMessages, { messages, self: { id: 'bot-1', name: '나래' }, busy, workLines: [], keptWork: [], onResend: () => undefined }))
const count = (html: string, needle: string) => html.split(needle).length - 1

it('a turn that failed is one line under my message with one way to send it again, and no avatar, card or banner', () => {
  const html = draw([{ role: 'user', text: '어제 회의 메모 묶어 줘' }, { role: 'assistant', text: 'socket hang up', error: true }])
  expect(count(html, 'data-testid="bubble-failed"')).toBe(1)
  expect(count(html, 'data-testid="bubble-resend"')).toBe(1)
  expect(html).not.toContain('bubble-speaker')
  expect(html).not.toContain('bubble-msg assistant')
  expect(html).not.toContain('socket hang up')
})

it('the way to send again is offered only for the last turn, and never while work runs or after an answer came', () => {
  const failed = { role: 'assistant' as const, text: 'x', error: true }
  expect(draw([{ role: 'user', text: '하나' }, failed, { role: 'user', text: '둘' }, { role: 'assistant', text: '둘은 이래요.' }])).not.toContain('bubble-resend')
  expect(draw([{ role: 'user', text: '하나' }, failed], true)).not.toContain('bubble-resend')
  expect(draw([{ role: 'user', text: '하나' }, { role: 'assistant', text: '하나는 이래요.' }])).not.toContain('bubble-failed')
})

it('sending again sends the same words and the same files once, and the failed pair leaves the thread', async () => {
  const listeners = new Set<(event: EngramEvent) => void>()
  const api = { onEvent: (listener: (event: EngramEvent) => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }, chatSend: vi.fn(async () => undefined) }
  const store = createBotThreads()
  const file = { id: '0f8fad5b-d9cb-469f-a165-70867728950e-영수증.pdf', name: '영수증.pdf', size: 12 }
  await sendBotMessage(api, store, 'bot-1', '이 영수증 금액 알려줘', [file])
  store.fail('bot-1', 'socket hang up')
  expect(store.thread('bot-1').messages.at(-1)).toMatchObject({ error: true })
  await resendFailed(api, store, 'bot-1')
  expect(api.chatSend).toHaveBeenCalledTimes(2)
  const [first, second] = api.chatSend.mock.calls.map(call => (call as unknown as [{ message: string; attachments: string[] }])[0])
  expect(second!.message).toBe(first!.message)
  expect(second!.attachments).toEqual([file.id])
  expect(store.thread('bot-1').messages.filter(message => message.role === 'user')).toHaveLength(1)
  expect(store.thread('bot-1').messages.some(message => message.error)).toBe(false)
  await resendFailed(api, store, 'bot-1')
  expect(api.chatSend).toHaveBeenCalledTimes(2)
})

it('the composer says sign in or check the connection only when no AI can answer, from the health the list banner reads', () => {
  const ok = { installed: true, loggedIn: true }
  expect(chatTrouble([ok], true)).toBeNull()
  expect(chatTrouble([], true)).toBeNull()
  expect(chatTrouble([{ installed: true, loggedIn: false }], false)).toBeNull()
  expect(chatTrouble([{ installed: true, loggedIn: false }], true)).toBe('signIn')
  expect(chatTrouble([{ installed: false, loggedIn: false }], true)).toBe('signIn')
  expect(chatTrouble([{ ...ok, healthy: false, healthReason: 'auth' }], true)).toBe('signIn')
  expect(chatTrouble([{ installed: true, loggedIn: false }, ok], true)).toBeNull()
  expect(chatTrouble([{ installed: true, loggedIn: false, conclusive: false }], true)).toBeNull()
  expect(chatTrouble([{ ...ok, healthy: false, healthReason: 'network' }], true)).toBe('offline')
  expect(chatTrouble([{ ...ok, healthy: false, healthReason: 'outage' }], true)).toBeNull()
})
