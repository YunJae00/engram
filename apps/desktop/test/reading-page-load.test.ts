import { EventEmitter } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Page, Route } from 'playwright-core'
import { afterEach, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => ({ open: vi.fn(), create: vi.fn(), close: vi.fn(async () => {}) }))
vi.mock('node:fs', async original => ({ ...(await original() as object), existsSync: () => false }))
vi.mock('../src/main/native-browser.js', () => ({
  nativeBrowserPid: () => 500, nativeBrowserBuilt: () => true, nativeBrowserEnabled: () => true, isNativeContext: () => true, isNativePage: () => true,
  openNativeBrowser: native.open, createNativePage: native.create, closeNativeBrowser: native.close,
  nativeOpener: async () => null,
}))
vi.mock('../src/main/memory-plan.js', () => ({ reserveRoom: () => () => {} }))
vi.mock('../src/main/stalled-scripts.js', () => ({ watchStalledScripts: () => {} }))
vi.mock('../src/main/page-downloads.js', () => ({ watchDownloads: () => () => {}, takeDownloads: () => [] }))
vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))
import { closeAgentBrowser, initAgentBrowser, readOnLane } from '../src/main/agent-browser.js'

initAgentBrowser({ profileDir: 'unused-profile', downloads: 'unused-downloads', freeMemory: () => 8e9 })
type Handler = (route: Route) => unknown
const KINDS = ['document', 'script', 'xhr', 'image', 'font', 'media', 'stylesheet']
const tab = () => {
  const routes: Handler[] = []
  const page = Object.assign(new EventEmitter(), { isClosed: () => false, url: () => 'about:blank', close: async () => {}, route: async (_pattern: string, handler: Handler) => { routes.push(handler) } }) as unknown as Page
  const load = async (base: string): Promise<void> => {
    for (const kind of KINDS) {
      let asked = false
      const route = { request: () => ({ resourceType: () => kind }), abort: async () => { asked = true }, fallback: async () => undefined } as unknown as Route
      for (const handler of routes) { await handler(route); if (asked) break }
      if (!asked) await fetch(`${base}/${kind}`)
    }
  }
  loads.set(page, load)
  return page
}
const loads = new WeakMap<Page, (base: string) => Promise<void>>()
afterEach(async () => { await closeAgentBrowser({ force: true }); vi.clearAllMocks() })

it('a page opened only to be read asks the site for no picture, font, sound or style sheet, and the page a bot shows asks for all of them', async () => {
  const asked: string[] = []
  const server = createServer((request, response) => { asked.push(request.url ?? ''); response.end('ok') })
  await new Promise<void>(listening => server.listen(0, '127.0.0.1', listening))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  native.open.mockResolvedValue(Object.assign(new EventEmitter(), { pages: () => [] as Page[] }))
  native.create.mockImplementation(async () => tab())
  try {
    let both!: () => void
    const second = new Promise<void>(go => { both = go })
    const first = readOnLane('bot-quay', undefined, async (open, visible) => { expect(visible).toBe(true); const page = await open(); await second; await loads.get(page)!(`${base}/shown`) })
    await readOnLane('bot-quay', undefined, async (open, visible) => { expect(visible).toBe(false); await loads.get(await open())!(`${base}/reading`) })
    both()
    await first
    expect(asked.filter(url => url.startsWith('/reading/')).sort()).toEqual(['/reading/document', '/reading/script', '/reading/xhr'])
    expect(asked.filter(url => url.startsWith('/shown/')).sort()).toEqual(KINDS.map(kind => `/shown/${kind}`).sort())
  } finally { server.close() }
})
