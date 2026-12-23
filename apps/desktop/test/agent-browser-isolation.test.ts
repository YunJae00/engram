import { EventEmitter } from 'node:events'
import type { Page } from 'playwright-core'
import { afterEach, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => ({ open: vi.fn(), create: vi.fn(), close: vi.fn(async () => {}) }))
vi.mock('../src/main/native-browser.js', () => ({
  nativeBrowserPid: () => 500, nativeBrowserEnabled: () => true, isNativeContext: () => true, isNativePage: () => true,
  openNativeBrowser: native.open, createNativePage: native.create, closeNativeBrowser: native.close,
  nativeOpener: async () => null,
}))
vi.mock('../src/main/memory-plan.js', () => ({ reserveRoom: () => () => {} }))
vi.mock('../src/main/stalled-scripts.js', () => ({ watchStalledScripts: () => {} }))
vi.mock('../src/main/page-downloads.js', () => ({ watchDownloads: () => () => {}, takeDownloads: () => [] }))
import { agentBrowserPids, agentBrowserRunning, closeAgentBrowser, ensureAgentPage, initAgentBrowser, laneLastUrl, laneOf, openLanes, workOnLane } from '../src/main/agent-browser.js'

const memory = { free: 8e9 }
initAgentBrowser({ profileDir: 'unused-profile', downloads: 'unused-downloads', freeMemory: () => memory.free })

const page = () => Object.assign(new EventEmitter(), { isClosed: () => false, url: () => 'about:blank' }) as unknown as Page
afterEach(async () => { memory.free = 8e9; await closeAgentBrowser({ force: true }); vi.useRealTimers(); vi.clearAllMocks() })

it('joins a pending browser shutdown instead of repeatedly completing new quit requests', async () => {
  const context = Object.assign(new EventEmitter(), { pages: () => [page()] })
  native.open.mockResolvedValue(context)
  await ensureAgentPage('closing')
  let finish!: () => void
  native.close.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
  const first = closeAgentBrowser({ force: true })
  let ended = false
  const second = closeAgentBrowser({ force: true }).then(() => { ended = true })
  await new Promise(resolve => setTimeout(resolve, 0))
  try {
    expect(ended).toBe(false)
    expect(native.close).toHaveBeenCalledOnce()
    expect(agentBrowserRunning()).toBe(true)
  } finally { finish(); await Promise.all([first, second]) }
  expect(agentBrowserRunning()).toBe(false)
})

it('exports the native host and browser child pids and clears them on close', async () => {
  const detach = vi.fn(async () => {})
  const send = vi.fn(async () => ({ processInfo: [{ id: 501, type: 'browser' }, { id: 502, type: 'renderer' }] }))
  const context = Object.assign(new EventEmitter(), { pages: () => [page()], browser: () => ({ newBrowserCDPSession: async () => ({ send, detach }) }) })
  native.open.mockResolvedValue(context)
  await ensureAgentPage('pids')
  expect(await agentBrowserPids()).toEqual([500, 501, 502])
  expect(send).toHaveBeenCalledWith('SystemInfo.getProcessInfo')
  expect(detach).toHaveBeenCalledOnce()
  await closeAgentBrowser({ force: true })
  expect(await agentBrowserPids()).toEqual([])
})

it('gives a second chat its own tab while the first chat\'s tab is still being made', async () => {
  const context = Object.assign(new EventEmitter(), { pages: () => [] })
  native.open.mockResolvedValue(context)
  let release!: (made: Page) => void
  const slow = page(), quick = page()
  native.create.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    .mockImplementationOnce(async () => { context.emit('page', quick); return quick })
  const waiting = ensureAgentPage('lane-slow')
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(await ensureAgentPage('lane-quick')).toBe(quick)
  expect(laneOf(quick)).toBe('lane-quick')
  context.emit('page', slow)
  release(slow)
  expect(await waiting).toBe(slow)
  expect(laneOf(slow)).toBe('lane-slow')
  expect(laneOf(quick)).toBe('lane-quick')
  expect(native.create).toHaveBeenCalledTimes(2)
})

it('low memory closes the pages left longest first and keeps every page a tool is working on, and the browser itself goes only when nothing is left on it', async () => {
  vi.useFakeTimers()
  const context = Object.assign(new EventEmitter(), { pages: () => [] })
  native.open.mockResolvedValue(context)
  native.create.mockImplementation(async () => {
    let closed = false
    const made = Object.assign(new EventEmitter(), { url: () => 'https://loom.example/warp', isClosed: () => closed, close: async () => { closed = true; made.emit('close') } })
    return made
  })
  for (const lane of ['bot-left', 'bot-midway', 'bot-weaving']) await ensureAgentPage(lane)
  let finish!: () => void
  const tool = workOnLane('bot-weaving', () => new Promise<void>(resolve => { finish = resolve }))
  await vi.advanceTimersByTimeAsync(50_000)
  await expect(workOnLane('bot-midway', async () => { throw new Error('the page refused') })).rejects.toThrow('the page refused')
  memory.free = 0.5e9
  await vi.advanceTimersByTimeAsync(10_000)
  expect(openLanes()).toEqual(['bot-midway', 'bot-weaving'])
  expect(laneLastUrl('bot-left')).toBe('https://loom.example/warp')
  await vi.advanceTimersByTimeAsync(15_000)
  expect(openLanes()).toEqual(['bot-weaving'])
  await vi.advanceTimersByTimeAsync(120_000)
  expect(openLanes()).toEqual(['bot-weaving'])
  expect(native.close).not.toHaveBeenCalled()
  finish(); await tool
  await vi.advanceTimersByTimeAsync(15_000)
  expect(openLanes()).toEqual([])
  expect(native.close).toHaveBeenCalledOnce()
  expect(agentBrowserRunning()).toBe(false)
})
