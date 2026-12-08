import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: () => () => undefined, roomsList: async () => ({ people: [], chats: [] }), botsList: async () => [], botTranscript: async () => [], tasksList: async () => [], chatActive: async () => [] } }))
vi.mock('../src/renderer/src/components/usePreviewFrames.js', () => ({ usePreviewFrames: () => [] }))
vi.mock('../src/renderer/src/components/PreviewDeck.js', () => ({ PreviewDeck: () => null }))
vi.mock('../src/renderer/src/lib/useCompactBrowser.js', () => ({ useCompactBrowser: () => ({ compact: false }) }))
vi.mock('../src/renderer/src/components/ThreadAsks.js', () => ({ ThreadAsks: () => null }))
vi.mock('../src/renderer/src/components/PermissionCard.js', () => ({ PermissionCard: () => null }))
vi.mock('../src/renderer/src/components/BotComposer.js', async () => { const react = await import('react'); return { BotComposer: ({ botId }: { botId: string }) => react.createElement('div', { 'data-testid': 'bots-input', 'data-room': botId }) } })
vi.mock('../src/renderer/src/components/BotSurface.js', () => ({ BotSurface: () => null }))
const { RoomView } = await import('../src/renderer/src/views/RoomView.js')
const { BotMessages } = await import('../src/renderer/src/components/BotMessages.js')
const { botThreads } = await import('../src/renderer/src/lib/botThreadsLive.js')

const at = (h: number, m: number, s = 0) => new Date(2026, 11, 8, h, m, s).toISOString()
const self = { id: 'bot-lead', name: '지우' }
const render = (messages: Parameters<typeof BotMessages>[0]['messages'], typing = false) => renderToStaticMarkup(createElement(BotMessages, { messages, self, busy: typing, typing, workLines: [], keptWork: [] }))

it('an incoming run shows the sender\'s avatar and name once, each bubble, and the time beside the last bubble of each minute', () => {
  const html = render([
    { role: 'user', text: '강릉 바다 물때 봐줘', at: at(9, 0) },
    { role: 'assistant', text: '지금 확인할게요.', at: at(9, 0, 5) },
    { role: 'assistant', text: '부산은 맑아요.', at: at(9, 0, 30) },
    { role: 'assistant', text: '내일은 비가 와요.', at: at(9, 2) },
    { role: 'assistant', text: '서연이 정리해 왔어요.', at: at(9, 2, 10), by: { id: 'bot-mate', name: '서연' } },
  ])
  expect(html.match(/class="bubble-turn mine"/g)).toHaveLength(1)
  expect(html.match(/class="bubble-turn theirs/g)).toHaveLength(4)
  const speakers = [...html.matchAll(/data-testid="bubble-speaker">.*?<span>([^<]+)<\/span>/g)].map(match => match[1])
  expect(speakers).toEqual(['지우', '서연'])
  expect(html.match(/data-testid="bubble-time"/g)).toHaveLength(4)
  for (const text of ['지금 확인할게요.', '부산은 맑아요.', '내일은 비가 와요.']) expect(html).toContain(text)
  expect(html.indexOf('부산은 맑아요.')).toBeLessThan(html.indexOf('data-testid="bubble-time"', html.indexOf('지금 확인할게요.')))
})

it('the typing bubble shows while a reply is being made with no text yet and is gone once the first words arrive', async () => {
  const room = 'bot-typing'
  botThreads.begin(room, '다음 주 서울 행사 정리해줘')
  const waiting = renderToStaticMarkup(createElement(RoomView, { room }))
  expect(waiting).toContain('data-testid="bots-typing"')
  expect(waiting).toContain('data-testid="room-status"')
  botThreads.handleEvent({ type: 'chat:token', channel: `bot-${room}`, text: '네, 정리할게요.' })
  await vi.waitFor(() => expect(botThreads.thread(room).messages.at(-1)?.text).toBe('네, 정리할게요.'))
  const writing = renderToStaticMarkup(createElement(RoomView, { room }))
  expect(writing).toMatch(/class="bubble-turn theirs live/)
  expect(writing).not.toContain('data-testid="bots-typing"')
})

it('my own bot\'s room holds its header, one thread and the input, and no list, sidebar or second chat', () => {
  const html = renderToStaticMarkup(createElement(RoomView, { room: 'bot-plain' }))
  expect(html).toContain('data-testid="room-view"')
  expect(html).toContain('data-testid="room-head"')
  expect(html.match(/data-testid="bots-thread"/g)).toHaveLength(1)
  expect(html).toContain('data-room="bot-plain"')
  expect(html.match(/data-testid="bots-input"/g)).toHaveLength(1)
  for (const absent of ['list-window', 'list-row', 'app-sidebar', 'topbar', 'room-thread']) expect(html).not.toContain(absent)
})

it('an old question row reads as its question with its choices, in the room and in the list row, and the stored file is left as it was', async () => {
  const { mkdtemp, readFile } = await import('node:fs/promises')
  const { resolve } = await import('node:path')
  const { appendBotTurn, createBot, initVault, readBotTranscript, formatAsk } = await import('core')
  const { readList, roomSeen } = await import('../src/main/rooms.js')
  const paths = await initVault(await mkdtemp(resolve('tmp/room-ask-')), { git: false })
  const bot = await createBot(paths, { name: '모아' })
  await appendBotTurn(paths, bot.id, { role: 'user', text: '베란다 화분 정리하자', at: at(8, 0) })
  await appendBotTurn(paths, bot.id, { role: 'assistant', text: formatAsk('어느 쪽부터 할까요?', ['다육이 선반', '허브 상자']), at: at(8, 1) })
  const file = resolve(paths.cache, 'bot-chats', `${bot.id}.jsonl`), before = await readFile(file, 'utf8')
  const row = (await readList(paths, [], [], roomSeen(new Date(at(7, 0))))).people[0]!.rows.find(one => one.room === bot.id)!
  expect(row.line).toBe('어느 쪽부터 할까요?')
  botThreads.load(bot.id, await readBotTranscript(paths, bot.id))
  const html = renderToStaticMarkup(createElement(RoomView, { room: bot.id }))
  expect(html).toContain('어느 쪽부터 할까요?')
  expect([...html.matchAll(/class="reply-chip"[^>]*>([^<]+)</g)].map(match => match[1])).toEqual(['다육이 선반', '허브 상자'])
  expect(html).not.toMatch(/ASK:|&quot;question&quot;/)
  expect(await readFile(file, 'utf8')).toBe(before)
})

it('an old answer with a suggestion block reads as the answer alone, with no choices under it, in the room and in the list row', async () => {
  const { mkdtemp } = await import('node:fs/promises')
  const { resolve } = await import('node:path')
  const { appendBotTurn, createBot, initVault, readBotTranscript } = await import('core')
  const { readList, roomSeen } = await import('../src/main/rooms.js')
  const paths = await initVault(await mkdtemp(resolve('tmp/room-replies-')), { git: false })
  const bot = await createBot(paths, { name: '누리' })
  await appendBotTurn(paths, bot.id, { role: 'user', text: '자전거 체인 기름 얼마나 자주 칠해?', at: at(9, 0) })
  await appendBotTurn(paths, bot.id, { role: 'assistant', text: '300km마다 한 번이면 충분해요.\n\n```replies\n비 온 뒤에는?\n추천 오일 알려줘\n```', at: at(9, 1) })
  const row = (await readList(paths, [], [], roomSeen(new Date(at(8, 0))))).people[0]!.rows.find(one => one.room === bot.id)!
  expect(row.line).toBe('300km마다 한 번이면 충분해요.')
  botThreads.load(bot.id, await readBotTranscript(paths, bot.id))
  const html = renderToStaticMarkup(createElement(RoomView, { room: bot.id }))
  expect(html).toContain('300km마다 한 번이면 충분해요.')
  expect(html).not.toContain('reply-chip')
  expect(html).not.toMatch(/replies|비 온 뒤에는|추천 오일/)
})
