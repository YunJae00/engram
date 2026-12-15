import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { ROOM_STATES } from '../src/shared/rooms.js'

const fake = vi.hoisted(() => ({ aimed: vi.fn(), api: { roomTurns: vi.fn(async () => []), roomSend: vi.fn(async () => undefined), tasksList: vi.fn(async () => []), onEvent: vi.fn(() => () => {}) } }))
vi.mock('../src/renderer/src/api.js', () => ({ api: fake.api }))
vi.mock('../src/renderer/src/components/BotMessages.js', async () => { const react = await import('react'); return { BotMessages: ({ messages, after, foot, children }: { messages: unknown[]; after?: (message: unknown) => unknown; foot?: unknown; children?: unknown }) => react.createElement('div', { 'data-testid': 'bot-messages' }, ...messages.map(message => after?.(message) as never), foot as never, children as never) } })
vi.mock('../src/renderer/src/components/TaskApprovals.js', async () => { const react = await import('react'); return { TaskApprovals: ({ botId }: { botId: string }) => react.createElement('div', { 'data-testid': 'room-cards', 'data-room': botId }) } })
vi.mock('../src/renderer/src/components/BotComposer.js', async () => { const react = await import('react'); return { BotComposer: ({ botId }: { botId: string }) => react.createElement('div', { 'data-testid': 'bots-input', 'data-room': botId }) } })
vi.mock('../src/renderer/src/lib/sentTurn.js', async original => ({ ...await original<object>(), useSentTurn: fake.aimed }))
import { RoomView } from '../src/renderer/src/views/RoomView.js'
import { tIn } from '../src/renderer/src/i18n.js'
import { closeRoom, openRoom, setRoomShell } from '../src/main/room-window.js'
import { botThreads } from '../src/renderer/src/lib/botThreadsLive.js'
import { useThreadT } from '../src/renderer/src/lib/useThreadT.js'
import { threadT } from '../src/renderer/src/lib/threadLang.js'
import { rowsOf } from './helpers/room-rows.js'

it('a friend\'s room view holds one thread view and the input, and no list, top bar or pane', () => {
  const html = renderToStaticMarkup(createElement(RoomView, { room: 'friend-0123456789abcdef', rows: rowsOf('friend-0123456789abcdef') }))
  expect(html).toContain('data-testid="room-view"')
  expect(html.match(/data-testid="room-thread"/g)).toHaveLength(1)
  expect(html.match(/data-testid="bot-messages"/g)).toHaveLength(1)
  expect(html).toContain('data-testid="room-cards" data-room="friend-0123456789abcdef"')
  expect(html).toContain('data-testid="bots-input" data-room="friend-0123456789abcdef"')
  expect(html).toContain('data-testid="room-head"')
  for (const absent of ['app-sidebar', 'sidebar-friends', 'topbar', 'web-pane', 'bot-info', 'list-window', 'list-row']) expect(html).not.toContain(absent)
})

it('every state a friend\'s end can give has a chip line in Korean and in English', () => {
  for (const state of ROOM_STATES) {
    const ko = tIn('ko', `room.${state}`), en = tIn('en', `room.${state}`)
    expect(ko, state).toMatch(/[가-힣]/)
    expect(en, state).toMatch(/^[\x20-\x7e]+$/)
    expect(ko).not.toBe(`room.${state}`)
  }
})

it('a room id opened twice gives one window, focused the second time, and closing the room closes it', async () => {
  type Win = { events: Record<string, () => void>; closed: boolean; focused: number; on(name: string, run: () => void): void; isDestroyed(): boolean; isMinimized(): boolean; restore(): void; show(): void; focus(): void; close(): void; destroy(): void }
  const made: Win[] = [], loaded: string[] = []
  const make = (): Win => {
    const win: Win = { events: {}, closed: false, focused: 0, on: (name, run) => { win.events[name] = run }, isDestroyed: () => win.closed, isMinimized: () => false, restore: () => undefined, show: () => undefined, focus: () => { win.focused++ }, close: () => { win.closed = true; win.events['closed']?.() }, destroy: () => { win.closed = true } }
    made.push(win)
    return win
  }
  setRoomShell({ make: make as never, load: async (_win, hash) => { loaded.push(hash) } })
  await Promise.all([openRoom('friend-aa'), openRoom('friend-aa')])
  await openRoom('friend-aa')
  expect(made).toHaveLength(1)
  expect(loaded).toEqual(['room/friend-aa'])
  expect(made[0]!.focused).toBeGreaterThanOrEqual(2)
  await openRoom('friend-bb')
  expect(made).toHaveLength(2)
  closeRoom('friend-aa')
  expect(made[0]!.closed).toBe(true)
  await openRoom('friend-aa')
  expect(made).toHaveLength(3)
})

it('a room\'s turns are the thread every part of its window takes the language from: a Korean room gives Korean card words and state line whatever the app language', () => {
  const room = 'friend-fedcba9876543210'
  botThreads.load(room, [
    { role: 'user', text: '다음 달 납품 일정 알려줄 수 있어?' },
    { role: 'assistant', text: '', progress: true, work: ['waiting'] },
  ])
  const Card = () => { const words = useThreadT(room); return createElement('p', null, `${words('card.continue')}|${words('card.decline')}|${words('card.needsOk')}`) }
  const ko = threadT('ko')
  expect(renderToStaticMarkup(createElement(Card))).toBe(`<p>${ko('card.continue')}|${ko('card.decline')}|${ko('card.needsOk')}</p>`)
  expect(ko('card.continue')).not.toBe(threadT('en')('card.continue'))
  const html = renderToStaticMarkup(createElement(RoomView, { room, rows: rowsOf(room) }))
  expect(html).toContain(tIn('ko', 'room.waiting'))
  expect(html).not.toContain(tIn('en', 'room.waiting'))
})

it('every question to a friend that is still open shows its own state line under it, and an answered or delivered one shows none', () => {
  const room = 'friend-00112233aabbccdd'
  const state = (work: string, turn: string) => ({ role: 'assistant' as const, text: '', progress: true, work: [work], turn })
  botThreads.load(room, [
    { role: 'user', text: '창고 열쇠 어디 뒀어?', turn: 'a' }, state('queued', 'a'),
    { role: 'user', text: '내일 아침 몇 시에 와?', turn: 'b' }, state('queued', 'b'),
    { role: 'user', text: '견적서 받았어?', turn: 'c' }, state('queued', 'c'), state('sent', 'c'),
    { role: 'user', text: '오늘 점심 뭐 먹었어?', turn: 'd' }, state('queued', 'd'), { role: 'assistant', text: '김밥 먹었어요.', turn: 'd' },
    { role: 'user', text: '주말에 시간 돼?', turn: 'e' }, state('queued', 'e'), state('rate', 'e'),
  ])
  const html = renderToStaticMarkup(createElement(RoomView, { room, rows: rowsOf(room) }))
  expect(html.split(tIn('ko', 'room.queued')).length - 1).toBe(2)
  expect(html.split(tIn('ko', 'room.rate')).length - 1).toBe(1)
  expect(html.split('data-testid="room-state"').length - 1).toBe(3)
})

it('a friend\'s room follows a clicked marker to the brief it links, through the same hook a bot\'s room uses', () => {
  fake.aimed.mockClear()
  renderToStaticMarkup(createElement(RoomView, { room: 'friend-0123456789abcdef', rows: rowsOf('friend-0123456789abcdef') }))
  expect(fake.aimed.mock.calls.map(call => call[0])).toEqual(['friend-0123456789abcdef'])
})

it('a room whose list row has not arrived draws no head and no input, so nothing mounts later and takes the keyboard from where it is', () => {
  for (const room of ['bot-kiln', 'friend-0123456789abcdef']) {
    for (const rows of [null, rowsOf('bot-other')]) expect(renderToStaticMarkup(createElement(RoomView, { room, rows }))).toMatch(/^<div class="room-window bots-view" data-testid="room-view" data-kind="(bot|friend)"><\/div>$/)
  }
  expect(renderToStaticMarkup(createElement(RoomView, { room: 'friend-0123456789abcdef', rows: rowsOf('friend-0123456789abcdef') }))).toContain('data-testid="bots-input"')
})
