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
const draw = (messages: Messages, busy = false) => renderToStaticMarkup(createElement(BotMessages, { messages, self: { id: 'bot-1', name: '나래' }, busy, workLines: [], onResend: () => undefined }))
const count = (html: string, needle: string) => html.split(needle).length - 1

it('a turn that failed is still that bot\'s turn: its face and name open the run, then one line with one way to send it again, and no card or banner', () => {
  const html = draw([{ role: 'user', text: '어제 회의 메모 묶어 줘' }, { role: 'assistant', text: 'socket hang up', error: true }])
  expect(count(html, 'data-testid="bubble-failed"')).toBe(1)
  expect(count(html, 'data-testid="bubble-resend"')).toBe(1)
  expect([...html.matchAll(/data-testid="bubble-speaker">.*?<span>([^<]+)<\/span>/g)].map(match => match[1])).toEqual(['나래'])
  expect(html).not.toContain('bubble-msg assistant')
  expect(html).not.toContain('socket hang up')
})

it('the way to send again is offered on every failed turn of mine, an older one included, and never while work runs', () => {
  const failed = { role: 'assistant' as const, text: 'x', error: true }
  expect(count(draw([{ role: 'user', text: '하나' }, failed, { role: 'user', text: '둘' }, { role: 'assistant', text: '둘은 이래요.' }]), 'data-testid="bubble-resend"')).toBe(1)
  expect(draw([{ role: 'user', text: '하나' }, failed, { role: 'user', text: '하나' }, { role: 'assistant', text: '하나는 이래요.' }])).not.toContain('bubble-resend')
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
type Row = Messages[number]
const T = 't-failed', EARLIER = 't-earlier'
const mine = (text: string, turn?: string, more: Partial<Row> = {}): Row => ({ role: 'user', text, ...(turn ? { turn } : {}), ...more })
const said = (text: string, more: Partial<Row> = {}): Row => ({ role: 'assistant', text, ...more })
const broken = (turn?: string): Row => ({ role: 'assistant', text: 'socket hang up', error: true, ...(turn ? { turn } : {}) })
const opened = mine('지난달 택배비 영수증 합쳐서 얼마였는지 봐 줘', T, { attachments: [FILE] })
const added = mine('반품비는 빼고요', T, { aside: true })
const withFile = mine('이 반품 영수증도 같이 봐 줘', T, { attachments: [LATER] })
const hello = [mine('안녕하세요', EARLIER), said('안녕하세요, 나래예요.')]
const teammate = { id: 'bot-2', name: '하람' }
const shapes: Record<string, { rows: Messages; asks: Messages; live?: boolean }> = {
  'right after my message': { rows: [...hello, opened, broken(T)], asks: [opened] },
  'after one interim line': { rows: [...hello, opened, said('영수증부터 열어 볼게요.', { progress: true }), broken(T)], asks: [opened] },
  'after several interim lines and an answer': { rows: [...hello, opened, said('영수증부터 열어 볼게요.', { progress: true }), said('세 장 중 두 장 읽었어요.', { progress: true }), said('두 장 합계는 8,400원이에요.'), broken(T)], asks: [opened] },
  'after a tool step': { rows: [...hello, opened, said('', { work: ['read: 택배.pdf'] }), said('파일 여는 중이에요.', { progress: true, work: ['read: 택배.pdf'] }), broken(T)], asks: [opened] },
  'after a called-in teammate': { rows: [...hello, opened, said('하람한테 물어볼게요.', { progress: true }), said('세 번째 장은 흐려서 못 읽었어요.', { by: teammate }), broken(T)], asks: [opened] },
  'after something I added mid-work': { rows: [...hello, opened, said('영수증부터 열어 볼게요.', { progress: true }), added, said('반품비는 뺄게요.', { progress: true }), broken(T)], asks: [opened, added] },
  'after two things I added mid-work': { rows: [...hello, opened, added, said('반품비는 뺄게요.', { progress: true }), mine('합계는 원 단위로요', T, { aside: true }), broken(T)], asks: [opened, added, mine('합계는 원 단위로요')] },
  'after a file I added mid-work that was still waiting': { rows: [...hello, opened, said('영수증부터 열어 볼게요.', { progress: true }), withFile, broken(T)], asks: [opened, withFile], live: true },
  'after an earlier turn a teammate answered': { rows: [mine('하람아 지난주 회의록 찾아 줘', EARLIER), said('회의록 찾았어요.', { by: teammate }), said('하람이 찾아 준 거 정리했어요.', { by: teammate }), opened, broken(T)], asks: [opened] },
  'after an earlier turn a called-in teammate answered with captions between': { rows: [mine('@하람 요약해 줘', EARLIER), said('잠깐 볼게요.', { progress: true, by: teammate }), said('요약은 세 줄이에요.', { by: teammate }), mine('반품 기한은 언제까지죠', EARLIER, { aside: true }), opened, said('영수증부터 열어 볼게요.', { progress: true }), broken(T)], asks: [opened] },
  'twice in a row, the second time on my sending again': { rows: [...hello, mine('택배비 봐 줘', EARLIER), broken(EARLIER), opened, added, broken(T)], asks: [opened, added] },
  'three times in a row with no answer between': { rows: [mine('하나', 't-1'), broken('t-1'), mine('둘', 't-2'), broken('t-2'), opened, broken(T)], asks: [opened] },
  'on rows stored before turns were recorded, right after my message': { rows: [mine('안녕하세요'), said('안녕하세요, 나래예요.', { by: teammate }), mine('택배비 봐 줘'), broken()], asks: [mine('택배비 봐 줘')] },
}
const cases = Object.entries(shapes).flatMap(([shape, one]) => [[shape, 'live', one] as const, ...(one.live ? [] : [[shape, 'read again', one] as const])])

it.each(cases)('a turn that failed %s (%s): sending again removes no row and sends each thing I said in that turn once, in order', async (_shape, how, { rows, asks }) => {
  const api = { onEvent: () => () => undefined, chatSend: vi.fn(async () => undefined) }
  const store = createBotThreads()
  if (how === 'live') for (const row of rows) store.put('bot-1', row)
  else store.load('bot-1', rows.map((row, at) => ({ ...row, at: new Date(Date.UTC(2026, 2, 4, 1, 0, at)).toISOString() })))
  const before = store.thread('bot-1').messages, failures = rows.filter(row => row.error).length
  expect(count(draw(before), 'data-testid="bubble-resend"')).toBe(failures)
  expect(draw(before, true)).not.toContain('bubble-resend')
  await resendFailed(api, store, 'bot-1')
  await resendFailed(api, store, 'bot-1')
  const after = store.thread('bot-1').messages
  expect(after.slice(0, before.length)).toEqual(before)
  expect(after.length).toBeGreaterThan(before.length)
  expect(api.chatSend).toHaveBeenCalledTimes(1)
  const sent = (api.chatSend.mock.calls[0] as unknown as [{ message: string; attachments: string[] }])[0]
  expect(sent.message.split('\n\n')).toEqual(asks.map(ask => ask.text))
  expect(sent.attachments).toEqual(asks.flatMap(ask => ask.attachments ?? []))
  const html = draw(after)
  expect(count(html, 'data-testid="bubble-resend"')).toBe(failures - 1)
  expect(count(html, 'bubble-failed past')).toBe(failures)
})

it('an older failed turn says why from its stored kind and is sent again from its own line, once', async () => {
  const api = { onEvent: () => () => undefined, chatSend: vi.fn(async () => undefined) }
  const store = createBotThreads()
  const rows: Messages = [mine('옥상 텃밭 물주기 순서 알려줘', 't-a'), { ...broken('t-a'), errorKind: 'rate' }, mine('화분 분갈이는 언제 해요', 't-b'), { ...broken('t-b'), errorKind: 'network' }, mine('모종 값은 얼마쯤이에요', 't-c'), said('한 판에 만 원쯤이에요.')]
  store.load('bot-1', rows.map((row, at) => ({ ...row, at: new Date(Date.UTC(2026, 4, 9, 2, 0, at)).toISOString() })))
  const before = store.thread('bot-1').messages
  const lines = (html: string) => [...html.matchAll(/class="answer-error[^"]*"[^>]*><p>([^<]*)</g)].map(match => match[1])
  expect(lines(draw(before))).toEqual(['AI 사용 한도에 걸렸어요.', '인터넷에 연결되지 않았어요.'])
  expect(draw(before)).not.toContain('socket hang up')
  expect(count(draw(before), 'data-testid="bubble-resend"')).toBe(2)
  await resendFailed(api, store, 'bot-1', before[1])
  expect(api.chatSend).toHaveBeenCalledTimes(1)
  expect((api.chatSend.mock.calls[0] as unknown as [{ message: string }])[0].message).toBe('옥상 텃밭 물주기 순서 알려줘')
  const after = store.thread('bot-1').messages
  expect(after.slice(0, before.length)).toEqual(before)
  expect(count(draw(after), 'data-testid="bubble-resend"')).toBe(1)
  expect(lines(draw([mine('장화는 어디 뒀죠'), { ...broken(), errorKind: 'crash' }]))).toEqual(['문제가 생겨서 이번 건 끝내지 못했어요. 한 번 더 말씀해 주시면 다시 해볼게요.'])
})

it.each([
  ['something I added mid-work', [mine('택배비 봐 줘'), mine('반품비는 빼고요', undefined, { aside: true }), broken()]],
  ['an interim line', [mine('택배비 봐 줘'), said('영수증부터 열어 볼게요.', { progress: true }), broken()]],
  ['a teammate answer', [mine('택배비 봐 줘'), said('세 번째 장은 흐려요.', { by: teammate }), broken()]],
])('a failure stored before turns were recorded with %s above it offers no way to send again and carries nothing', (_shape, rows) => {
  const store = createBotThreads()
  store.load('bot-1', rows.map((row, at) => ({ ...row, at: new Date(Date.UTC(2026, 2, 4, 1, 0, at)).toISOString() })))
  expect(store.failedAsks('bot-1')).toEqual([])
  expect(draw(store.thread('bot-1').messages)).not.toContain('bubble-resend')
})

it('the turn a message opened or joined is recorded as it is sent, so a later failure carries exactly that turn', async () => {
  const listeners = new Set<(event: EngramEvent) => void>()
  const api = { onEvent: (listener: (event: EngramEvent) => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }, chatSend: vi.fn(async () => undefined), chatSay: vi.fn(async () => ({ ok: true })) }
  const store = createBotThreads()
  const channel = 'bot-bot-1'
  await sendBotMessage(api, store, 'bot-1', '회의실 예약 현황 봐 줘')
  store.handleEvent({ type: 'chat:done', channel, text: '세 개 비어 있어요.' })
  store.handleEvent({ type: 'chat:done', channel: 'bot-bot-2', text: 'x', by: teammate })
  void sendBotMessage(api, store, 'bot-1', '이번 주 출장비 합계 알려줘')
  await sendBotMessage(api, store, 'bot-1', '교통비만요')
  store.handleEvent({ type: 'chat:error', channel, message: 'socket hang up' })
  const first = store.thread('bot-1').messages
  expect(store.failedAsks('bot-1').map(ask => ask.text)).toEqual(['이번 주 출장비 합계 알려줘', '교통비만요'])
  await resendFailed(api, store, 'bot-1')
  store.handleEvent({ type: 'chat:error', channel, message: 'socket hang up' })
  expect(store.thread('bot-1').messages.slice(0, first.length)).toEqual(first)
  expect(store.failedAsks('bot-1').map(ask => ask.text)).toEqual(['이번 주 출장비 합계 알려줘\n\n교통비만요'])
  const turns = api.chatSend.mock.calls.map(call => (call as unknown as [{ turn?: string }])[0].turn)
  expect(new Set(turns).size).toBe(3)
  expect(turns.every(Boolean)).toBe(true)
})

it('a failure with nothing of mine above it offers no way to send again', () => {
  expect(draw([{ role: 'assistant', text: '안녕하세요, 나래예요.' }, broken()])).not.toContain('bubble-resend')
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
  expect(chatTrouble([{ ...ok, healthy: false, healthReason: 'network' }, ok], true)).toBeNull()
  expect(chatTrouble([{ ...ok, healthy: false, healthReason: 'network' }, { ...ok, healthy: false, healthReason: 'network' }], true)).toBe('offline')
  expect(chatTrouble([{ ...ok, healthy: false, healthReason: 'outage' }], true)).toBeNull()
})

it('in a group a failed turn carries the member\'s own name, and the next member\'s run starts under its own', () => {
  const html = renderToStaticMarkup(createElement(BotMessages, { messages: [
    { role: 'user', text: '토요일 산책 코스 하나씩 골라 봐' },
    { role: 'assistant', text: '한강 쪽이 좋겠어요.', by: { id: 'bot-a', name: '하윤' } },
    { role: 'assistant', text: 'socket hang up', error: true, by: { id: 'bot-b', name: '도담' } },
    { role: 'assistant', text: '북악 스카이웨이도 괜찮아요.', by: { id: 'bot-c', name: '이솔' } },
  ], busy: false, workLines: [] }))
  expect([...html.matchAll(/data-testid="bubble-speaker">.*?<span>([^<]+)<\/span>/g)].map(match => match[1])).toEqual(['하윤', '도담', '이솔'])
  const failedTurn = html.split('<div class="bubble-turn theirs').find(turn => turn.includes('bubble-failed'))!
  expect(failedTurn).toContain('<span>도담</span>')
})
