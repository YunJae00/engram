import { EventEmitter } from 'node:events'
import type { Page } from 'playwright-core'
import { beforeEach, expect, test, vi } from 'vitest'

const state = vi.hoisted(() => ({ focus: null as ((room: string) => void) | null, active: 'default', pages: new Map<string, Page>(), watcher: null as ((page: Page, lane: string) => void) | null, sent: [] as { type: string; on?: boolean; lane?: string; url?: string }[] }))
vi.mock('../src/main/agent-browser.js', () => ({
  activeLaneName: () => state.active, setActiveLane: (lane: string) => { state.active = lane },
  lanePage: (lane: string) => state.pages.get(lane) ?? null,
  laneOf: (page: Page) => [...state.pages].find(([, one]) => one === page)?.[0] ?? null,
  watchAgentPages: (fn: typeof state.watcher) => { state.watcher = fn },
}))
vi.mock('../src/main/engine-health.js', () => ({ broadcast: (event: (typeof state.sent)[number]) => { state.sent.push(event) } }))
vi.mock('../src/main/page-actions.js', () => ({ setPointerSink: vi.fn() }))
vi.mock('../src/main/native-browser.js', () => ({ isNativePage: () => true, setNativeInputSink: vi.fn() }))
vi.mock('../src/main/page-preview.js', () => ({}))
vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))
vi.mock('../src/main/room-window.js', () => ({ onRoomFocus: (fn: (room: string) => void) => { state.focus = fn } }))
import { agentViewState, lookAtLane, startAgentView } from '../src/main/agent-view.js'

const settle = () => new Promise(resolve => setImmediate(resolve))
const open = async (lane: string, url: string) => {
  const page = Object.assign(new EventEmitter(), {
    url: () => url, isClosed: () => false, viewportSize: () => null,
    context: () => ({ newCDPSession: async () => ({ detach: vi.fn().mockResolvedValue(undefined) }) }),
  }) as unknown as Page
  state.pages.set(lane, page)
  state.watcher!(page, lane)
  await settle()
  return page
}
const shut = async (lane: string) => {
  const page = state.pages.get(lane)!
  state.pages.delete(lane)
  ;(page as unknown as EventEmitter).emit('close')
  await settle()
}

beforeEach(async () => {
  startAgentView()
  for (const lane of [...state.pages.keys()]) await shut(lane)
  await lookAtLane('default')
  state.sent.length = 0
})

test('a page that opens in a room on screen is shown while the room opened after it has none', async () => {
  await lookAtLane('bot-ledger')
  await lookAtLane('bot-blank')
  await open('bot-ledger', 'https://ledger.test/')
  expect(agentViewState()).toEqual({ on: true, url: 'https://ledger.test/', lane: 'bot-ledger' })
  expect(state.sent.at(-1)).toMatchObject({ type: 'agent:live', on: true, lane: 'bot-ledger' })
})

test('opening a room with no page leaves the view on the room that has one', async () => {
  await lookAtLane('bot-ledger')
  await open('bot-ledger', 'https://ledger.test/')
  state.sent.length = 0
  expect(await lookAtLane('bot-blank')).toEqual({ on: false })
  expect(agentViewState().lane).toBe('bot-ledger')
  expect(state.sent.filter(event => event.type === 'agent:live' && !event.on)).toEqual([])
})

test('the room opened last takes the view as soon as it has a page, and gives it back when that page closes', async () => {
  await lookAtLane('bot-ledger')
  await open('bot-ledger', 'https://ledger.test/')
  await lookAtLane('bot-blank')
  await open('bot-blank', 'https://blank.test/')
  expect(agentViewState().lane).toBe('bot-blank')
  await shut('bot-blank')
  expect(state.sent).toContainEqual({ type: 'agent:live', on: false, lane: 'bot-blank' })
  expect(agentViewState().lane).toBe('bot-ledger')
})

test('a page in a lane no room has shown never takes the view', async () => {
  await lookAtLane('bot-blank')
  await open('helper-7', 'https://helper.test/')
  expect(agentViewState()).toEqual({ on: false })
})

test('a room window brought back to the front takes the page view back from the room that took it', async () => {
  await lookAtLane('bot-ledger')
  await open('bot-ledger', 'https://ledger.test/')
  await lookAtLane('bot-atlas')
  await open('bot-atlas', 'https://atlas.test/')
  expect(agentViewState().lane).toBe('bot-atlas')
  state.sent.length = 0
  state.focus!('ledger')
  await settle()
  expect(agentViewState()).toEqual({ on: true, url: 'https://ledger.test/', lane: 'bot-ledger' })
  expect(state.sent.at(-1)).toMatchObject({ type: 'agent:live', on: true, lane: 'bot-ledger', url: 'https://ledger.test/' })
})

test('a group room window brought back to the front shows the page of the member it last looked at, not its own empty lane', async () => {
  await lookAtLane('bot-porch@tide')
  await open('bot-porch@tide', 'https://tide.test/')
  await lookAtLane('bot-atlas')
  await open('bot-atlas', 'https://atlas.test/')
  state.focus!('porch')
  await settle()
  expect(agentViewState()).toEqual({ on: true, url: 'https://tide.test/', lane: 'bot-porch@tide' })
  expect(state.active).toBe('bot-porch@tide')
})
