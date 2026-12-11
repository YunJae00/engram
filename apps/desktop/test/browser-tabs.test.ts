import { EventEmitter } from 'node:events'
import { expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ pages: [] as unknown[], selected: null as unknown, watch: null as unknown, broadcast: vi.fn(), show: vi.fn(), ids: [] as unknown[], tabId: (page: unknown): string => `tab-${mocks.ids.includes(page) ? mocks.ids.indexOf(page) : mocks.ids.push(page) - 1}` }))
vi.mock('../src/main/agent-browser.js', () => ({
  lanePages: (lane: string) => lane === 'one' ? mocks.pages : [],
  lanePage: () => mocks.selected,
  watchAgentPages: (fn: unknown) => { mocks.watch = fn },
  showLanePage: mocks.show,
  tabId: mocks.tabId,
  laneTab: (lane: string, id: string) => (lane === 'one' ? mocks.pages : []).find(page => mocks.tabId(page) === id),
}))
vi.mock('../src/main/native-layout.js', () => ({ refreshNativeLayout: vi.fn() }))
vi.mock('../src/main/engine-health.js', () => ({ broadcast: mocks.broadcast }))
import { laneTabs, registerBrowserTabs, selectTab } from '../src/main/browser-tabs.js'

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

test('a page the bot navigates shows as loading from the main-frame request until it loads, fails or turns into a download', async () => {
  const frame = {}
  const page = Object.assign(new EventEmitter(), { url: () => 'https://orchard.example/pears', title: async () => 'Pears', isClosed: () => false, mainFrame: () => frame })
  mocks.pages = [page]
  mocks.selected = page
  registerBrowserTabs()
  ;(mocks.watch as (page: unknown, lane: string) => void)(page, 'one')
  const loading = () => (mocks.broadcast.mock.calls.at(-1)![0] as { tabs: { loading: boolean }[] }).tabs[0]!.loading
  const navigation = { isNavigationRequest: () => true, frame: () => frame }
  page.emit('request', { isNavigationRequest: () => true, frame: () => ({}) })
  page.emit('request', { isNavigationRequest: () => false, frame: () => { throw new Error('worker request') } })
  expect(loading()).toBe(false)
  for (const end of ['load', 'requestfailed', 'download'] as const) {
    page.emit('request', navigation)
    expect(loading()).toBe(true)
    page.emit(end, navigation)
    expect(loading()).toBe(false)
  }
})

test('a navigation whose frame is not attached yet neither throws nor marks the page loading, and the next real one still does', () => {
  const frame = {}
  const page = Object.assign(new EventEmitter(), { url: () => 'https://harbor.example/boats', title: async () => 'Boats', isClosed: () => false, mainFrame: () => frame })
  mocks.pages = [page]
  mocks.selected = page
  registerBrowserTabs()
  ;(mocks.watch as (page: unknown, lane: string) => void)(page, 'one')
  const loading = () => (mocks.broadcast.mock.calls.at(-1)![0] as { tabs: { loading: boolean }[] }).tabs[0]!.loading
  const detached = { isNavigationRequest: () => true, frame: () => { throw new Error('frame not attached') } }
  expect(() => page.emit('request', detached)).not.toThrow()
  expect(() => page.emit('requestfailed', detached)).not.toThrow()
  expect(loading()).toBe(false)
  page.emit('request', { isNavigationRequest: () => true, frame: () => frame })
  expect(loading()).toBe(true)
})

test('choosing an earlier tab shows that page in its conversation, and an id from another conversation or a closed page shows nothing', () => {
  const page = (url: string) => Object.assign(new EventEmitter(), { url: () => url, title: async () => url, isClosed: () => false, mainFrame: () => null })
  const first = page('https://garden.example/roses'), second = page('https://garden.example/tulips')
  mocks.pages = [first, second]
  mocks.selected = second
  const [older, newer] = laneTabs('one')
  expect([older!.active, newer!.active]).toEqual([false, true])
  mocks.show.mockClear()
  selectTab('one', older!.id)
  expect(mocks.show).toHaveBeenCalledExactlyOnceWith('one', first)
  mocks.show.mockClear()
  selectTab('two', older!.id)
  selectTab('one', 'gone')
  expect(mocks.show).not.toHaveBeenCalled()
})
