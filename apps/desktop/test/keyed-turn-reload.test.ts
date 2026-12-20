import { expect, it, vi } from 'vitest'

vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: () => () => undefined } }))
const { createBotThreads } = await import('../src/renderer/src/lib/botThreads.js')
const { botChannel, place } = await import('../src/shared/place.js')

const at = (n: number) => new Date(Date.UTC(2026, 4, 2, 9, 0, n)).toISOString()
const mark = (job: string, when: number) => ({ role: 'assistant' as const, text: '', at: at(when), key: `sent:${job}:b2`, sent: { job, parts: ['p1'], state: 'running' as const, to: { id: 'b2', name: '보람' } } })
const earlier = [
  { role: 'user' as const, text: '꽃집 세 곳 알아봐 달라고 보람한테 전해 줘', at: at(0), turn: 'u1' },
  mark('j1', 1),
  { role: 'assistant' as const, text: '보람한테 넘겼어요.', at: at(2) },
  { role: 'assistant' as const, text: '보람이 세 곳 찾아왔어요.', at: at(3) },
]

it.each([
  ['the next message is still answering', false],
  ['the next message streamed a first line', true],
])('a stored turn that arrived live while %s is drawn once after the room is read again', (_when, streamed) => {
  const store = createBotThreads()
  store.load('lead', earlier)
  store.begin('lead', '보람한테 화분 가게도 두 곳 물어봐 줘')
  if (streamed) store.handleEvent({ type: 'chat:token', channel: 'bot-lead', text: '보람한테 넘길게요.' })
  const live = mark('j2', 5)
  store.put('lead', live)
  const asked = { role: 'user' as const, text: '보람한테 화분 가게도 두 곳 물어봐 줘', at: at(4), turn: store.thread('lead').turn }
  store.load('lead', [...earlier, asked, live])
  store.load('lead', [...earlier, asked, live])
  const keys = store.thread('lead').messages.filter(m => m.key).map(m => m.key)
  expect(keys).toEqual(['sent:j1:b2', 'sent:j2:b2'])
  expect(store.thread('lead').messages.filter(m => m.text === asked.text)).toHaveLength(1)
})

it('a stored row that lands while the turn is live keeps its place when the turn ends, so the row is never drawn again', () => {
  const store = createBotThreads()
  store.load('lead', earlier)
  store.begin('lead', '정원이한테 화분 값 물어봐 줘')
  store.handleEvent({ type: 'chat:first', channel: 'bot-lead', text: '정원이한테 물어볼게요.', id: 't2', key: 'first:t2' })
  store.put('lead', mark('j2', 5))
  const place = () => store.thread('lead').messages.findIndex(m => m.key === 'sent:j2:b2')
  const first = store.thread('lead').messages.findIndex(m => m.key === 'first:t2')
  expect(place()).toBe(first + 1)
  store.handleEvent({ type: 'bot:working', channel: 'bot-lead', working: false })
  expect(place()).toBe(first + 1)
  expect(store.thread('lead').messages.some(m => m.streaming)).toBe(false)
})

it('a member\'s stored first bubble that reaches the room before its first-line event is drawn once, and the member keeps working under it', () => {
  const store = createBotThreads(), at = place('group-q', 'bot-9'), by = { id: 'bot-9', name: '하람' }
  store.handleEvent({ type: 'bot:working', channel: botChannel('group-q'), working: true, guest: true })
  store.handleEvent({ type: 'bot:working', channel: at.channel, working: true })
  store.handleEvent({ type: 'chat:token', channel: at.channel, text: '도서관 휴관일 볼게요.', by })
  store.put('group-q', { role: 'assistant', text: '도서관 휴관일 볼게요.', id: 'f9', key: 'first:f9', by })
  store.handleEvent({ type: 'chat:first', channel: at.channel, text: '도서관 휴관일 볼게요.', id: 'f9', key: 'first:f9', by })
  const rows = () => store.thread('group-q').messages.filter(m => m.by?.id === 'bot-9')
  expect(rows().filter(m => m.text === '도서관 휴관일 볼게요.')).toHaveLength(1)
  expect(rows().at(-1)).toMatchObject({ streaming: true, text: '' })
  store.handleEvent({ type: 'chat:token', channel: at.channel, text: '월요일마다 쉬어요.', by })
  store.put('group-q', { role: 'assistant', text: '월요일마다 쉬어요.', id: 'a9', key: 'answer:a9', by })
  store.handleEvent({ type: 'chat:done', channel: at.channel, text: '월요일마다 쉬어요.', id: 'a9', key: 'answer:a9', by })
  expect(rows().map(m => [m.key, m.text, !!m.streaming])).toEqual([['first:f9', '도서관 휴관일 볼게요.', false], ['answer:a9', '월요일마다 쉬어요.', false]])
})

it('a bot\'s stored first bubble and answer that reach its own room before their events are each drawn once', () => {
  const store = createBotThreads()
  store.load('solo', earlier)
  store.begin('solo', '이번 주 비 오는 날 알려 줘')
  store.handleEvent({ type: 'chat:token', channel: 'bot-solo', text: '날씨 찾아볼게요.' })
  store.put('solo', { role: 'assistant', text: '날씨 찾아볼게요.', id: 's1', key: 'first:s1' })
  store.handleEvent({ type: 'chat:first', channel: 'bot-solo', text: '날씨 찾아볼게요.', id: 's1', key: 'first:s1' })
  store.handleEvent({ type: 'chat:token', channel: 'bot-solo', text: '목요일에 비가 와요.' })
  store.put('solo', { role: 'assistant', text: '목요일에 비가 와요.', id: 's2', key: 'answer:s2' })
  store.handleEvent({ type: 'chat:done', channel: 'bot-solo', text: '목요일에 비가 와요.', id: 's2', key: 'answer:s2' })
  const tail = store.thread('solo').messages.slice(-3).map(m => [m.role, m.text, !!m.streaming])
  expect(tail).toEqual([['user', '이번 주 비 오는 날 알려 줘', false], ['assistant', '날씨 찾아볼게요.', false], ['assistant', '목요일에 비가 와요.', false]])
})
