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

const opened = { role: 'user' as const, text: '지난달 택배비 영수증 합쳐서 얼마였는지 봐 줘', attachments: ['0f8fad5b-d9cb-469f-a165-70867728950e-택배.pdf'] }
const broke = { role: 'assistant' as const, text: 'socket hang up', error: true }
const shapes: Record<string, Messages> = {
  'right after my message': [],
  'after one interim line': [{ role: 'assistant', text: '영수증부터 열어 볼게요.', progress: true }],
  'after several interim lines and an answer': [{ role: 'assistant', text: '영수증부터 열어 볼게요.', progress: true }, { role: 'assistant', text: '세 장 중 두 장 읽었어요.', progress: true }, { role: 'assistant', text: '두 장 합계는 8,400원이에요.' }],
  'after a tool step': [{ role: 'assistant', text: '', work: ['read: 택배.pdf'] }, { role: 'assistant', text: '파일 여는 중이에요.', progress: true, work: ['read: 택배.pdf'] }],
  'after a called-in teammate': [{ role: 'assistant', text: '하람한테 물어볼게요.', progress: true }, { role: 'assistant', text: '세 번째 장은 흐려서 못 읽었어요.', by: { id: 'bot-2', name: '하람' } }],
  'after something I added mid-work': [{ role: 'assistant', text: '영수증부터 열어 볼게요.', progress: true }, { role: 'user', text: '반품비는 빼고요', aside: true }, { role: 'assistant', text: '반품비는 뺄게요.', progress: true }],
}

it.each(Object.entries(shapes))('a turn that failed %s offers sending my message again, live and after the room is read again', async (_shape, between) => {
  const earlier: Messages = [{ role: 'user', text: '안녕하세요' }, { role: 'assistant', text: '안녕하세요, 나래예요.' }]
  const turns = [...earlier, opened, ...between, broke]
  expect(count(draw(turns), 'data-testid="bubble-resend"')).toBe(1)
  expect(draw(turns, true)).not.toContain('bubble-resend')
  const api = { onEvent: () => () => undefined, chatSend: vi.fn(async () => undefined) }
  const store = createBotThreads()
  store.load('bot-1', turns)
  expect(count(draw(store.thread('bot-1').messages), 'data-testid="bubble-resend"')).toBe(1)
  await resendFailed(api, store, 'bot-1')
  await resendFailed(api, store, 'bot-1')
  expect(api.chatSend).toHaveBeenCalledTimes(1)
  expect((api.chatSend.mock.calls[0] as unknown as [{ message: string; attachments: string[] }])[0]).toMatchObject({ message: expect.stringContaining(opened.text), attachments: opened.attachments })
  const after = store.thread('bot-1').messages
  expect(after.filter(message => message.role === 'user').map(message => message.text.includes(opened.text))).toEqual([false, true])
  expect(after.some(message => message.error)).toBe(false)
})

it('a failure with nothing of mine above it offers no way to send again', () => {
  expect(draw([{ role: 'assistant', text: '안녕하세요, 나래예요.' }, broke])).not.toContain('bubble-resend')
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
