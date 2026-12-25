import { EventEmitter } from 'node:events'
import type { Page } from 'playwright-core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => ({ built: true, open: vi.fn(), create: vi.fn(), close: vi.fn(async () => {}) }))
vi.mock('node:fs', async original => ({ ...(await original() as object), existsSync: () => false }))
vi.mock('../src/main/native-browser.js', () => ({
  nativeBrowserPid: () => 500, nativeBrowserBuilt: () => native.built, nativeBrowserEnabled: () => native.built, isNativeContext: () => true, isNativePage: () => true,
  openNativeBrowser: native.open, createNativePage: native.create, closeNativeBrowser: native.close,
  nativeOpener: async () => null,
}))
vi.mock('../src/main/memory-plan.js', () => ({ reserveRoom: () => () => {} }))
vi.mock('../src/main/stalled-scripts.js', () => ({ watchStalledScripts: () => {} }))
vi.mock('../src/main/page-downloads.js', () => ({ watchDownloads: () => () => {}, takeDownloads: () => [] }))
vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))
import { agentBrowserRunning, closeAgentBrowser, initAgentBrowser, lanePage, openLaneAhead, startAgentBrowser } from '../src/main/agent-browser.js'

const memory = { free: 8e9 }
initAgentBrowser({ profileDir: 'unused-profile', downloads: 'unused-downloads', freeMemory: () => memory.free })
const page = () => Object.assign(new EventEmitter(), { isClosed: () => false, url: () => 'about:blank', close: async () => {} }) as unknown as Page
const context = () => Object.assign(new EventEmitter(), { pages: () => [] as Page[] })
beforeEach(() => { vi.useFakeTimers() })
afterEach(async () => { memory.free = 8e9; native.built = true; await closeAgentBrowser({ force: true }); vi.clearAllMocks(); vi.useRealTimers() })

it('starts the browser once when none runs, and the idle rule that exists closes it', async () => {
  native.open.mockResolvedValue(context())
  expect(agentBrowserRunning()).toBe(false)
  startAgentBrowser()
  startAgentBrowser()
  expect(agentBrowserRunning()).toBe(true)
  await vi.advanceTimersByTimeAsync(0)
  startAgentBrowser()
  expect(native.open).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(15 * 60_000 - 1)
  expect(native.close).not.toHaveBeenCalled()
  expect(agentBrowserRunning()).toBe(true)
  await vi.advanceTimersByTimeAsync(1)
  expect(native.close).toHaveBeenCalledOnce()
  expect(agentBrowserRunning()).toBe(false)
})

it('starts nothing and opens no page when no browser is installed', async () => {
  native.built = false
  startAgentBrowser()
  openLaneAhead('part-harbour')
  await vi.advanceTimersByTimeAsync(0)
  expect(native.open).not.toHaveBeenCalled()
  expect(agentBrowserRunning()).toBe(false)
})

it('starts nothing below the memory floor a launch needs, and says so only in the log', async () => {
  memory.free = 1e9
  native.open.mockResolvedValue(context())
  startAgentBrowser()
  await vi.advanceTimersByTimeAsync(0)
  expect(native.open).not.toHaveBeenCalled()
  expect(agentBrowserRunning()).toBe(false)
})

it('opens one page per part ahead of its first read, and the part\'s first read gets that page', async () => {
  native.open.mockResolvedValue(context())
  const first = page(), second = page()
  native.create.mockResolvedValueOnce(first).mockResolvedValueOnce(second)
  openLaneAhead('part-harbour')
  openLaneAhead('part-harbour')
  openLaneAhead('part-pier')
  await vi.advanceTimersByTimeAsync(0)
  expect(native.create).toHaveBeenCalledTimes(2)
  expect(lanePage('part-harbour')).toBe(first)
  expect(lanePage('part-pier')).toBe(second)
  openLaneAhead('part-harbour')
  await vi.advanceTimersByTimeAsync(0)
  expect(native.create).toHaveBeenCalledTimes(2)
})
