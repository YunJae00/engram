import { expect, it, vi } from 'vitest'

vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: () => () => undefined } }))
const { createBotThreads } = await import('../src/renderer/src/lib/botThreads.js')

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
