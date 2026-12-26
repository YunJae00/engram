import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

vi.stubGlobal('localStorage', { getItem: () => null })
vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: () => () => undefined, roomsList: async () => ({ people: [], chats: [] }), botsList: async () => [], botTranscript: async () => [], tasksList: async () => [], chatActive: async () => [] } }))
vi.mock('../src/renderer/src/components/usePreviewFrames.js', () => ({ usePreviewFrames: () => [], usePageShown: () => null }))
vi.mock('../src/renderer/src/lib/useCompactBrowser.js', () => ({ useCompactBrowser: () => ({ compact: false }) }))
vi.mock('../src/renderer/src/components/ThreadAsks.js', () => ({ ThreadAsks: () => null }))
vi.mock('../src/renderer/src/state-slices.js', () => ({ useBotState: () => ({ pressAsks: [], routineSubmit: null }) }))
vi.mock('../src/renderer/src/components/PermissionCard.js', () => ({ PermissionCard: () => null }))
vi.mock('../src/renderer/src/components/BotComposer.js', async () => { const react = await import('react'), { ActivityLine } = await import('../src/renderer/src/components/ActivityLine.js'); return { BotComposer: ({ botId, activity }: { botId: string; activity: Parameters<typeof ActivityLine>[0]['now'] }) => react.createElement('div', { className: 'bots-write', 'data-testid': 'bots-input', 'data-room': botId }, react.createElement(ActivityLine, { now: activity })) } })
vi.mock('../src/renderer/src/components/WebPane.js', () => ({ WebPane: () => null }))
const { RoomView } = await import('../src/renderer/src/views/RoomView.js')
const { BotMessages } = await import('../src/renderer/src/components/BotMessages.js')
const { botThreads } = await import('../src/renderer/src/lib/botThreadsLive.js')

const { createBotThreads } = await import('../src/renderer/src/lib/botThreads.js')
const { roomActivity } = await import('../src/renderer/src/lib/sentTurn.js')
const { threadT } = await import('../src/renderer/src/lib/threadLang.js')

const at = (h: number, m: number, s = 0) => new Date(2026, 11, 8, h, m, s).toISOString()
const self = { id: 'bot-lead', name: '지우' }
type Messages = Parameters<typeof BotMessages>[0]['messages']
const render = (messages: Messages, busy = false) => renderToStaticMarkup(createElement(BotMessages, { messages, self, busy }))
const count = (html: string, needle: string) => html.split(needle).length - 1

it('an incoming run shows the sender\'s avatar and name once, each run shows its time once at its end, and each bubble keeps its exact time as a tooltip', () => {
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
  expect(count(html, 'class="avatar"')).toBe(2)
  expect([...html.matchAll(/data-testid="bubble-stamp"[^>]*>([^<]+)<\/time>/g)].map(match => match[1])).toEqual(['오전 9:00', '오전 9:02', '오전 9:02'])
  const turns = html.split(/<div class="bubble-turn /).slice(1)
  expect(turns.map(turn => turn.includes('bubble-stamp'))).toEqual([true, false, false, true, true])
  expect([...html.matchAll(/class="bubble-msg [^"]*"[^>]*title="([^"]+)" aria-description="\1"/g)]).toHaveLength(5)
  for (const text of ['지금 확인할게요.', '부산은 맑아요.', '내일은 비가 와요.']) expect(html).toContain(text)
})

it('a finished bubble keeps the time of its run while the same bot\'s next turn is still being made, so nothing above that turn moves', () => {
  const earlier = [
    { role: 'user' as const, text: '창고 재고표 다시 맞춰줘', at: at(14, 10) },
    { role: 'assistant' as const, text: '선반 번호부터 볼게요.', at: at(14, 10, 4) },
  ]
  const stamps = (html: string) => html.split(/<div class="bubble-turn /).slice(1).map(turn => turn.includes('bubble-stamp'))
  expect(stamps(render(earlier))).toEqual([true, true])
  for (const making of [{ role: 'assistant' as const, text: '', streaming: true }, { role: 'assistant' as const, text: '3번 선반이', streaming: true, at: at(14, 11) }]) {
    expect(stamps(render([...earlier, making], true))).toEqual([true, true, ...making.text ? [false] : []])
  }
  expect(stamps(render([...earlier, { role: 'assistant', text: '3번 선반이 두 개 모자라요.', at: at(14, 11) }]))).toEqual([true, false, true])
})

it('a day change or a quiet quarter of an hour puts one centred divider before the next message, and a new run starts after it', () => {
  const html = render([
    { role: 'assistant', text: '어제 정리해 둔 표예요.', at: new Date(2026, 11, 7, 23, 58).toISOString() },
    { role: 'assistant', text: '자정이 지나서 새 날짜로 다시 뽑았어요.', at: new Date(2026, 11, 8, 0, 3).toISOString() },
    { role: 'assistant', text: '오전 것도 더했어요.', at: new Date(2026, 11, 8, 0, 9).toISOString() },
    { role: 'assistant', text: '점심 뒤에 한 번 더 볼게요.', at: new Date(2026, 11, 8, 0, 40).toISOString() },
  ])
  expect(count(html, 'class="bubble-time-divider" role="separator"')).toBe(2)
  expect(count(html, 'data-testid="bubble-speaker"')).toBe(3)
})

it('the reply being made is one status line above the input and nothing in the thread, the header says nothing about it, and the words show as they arrive in the thread, ending as one card', async () => {
  const room = 'bot-typing'
  botThreads.begin(room, '다음 주 서울 행사 정리해줘')
  const waiting = renderToStaticMarkup(createElement(RoomView, { room }))
  expect(count(waiting, 'data-testid="bots-typing"')).toBe(1)
  expect(waiting).toMatch(/<div class="bots-write"[^>]*><div class="activity-slot"><p class="activity-line" data-testid="bots-typing" role="status"><span class="activity-dots" aria-hidden="true"><i><\/i><i><\/i><i><\/i><\/span>(?:<b [^>]*>[^<]*<\/b>)? <span class="activity-label" data-testid="activity-label">입력 중<\/span><\/p><\/div>/)
  expect(/data-testid="bots-thread"[\s\S]*?<div class="bots-write"/.exec(waiting)![0]).not.toMatch(/bots-typing|activity-|role="status"/)
  expect(waiting).not.toMatch(/bubble-dots|presence-dot/)
  expect(waiting).not.toContain('bubble-msg assistant')
  expect(waiting).not.toContain('typing-row')
  const head = /<header class="room-head"[\s\S]*?<\/header>/.exec(waiting)![0]
  expect(head).not.toMatch(/입력|Typing|Working|일하는|room-status/)
  botThreads.handleEvent({ type: 'chat:token', channel: `bot-${room}`, text: '네, 정리할게요.' })
  await vi.waitFor(() => expect(botThreads.thread(room).messages.at(-1)?.text).toBe('네, 정리할게요.'))
  const writing = renderToStaticMarkup(createElement(RoomView, { room }))
  expect(count(writing, 'data-testid="bots-typing"')).toBe(1)
  expect(writing.indexOf('네, 정리할게요.')).toBeGreaterThan(-1)
  expect(writing.indexOf('네, 정리할게요.')).toBeLessThan(writing.indexOf('data-testid="bots-typing"'))
  botThreads.handleEvent({ type: 'chat:done', channel: `bot-${room}`, text: '다음 주 서울 행사는 두 건이에요.' })
  await vi.waitFor(() => expect(botThreads.thread(room).busy).toBe(false))
  const written = renderToStaticMarkup(createElement(RoomView, { room }))
  expect(written).not.toContain('data-testid="bots-typing"')
  expect(count(written, 'class="bubble-msg assistant"')).toBe(1)
})

it('every way a reply can be pending draws nothing for it in the thread, no typing row and no speaker row without a bubble, and the status line names each bot at work once', async () => {
  const mate = { id: 'bot-mate', name: '서연' }
  const states: Record<string, (store: ReturnType<typeof createBotThreads>, id: string) => void | Promise<void>> = {
    'just sent': (store, id) => { store.begin(id, '창고 재고 세어 줘') },
    'picked up with later messages already typed': (store, id) => { store.load(id, [{ role: 'assistant', text: '어제 것은 끝냈어요.' }, { role: 'user', text: '오늘 입고분도 봐줘' }, { role: 'user', text: '아, 반품도 같이' }]); store.adopt(id) },
    'carrying on by itself': (store, id) => { store.load(id, [{ role: 'user', text: '끝나면 알려줘' }, { role: 'assistant', text: '절반쯤 했어요.' }]); store.carryOn(id) },
    'a message added mid-work': (store, id) => { store.begin(id, '부산 지점 매출 뽑아줘'); store.noteUser(id, '울산도 넣어줘', [], true) },
    'after a first sentence and a tool step': async (store, id) => {
      store.begin(id, '택배 어디쯤인지 봐줘')
      await vi.waitFor(() => expect(store.thread(id).messages.at(-1)?.text).toBe(''))
    },
    'a called-in teammate between its sentences': async (store, id) => {
      store.begin(id, '서연한테 물어봐 줘')
      store.handleEvent({ type: 'chat:token', channel: `bot-${id}`, text: '', by: mate })
      await vi.waitFor(() => expect(store.thread(id).messages.at(-1)).toMatchObject({ text: '', by: mate }))
    },
  }
  for (const [name, reach] of Object.entries(states)) {
    const store = createBotThreads(), id = 'bot-pending'
    await reach(store, id)
    const thread = store.thread(id)
    expect(thread.busy, name).toBe(true)
    const html = render(thread.messages, thread.busy)
    for (const gone of ['data-testid="bots-typing"', 'role="status"', 'activity-', 'data-state="thinking"', 'data-state="working"']) expect(count(html, gone), `${name} ${gone}`).toBe(0)
    for (const turn of html.split('<div class="bubble-turn theirs').slice(1)) expect(turn, name).toMatch(/class="bubble-msg/)
    const guests = [...new Set(thread.messages.filter(message => message.streaming && message.by).map(message => message.by!.name))]
    const now = roomActivity(threadT('ko'), thread.messages, { busy: thread.busy, workLines: thread.workLines, awaitingModel: !!thread.awaitingModel, speakers: thread.speakers ?? {}, makers: [], jobs: { jobs: [] } }, self, new Map())
    expect(now, name).toEqual({ names: ['지우', ...guests].join(', '), label: '입력 중' })
  }
})

it('a turn with interim sentences draws its first line and the answer as two cards and none of the later interim sentences, the same after it ends and after it is read back', async () => {
  const final = '일요일에도 여는 곳은 두 곳이에요.\n\n- 온누리약국 10시\n- 새봄약국 9시\n\n\n가기 전에 전화 한 번 해 보세요.\n\n원하시면 지도도 열어 드릴게요.'
  const interim = ['당번 약국부터 찾아볼게요.', '구청 안내에는 토요일만 있어서 약사회 목록도 볼게요.', '일요일 시간을 한 곳씩 확인하는 중이에요.', '마지막으로 전화번호를 모으고 있어요.']
  for (const n of [1, 2, 4]) {
    const [first, ...later] = interim.slice(0, n), store = createBotThreads(), id = `bot-interim-${n}`, channel = `bot-${id}`
    store.begin(id, '주말에 여는 약국 찾아줘')
    store.handleEvent({ type: 'chat:token', channel, text: first! })
    store.handleEvent({ type: 'chat:first', channel, id: `t-${n}`, key: `first:t-${n}`, text: first! })
    for (const text of later) store.handleEvent({ type: 'bot:step', channel, line: `said: ${text}` })
    store.handleEvent({ type: 'chat:done', channel, text: final })
    await vi.waitFor(() => expect(store.thread(id).busy).toBe(false))
    const again = createBotThreads()
    again.load(id, [{ role: 'user', text: '주말에 여는 약국 찾아줘' }, { role: 'assistant', text: first!, key: `first:t-${n}` }, { role: 'assistant', text: final }])
    for (const html of [render(store.thread(id).messages), render(again.thread(id).messages)]) {
      for (const text of later) expect(html, `${n} later interim line`).not.toContain(text)
      expect(count(html, 'class="bubble-msg assistant"'), `${n} filled boxes`).toBe(2)
      expect(count(html, 'class="avatar"'), `${n} avatar`).toBe(1)
      expect(html, `${n} no live line`).not.toContain('data-testid="bots-typing"')
      const order = [first!, '일요일에도 여는 곳은 두 곳이에요.', '원하시면 지도도 열어 드릴게요.'].map(text => html.indexOf(text))
      expect(order.every(at => at >= 0), `${n} first line and answer kept`).toBe(true)
      expect([...order].sort((a, b) => a - b), `${n} order`).toEqual(order)
    }
  }
})

it('my own bot\'s room holds its header, one thread and the input, and no list, sidebar or second chat', () => {
  const html = renderToStaticMarkup(createElement(RoomView, { room: 'bot-plain', rows: null }))
  expect(html).toContain('data-testid="room-view"')
  expect(html).toContain('data-testid="room-head"')
  expect(html.match(/data-testid="bots-thread"/g)).toHaveLength(1)
  expect(html).toContain('data-room="bot-plain"')
  expect(html.match(/data-testid="bots-input"/g)).toHaveLength(1)
  for (const absent of ['list-window', 'list-row', 'app-sidebar', 'topbar', 'friend-empty', 'friend-away']) expect(html).not.toContain(absent)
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
  const row = (await readList(paths, [], [], [], roomSeen(new Date(at(7, 0))), () => 0)).people[0]!.rows.find(one => one.room === bot.id)!
  expect(row.line).toBe('어느 쪽부터 할까요?')
  botThreads.load(bot.id, await readBotTranscript(paths, bot.id))
  const html = renderToStaticMarkup(createElement(RoomView, { room: bot.id, rows: null }))
  expect(html).toContain('어느 쪽부터 할까요?')
  expect([...html.matchAll(/class="secondary decision-option"[^>]*><kbd[^>]*>\d<\/kbd>([^<]+)</g)].map(match => match[1])).toEqual(['다육이 선반', '허브 상자'])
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
  const row = (await readList(paths, [], [], [], roomSeen(new Date(at(8, 0))), () => 0)).people[0]!.rows.find(one => one.room === bot.id)!
  expect(row.line).toBe('300km마다 한 번이면 충분해요.')
  botThreads.load(bot.id, await readBotTranscript(paths, bot.id))
  const html = renderToStaticMarkup(createElement(RoomView, { room: bot.id, rows: null }))
  expect(html).toContain('300km마다 한 번이면 충분해요.')
  expect(html).not.toContain('reply-chip')
  expect(html).not.toMatch(/replies|비 온 뒤에는|추천 오일/)
})

it('an interim line an older version stored draws no row, whatever comes after it, so a reloaded room reads the same before and after its answer lands', () => {
  const before = render([
    { role: 'user', text: '목포 가는 버스 첫차 알아봐', at: at(10, 0) },
    { role: 'assistant', text: '터미널 시간표 볼게요.', at: at(10, 0, 3), progress: true },
  ])
  const after = render([
    { role: 'user', text: '목포 가는 버스 첫차 알아봐', at: at(10, 0) },
    { role: 'assistant', text: '터미널 시간표 볼게요.', at: at(10, 0, 3), progress: true },
    { role: 'assistant', text: '첫차는 오전 6시 10분이에요.', at: at(10, 0, 40) },
  ])
  const bubbles = (html: string) => [...html.matchAll(/class="bubble-msg (user|assistant)[^"]*"[^>]*>([\s\S]*?)<\/div>/g)].map(match => `${match[1]}:${match[2]!.replace(/<[^>]+>/g, '').trim()}`)
  expect(bubbles(before)).toEqual(['user:목포 가는 버스 첫차 알아봐'])
  expect(bubbles(after)).toEqual(['user:목포 가는 버스 첫차 알아봐', 'assistant:첫차는 오전 6시 10분이에요.'])
})

it('a reply shows the message it answers as one quote line above its bubble, named by who wrote it, and only stored, finished messages offer 답장', () => {
  const messages: Messages = [
    { id: 'u1', role: 'user', text: '토요일 등산 코스 골라줘', at: at(9, 0) },
    { id: 'a1', role: 'assistant', text: '**북한산** 둘레길이 좋아요. [지도](https://map.example.test)\n두 시간쯤 걸려요.', at: at(9, 0, 20), by: { id: 'bot-mate', name: '서연' } },
    { id: 'u2', role: 'user', text: '거기 주차는 돼?', at: at(9, 1), re: 'a1' },
    { id: 'u3', role: 'user', text: '아 이건 내 얘기였어', at: at(9, 2), re: 'u1' },
    { id: 'u4', role: 'user', text: '예전 거에 답장', at: at(9, 3), re: 'gone' },
  ]
  const html = renderToStaticMarkup(createElement(BotMessages, { messages: [...messages, { role: 'assistant', text: '', streaming: true }], self, busy: true, workLines: [], onReply: () => undefined }))
  expect([...html.matchAll(/data-testid="bubble-quote"><span class="bubble-quote-name">([^<]+)<\/span><span class="bubble-quote-text">([^<]+)<\/span>/g)].map(match => [match[1], match[2]])).toEqual([['서연', '북한산 둘레길이 좋아요. 지도'], ['나', '토요일 등산 코스 골라줘']])
  expect([...html.matchAll(/data-msg="([^"]+)"/g)].map(match => match[1])).toEqual(['u1', 'a1', 'u2', 'u3', 'u4'])
  expect(count(html, 'data-testid="bubble-reply"')).toBe(5)
  expect(count(render(messages), 'data-testid="bubble-reply"')).toBe(0)
})
