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

it('sending again sends the same words and the same files once as a new turn, and the failed turn stays above it', async () => {
  const listeners = new Set<(event: EngramEvent) => void>()
  const api = { onEvent: (listener: (event: EngramEvent) => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }, chatSend: vi.fn(async () => undefined) }
  const store = createBotThreads()
  const file = { id: '0f8fad5b-d9cb-469f-a165-70867728950e-영수증.pdf', name: '영수증.pdf', size: 12 }
  await sendBotMessage(api, store, 'bot-1', '이 영수증 금액 알려줘', [file])
  store.fail('bot-1', 'socket hang up')
  const before = store.thread('bot-1').messages
  expect(before.at(-1)).toMatchObject({ error: true })
  await resendFailed(api, store, 'bot-1')
  expect(api.chatSend).toHaveBeenCalledTimes(2)
  const [first, second] = api.chatSend.mock.calls.map(call => (call as unknown as [{ message: string; attachments: string[] }])[0])
  expect(second!.message).toBe(first!.message)
  expect(second!.attachments).toEqual([file.id])
  expect(store.thread('bot-1').messages.slice(0, before.length)).toEqual(before)
  await resendFailed(api, store, 'bot-1')
  expect(api.chatSend).toHaveBeenCalledTimes(2)
})

const FILE = '0f8fad5b-d9cb-469f-a165-70867728950e-택배.pdf', LATER = '1c9e6679-7425-40de-944b-e07fc1f90ae7-반품.pdf'
const opened = { role: 'user' as const, text: '지난달 택배비 영수증 합쳐서 얼마였는지 봐 줘\n\nAttached: 택배.pdf', attachments: [FILE] }
const broke = { role: 'assistant' as const, text: 'socket hang up', error: true }
const added = { role: 'user' as const, text: '반품비는 빼고요', aside: true }
const withFile = { role: 'user' as const, text: '이 반품 영수증도 같이 봐 줘\n\nAttached: 반품.pdf', attachments: [LATER] }
const shapes: Record<string, { between: Messages; asks: Messages; live?: boolean }> = {
  'right after my message': { between: [], asks: [opened] },
  'after one interim line': { between: [{ role: 'assistant', text: '영수증부터 열어 볼게요.', progress: true }], asks: [opened] },
  'after several interim lines and an answer': { between: [{ role: 'assistant', text: '영수증부터 열어 볼게요.', progress: true }, { role: 'assistant', text: '세 장 중 두 장 읽었어요.', progress: true }, { role: 'assistant', text: '두 장 합계는 8,400원이에요.' }], asks: [opened] },
  'after a tool step': { between: [{ role: 'assistant', text: '', work: ['read: 택배.pdf'] }, { role: 'assistant', text: '파일 여는 중이에요.', progress: true, work: ['read: 택배.pdf'] }], asks: [opened] },
  'after a called-in teammate': { between: [{ role: 'assistant', text: '하람한테 물어볼게요.', progress: true }, { role: 'assistant', text: '세 번째 장은 흐려서 못 읽었어요.', by: { id: 'bot-2', name: '하람' } }], asks: [opened] },
  'after something I added mid-work': { between: [{ role: 'assistant', text: '영수증부터 열어 볼게요.', progress: true }, added, { role: 'assistant', text: '반품비는 뺄게요.', progress: true }], asks: [opened, added] },
  'after two things I added mid-work': { between: [added, { role: 'assistant', text: '반품비는 뺄게요.', progress: true }, { role: 'user', text: '합계는 원 단위로요', aside: true }], asks: [opened, added, { role: 'user', text: '합계는 원 단위로요' }] },
  'after a mid-work question that was answered at once': { between: [{ role: 'user', text: '우체국은 몇 시에 닫죠', aside: true }, { role: 'assistant', text: '여섯 시에 닫아요.', aside: true }, added], asks: [opened, added] },
  'after a file I added mid-work that was still waiting': { between: [{ role: 'assistant', text: '영수증부터 열어 볼게요.', progress: true }, withFile], asks: [opened, withFile], live: true },
}
const cases = Object.entries(shapes).flatMap(([shape, one]) => [[shape, 'live', one] as const, ...(one.live ? [] : [[shape, 'read again', one] as const])])

it.each(cases)('a turn that failed %s (%s): sending again removes no row and sends each thing I said that got no answer once, in order', async (_shape, how, { between, asks }) => {
  const earlier: Messages = [{ role: 'user', text: '안녕하세요' }, { role: 'assistant', text: '안녕하세요, 나래예요.' }]
  const turns = [...earlier, opened, ...between, broke]
  const api = { onEvent: () => () => undefined, chatSend: vi.fn(async () => undefined) }
  const store = createBotThreads()
  if (how === 'live') for (const turn of turns) store.append('bot-1', turn)
  else store.load('bot-1', turns.map((turn, at) => ({ ...turn, at: new Date(Date.UTC(2026, 2, 4, 1, 0, at)).toISOString() })))
  const before = store.thread('bot-1').messages
  expect(count(draw(before), 'data-testid="bubble-resend"')).toBe(1)
  expect(draw(before, true)).not.toContain('bubble-resend')
  await resendFailed(api, store, 'bot-1')
  await resendFailed(api, store, 'bot-1')
  const after = store.thread('bot-1').messages
  expect(after.slice(0, before.length)).toEqual(before)
  expect(after.length).toBeGreaterThan(before.length)
  expect(api.chatSend).toHaveBeenCalledTimes(1)
  const sent = (api.chatSend.mock.calls[0] as unknown as [{ message: string; attachments: string[] }])[0]
  const words = asks.map(ask => ask.text.split('\n\nAttached: ')[0]!)
  expect(sent.message.split('\n\n').slice(0, words.length)).toEqual(words)
  expect(sent.attachments).toEqual(asks.flatMap(ask => ask.attachments ?? []))
  for (const said of turns.filter(turn => turn.role === 'user').map(turn => turn.text.split('\n\nAttached: ')[0]!)) expect(count(sent.message, said)).toBe(words.includes(said) ? 1 : 0)
  const html = draw(after)
  expect(html).not.toContain('bubble-resend')
  expect(count(html, 'bubble-failed past')).toBe(1)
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
