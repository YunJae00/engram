import { EventEmitter } from 'node:events'
import { expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ pages: [] as unknown[], selected: null as unknown, watch: null as unknown, broadcast: vi.fn() }))
vi.mock('../src/main/agent-browser.js', () => ({
  lanePages: (lane: string) => lane === 'one' ? mocks.pages : [],
  lanePage: () => mocks.selected,
  watchAgentPages: (fn: unknown) => { mocks.watch = fn },
}))
vi.mock('../src/main/native-layout.js', () => ({ refreshNativeLayout: vi.fn() }))
vi.mock('../src/main/engine-health.js', () => ({ broadcast: mocks.broadcast }))
import { registerBrowserTabs } from '../src/main/browser-tabs.js'

test('a watched page broadcasts its conversation tabs with the title once it loads, and again when it closes', async () => {
  const page = Object.assign(new EventEmitter(), { url: () => 'https://example.com', title: async () => ' Fixture title ', isClosed: () => false, mainFrame: () => null })
  mocks.pages = [page]
  mocks.selected = page
  registerBrowserTabs()
  ;(mocks.watch as (page: unknown, lane: string) => void)(page, 'one')
  await new Promise(resolve => setImmediate(resolve))
  const last = () => mocks.broadcast.mock.calls.at(-1)![0]
  expect(last()).toMatchObject({ type: 'agent:tabs', lane: 'one', tabs: [{ url: 'https://example.com', title: 'Fixture title', active: true }] })
  mocks.broadcast.mockClear()
  page.emit('close')
  expect(mocks.broadcast).toHaveBeenCalledOnce()
  ;(mocks.watch as (page: unknown, lane: string) => void)(page, '')
  expect(mocks.broadcast).toHaveBeenCalledOnce()
})
