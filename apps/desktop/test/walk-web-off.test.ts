import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WebCourier, WebPage } from 'core'
import type { Page } from 'playwright-core'
import { afterEach, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => ({ open: vi.fn(), create: vi.fn(), close: vi.fn(async () => {}) }))
vi.mock('../src/main/native-browser.js', () => ({
  nativeBrowserPid: () => 500, nativeBrowserBuilt: () => true, nativeBrowserEnabled: () => true, isNativeContext: () => true, isNativePage: () => true,
  openNativeBrowser: native.open, createNativePage: native.create, closeNativeBrowser: native.close,
  nativeOpener: async () => null,
}))
vi.mock('../src/main/memory-plan.js', () => ({ reserveRoom: () => () => {} }))
vi.mock('../src/main/stalled-scripts.js', () => ({ watchStalledScripts: () => {} }))
vi.mock('../src/main/page-downloads.js', () => ({ watchDownloads: () => () => {}, takeDownloads: () => [] }))
vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))
import { agentPage, closeAgentBrowser, initAgentBrowser, startAgentBrowser } from '../src/main/agent-browser.js'
import { countedCourier, pageDown } from '../src/main/page-reads.js'
import { tabOrPlain } from '../src/main/plain-page.js'
import { walkFolder } from '../src/main/user-data.js'

const root = mkdtempSync(join(tmpdir(), 'walk-web-'))
const moved = join(root, 'moved'), usual = join(root, 'desktop')
for (const profile of [moved, usual]) mkdirSync(join(profile, 'walk'), { recursive: true })
const start = { override: moved as string | undefined }
initAgentBrowser({ profileDir: 'unused-profile', downloads: 'unused-downloads', freeMemory: () => 8e9, walk: () => walkFolder(root, start.override) })
const page = () => Object.assign(new EventEmitter(), { isClosed: () => false, url: () => 'about:blank', close: async () => {} }) as unknown as Page
const read = { title: 'harbour timetable', url: 'https://ferry.test/', text: 'six sailings' } as unknown as WebPage
const plain = vi.fn(async () => read)
const courier = (lane: string): WebCourier => countedCourier(lane, { fetchPage: async () => { const got = await tabOrPlain(() => agentPage(undefined, lane), plain); return 'read' in got ? got.read : read } } as unknown as WebCourier)

afterEach(async () => { start.override = moved; rmSync(join(moved, 'walk', 'web-off'), { force: true }); rmSync(join(usual, 'walk', 'web-off'), { force: true }); await closeAgentBrowser({ force: true }); vi.clearAllMocks() })

it('while the walk file is there every page read fails as a browser that cannot start, with no plain read in its place, and the next read after it is gone works', async () => {
  native.open.mockImplementation(async () => Object.assign(new EventEmitter(), { pages: () => [] as Page[] }))
  native.create.mockImplementation(async () => page())
  const held = courier('part-ferry')
  await expect(held.fetchPage('https://ferry.test/')).resolves.toBe(read)
  expect(pageDown('part-ferry')).toBeUndefined()
  writeFileSync(join(moved, 'walk', 'web-off'), '')
  for (const lane of ['part-ferry', 'part-quay']) {
    const off = courier(lane)
    await expect(off.fetchPage('https://ferry.test/')).rejects.toThrow('The browser that reads pages could not be started.')
    await expect(off.fetchPage('https://ferry.test/later')).rejects.toThrow('could not be started')
    expect(pageDown(lane)).toBe('The browser that reads pages could not be started.')
  }
  expect(plain).not.toHaveBeenCalled()
  const opened = native.open.mock.calls.length
  startAgentBrowser()
  await new Promise(resolve => setImmediate(resolve))
  expect(native.open.mock.calls.length).toBe(opened)
  rmSync(join(moved, 'walk', 'web-off'))
  const back = courier('part-quay')
  await expect(back.fetchPage('https://ferry.test/')).resolves.toBe(read)
  expect(pageDown('part-quay')).toBeUndefined()
})

it('the same file in a profile at the default place, or with no profile moved, switches nothing off', async () => {
  native.open.mockImplementation(async () => Object.assign(new EventEmitter(), { pages: () => [] as Page[] }))
  native.create.mockImplementation(async () => page())
  writeFileSync(join(usual, 'walk', 'web-off'), '')
  writeFileSync(join(moved, 'walk', 'web-off'), '')
  for (const override of [usual, undefined]) {
    start.override = override
    await expect(courier('part-pier').fetchPage('https://ferry.test/')).resolves.toBe(read)
  }
})
