import { test, expect, chromium, _electron as electron, type ElectronApplication, type Browser, type Page } from '@playwright/test'
import { expectChatClear, expectTiled, windowPng, windowSize } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'
import { createBot, initVault, resetBotsToV2 } from 'core'
import { createServer, type Server } from 'node:http'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

test.describe.configure({ mode: 'serial' })
test.skip(process.platform !== 'win32', 'Native browser requires Windows')
const tmp = fileURLToPath(new URL('../../../tmp/', import.meta.url))
let app: ElectronApplication
let browser: Browser
let list: Page
let room: Page
let server: Server
let url: string
let port: number
let ids: string[]
const previousAttach = process.env['PW_CHROMIUM_ATTACH_TO_OTHER']

test.beforeAll(async () => {
  process.env['PW_CHROMIUM_ATTACH_TO_OTHER'] = '1'
  await mkdir(tmp, { recursive: true })
  const vault = await mkdtemp(join(tmp, 'e2e-native-vault-'))
  const userdata = await mkdtemp(join(tmp, 'e2e-native-profile-'))
  const paths = await initVault(vault, { git: false })
  await resetBotsToV2(paths)
  ids = []
  for (let i = 0; i < 4; i++) ids.push((await createBot(paths, { name: `Native ${i + 1}`, purpose: '' })).id)
  server = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8')
    res.end(`<!doctype html><title>Native browser fixture</title><style>body{font:16px sans-serif;margin:24px}input{font:inherit;width:80%;padding:12px}article{height:2600px;background:linear-gradient(#eaf3ff,#345)}</style><h1>Native page</h1><input aria-label="Entry"><button id="count" onclick="this.textContent=Number(this.textContent)+1">0</button><a href="/popup" target="_blank">Popup</a><article>Local browser test</article>`)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No local test server')
  url = `http://127.0.0.1:${address.port}`
  const probe = createServer()
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const debug = probe.address()
  if (!debug || typeof debug === 'string') throw new Error('No test debug port')
  port = debug.port
  await new Promise<void>((resolve) => probe.close(() => resolve()))
  app = await electron.launch({
    args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
    env: { ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: userdata, ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_BROWSER_EXTERNAL: '0', ENGRAM_AGENT_CDP: String(port) },
  })
  list = await listWindow(app)
  await expect.poll(() => list.evaluate(() => window.engram.botsList().then(() => true).catch(() => false)), { timeout: 60000 }).toBe(true)
})

test.afterAll(async () => {
  await app?.close()
  if (browser?.isConnected()) await browser.close()
  server?.closeAllConnections()
  await new Promise<void>((resolve) => server?.close(() => resolve()))
  if (previousAttach === undefined) delete process.env['PW_CHROMIUM_ATTACH_TO_OTHER']
  else process.env['PW_CHROMIUM_ATTACH_TO_OTHER'] = previousAttach
})

const pane = () => room.getByTestId('web-pane')
const showBot = async (index: number, width = 2600, height = 1600) => {
  room = await roomWindow(app, ids[index]!)
  await windowSize(app, room, width, height)
  await app.evaluate(({ BrowserWindow }, want) => BrowserWindow.getAllWindows().find(one => one.webContents.getURL() === want)!.show(), room.url())
}
const openBot = async (index: number) => {
  await showBot(index)
  await expect(room.getByTestId('live-address')).toHaveValue(`${url}/?pane=${index}`)
}

test('four native pages share the agent connection and keep independent input', async () => {
  expect(await list.evaluate(() => window.engram.nativeEnabled())).toBe(true)
  await list.evaluate(async ({ ids, url }) => {
    await Promise.all(ids.map((id, index) => window.engram.agentGo(`${url}/?pane=${index}`, `bot-${id}`)))
  }, { ids, url })
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
  const context = browser.contexts()[0]!
  await expect.poll(() => context.pages().filter((page) => page.url().startsWith(url)).length).toBe(4)
  for (let i = 0; i < 4; i++) {
    await openBot(i)
    for (const count of [1, 2, 4]) await expect(room.getByTestId(`mission-layout-${count}`)).toHaveCount(0)
    await expect(pane().getByTestId('native-browser-surface')).toHaveCount(1)
    const page = context.pages().find((page) => page.url() === `${url}/?pane=${i}`)!
    await page.getByRole('textbox', { name: 'Entry' }).fill(`Pane ${i} 한글`)
    await page.locator('#count').click()
    await expect(page.locator('#count')).toHaveText('1')
    await expect.poll(() => page.evaluate(() => innerWidth)).toBeGreaterThan(100)
  }
  const idleReads = await room.evaluate(async () => {
    let reads = 0
    const surfaces = [...document.querySelectorAll<HTMLElement>('[data-testid="native-browser-surface"]')]
    const originals = surfaces.map(element => element.getBoundingClientRect)
    surfaces.forEach((element, i) => { element.getBoundingClientRect = () => { reads++; return originals[i]!.call(element) } })
    try { await new Promise(resolve => setTimeout(resolve, 5000)); return reads }
    finally { surfaces.forEach((element, i) => { element.getBoundingClientRect = originals[i]! }) }
  })
  console.log(`Native layout: ${idleReads} surface measurements in 5 seconds for the idle page pane`)
})

test('resizing and switching bots retain the live pages and scroll', async () => {
  const pages = browser.contexts()[0]!.pages().filter((page) => page.url().startsWith(url))
  const first = pages.find((page) => page.url() === `${url}/?pane=0`)!
  await openBot(0)
  await first.mouse.wheel(0, 400)
  await expect.poll(() => first.evaluate(() => scrollY)).toBeGreaterThan(100)
  await expect(room.getByTestId('mission-control')).toHaveCount(0)
  await expect(pane().getByTestId('native-browser-surface')).toHaveCount(1)
  await expect.poll(() => first.evaluate(() => innerWidth)).toBeGreaterThan(500)
  await openBot(1)
  await openBot(0)
  await expect(pane()).toBeVisible()
  for (let i = 0; i < 4; i++) {
    const page = pages.find((page) => page.url() === `${url}/?pane=${i}`)!
    await expect(page.getByRole('textbox', { name: 'Entry' })).toHaveValue(`Pane ${i} 한글`)
  }
  await expect.poll(() => first.evaluate(() => scrollY)).toBeGreaterThan(100)
  await windowSize(app, room, 960, 820)
  await expect(room.getByTestId('work-chip')).toBeVisible()
  await expect(pane()).toHaveCount(0)
  await windowSize(app, room, 2600, 1600)
  await expect(pane().getByTestId('native-browser-surface')).toBeVisible()
})

test('typing and editing a conversation after using the web does not reach the web page', async () => {
  const first = browser.contexts()[0]!.pages().find(page => page.url() === `${url}/?pane=0`)!
  const input = first.getByRole('textbox', { name: 'Entry' })
  await input.click()
  await input.fill('Browser keeps this')
  await first.evaluate(() => { (window as unknown as { keysSeen: string[] }).keysSeen = []; document.addEventListener('keydown', event => { (window as unknown as { keysSeen: string[] }).keysSeen.push(event.key) }) })
  const draft = room.getByTestId('bots-input')
  await draft.click()
  await expect.poll(() => app.evaluate(({ BrowserWindow }, want) => BrowserWindow.getAllWindows().find(one => one.webContents.getURL() === want)!.webContents.isFocused(), room.url())).toBe(true)
  await room.keyboard.type('chat draft')
  await room.keyboard.press('ControlOrMeta+a')
  await room.keyboard.type('replacement')
  await room.keyboard.insertText(' 한글')
  await expect(draft).toHaveValue('replacement 한글')
  expect(await first.evaluate(() => (window as unknown as { keysSeen: string[] }).keysSeen)).toEqual([])
  await expect(input).toHaveValue('Browser keeps this')
  await input.fill('Pane 0 한글')
  await draft.fill('')
})

test('popup closure restores the original page', async () => {
  const context = browser.contexts()[0]!
  const first = context.pages().find((page) => page.url() === `${url}/?pane=0`)!
  await first.getByRole('link', { name: 'Popup' }).click()
  await expect.poll(() => context.pages().some((page) => page.url() === `${url}/popup`)).toBe(true)
  const popup = context.pages().find((page) => page.url() === `${url}/popup`)!
  await expect(popup.getByRole('textbox', { name: 'Entry' })).toBeVisible()
  await popup.getByRole('textbox', { name: 'Entry' }).fill('Popup input')
  await popup.close()
  await expect(first.getByRole('textbox', { name: 'Entry' })).toHaveValue('Pane 0 한글')
})

test('partially clipped native surfaces retain their full viewport and stay inside the page pane', async () => {
  const surface = pane().getByTestId('native-browser-surface')
  const inset = await surface.evaluate((node) => {
    const box = node.getBoundingClientRect(), parent = node.parentElement!.getBoundingClientRect()
    return { left: box.left - parent.left, right: parent.right - box.right, bottom: parent.bottom - box.bottom }
  })
  expect(inset.left).toBeCloseTo(0, 0)
  expect(inset.right).toBeCloseTo(0, 0)
  expect(inset.bottom).toBeCloseTo(0, 0)
  const first = browser.contexts()[0]!.pages().find((page) => page.url() === `${url}/?pane=0`)!
  const previous = await surface.getAttribute('style')
  try {
    await surface.evaluate((node) => { node.setAttribute('style', 'position:absolute;left:10px;top:10px;width:240px;height:1200px;flex:none') })
    await expect.poll(() => first.evaluate(() => ({ width: innerWidth, height: innerHeight }))).toEqual({ width: 240, height: 1200 })
    await first.getByRole('textbox', { name: 'Entry' }).fill('Clipped viewport input')
    await expect(first.getByRole('textbox', { name: 'Entry' })).toHaveValue('Clipped viewport input')
  } finally {
    await surface.evaluate((node, style) => { if (style === null) node.removeAttribute('style'); else node.setAttribute('style', style) }, previous)
    await first.getByRole('textbox', { name: 'Entry' }).fill('Pane 0 한글')
  }
})

test('script popups retain their opener and can close themselves', async () => {
  const context = browser.contexts()[0]!
  const first = context.pages().find((page) => page.url() === `${url}/?pane=0`)!
  await first.evaluate(() => { window.open('/callback', 'callback') })
  await expect.poll(() => context.pages().some((page) => page.url() === `${url}/callback`)).toBe(true)
  const popup = context.pages().find((page) => page.url() === `${url}/callback`)!
  expect(await popup.evaluate(() => Boolean(window.opener))).toBe(true)
  await popup.evaluate(() => { window.opener.document.querySelector('input').value = 'Callback received'; window.close() })
  await expect.poll(() => popup.isClosed()).toBe(true)
  await expect(first.getByRole('textbox', { name: 'Entry' })).toHaveValue('Callback received')
})

test('occlusion keeps native layout while a dialog hides it immediately and restores the same page', async () => {
  await app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
    const original = handlers.get('native:layout')!
    const state = globalThis as unknown as { fixtureLayouts: unknown[][]; fixtureRestore: () => void }
    state.fixtureLayouts = []
    ipcMain.removeHandler('native:layout')
    ipcMain.handle('native:layout', (event, surfaces) => { state.fixtureLayouts.push(surfaces); return original(event, surfaces) })
    state.fixtureRestore = () => { ipcMain.removeHandler('native:layout'); ipcMain.handle('native:layout', original) }
  })
  const lastCount = () => app.evaluate(() => (globalThis as unknown as { fixtureLayouts: unknown[][] }).fixtureLayouts.at(-1)?.length ?? -1)
  const first = browser.contexts()[0]!.pages().find(page => page.url() === `${url}/?pane=0`)!
  await first.getByRole('textbox', { name: 'Entry' }).fill('Survives occlusion')
  try {
    await room.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' }); document.dispatchEvent(new Event('visibilitychange')) })
    await expect.poll(lastCount).toBeGreaterThan(0)
    await room.evaluate(() => { const modal = document.createElement('dialog'); modal.id = 'fixture-modal'; modal.textContent = 'Delete conversation?'; document.body.append(modal); modal.showModal() })
    await expect.poll(lastCount, { intervals: [10], timeout: 1000 }).toBe(0)
    await expect(room.locator('.native-browser-snapshot').first()).toBeVisible()
    await expect.poll(() => room.locator('.native-browser-snapshot').first().evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true)
    await windowPng(app, room, join(tmp, 'native-modal-background.png'))
    await room.evaluate(() => document.querySelector('#fixture-modal')?.remove())
    await expect.poll(lastCount, { intervals: [10], timeout: 1000 }).toBeGreaterThan(0)
    await expect(room.locator('.native-browser-snapshot')).toHaveCount(0)
    await expect(first.getByRole('textbox', { name: 'Entry' })).toHaveValue('Survives occlusion')
  } finally {
    await room.evaluate(() => { Reflect.deleteProperty(document, 'visibilityState'); document.dispatchEvent(new Event('visibilitychange')); document.querySelector('#fixture-modal')?.remove() })
    await app.evaluate(() => (globalThis as unknown as { fixtureRestore: () => void }).fixtureRestore())
  }
})

test('making the page bigger and bringing the chat back keep the draft and the native page interactive', async () => {
  const first = browser.contexts()[0]!.pages().find((page) => page.url() === `${url}/?pane=0`)!
  const before = await first.evaluate(() => innerWidth)
  const draft = room.getByTestId('bots-input')
  await draft.fill('Keep the conversation draft')
  await room.getByTestId('web-pane-expand').click()
  await expect(draft).toBeHidden()
  await expect.poll(() => first.evaluate(() => innerWidth)).toBeGreaterThan(before + 30)
  await room.getByTestId('web-pane-back').click()
  await expect(draft).toHaveValue('Keep the conversation draft')
  await expect.poll(() => first.evaluate(() => innerWidth)).toBeLessThanOrEqual(before + 2)
  await expect(room.getByTestId('mission-add-menu')).toHaveCount(0)
  await first.getByRole('textbox', { name: 'Entry' }).fill('Still interactive 한글')
  await expect(first.getByRole('textbox', { name: 'Entry' })).toHaveValue('Still interactive 한글')
  await expect.poll(() => pane().getByTestId('native-browser-surface').evaluate((node) => {
    const box = node.getBoundingClientRect()
    return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === node
  })).toBe(true)
  await first.goto('about:blank')
  await expect(pane()).toBeVisible()
  await expect(pane().getByTestId('native-browser-surface')).toHaveCount(0)
  await expect(draft).toHaveValue('Keep the conversation draft')
  await first.goto(`${url}/?pane=0`)
  await expect(pane().getByTestId('native-browser-surface')).toBeVisible()
  await draft.fill('')
})

test('the page pane lists only the bot\'s own pages as tabs, with no new-tab control, and each bot keeps its own address', async () => {
  await openBot(0)
  await expect(pane().getByRole('tablist')).toHaveCount(1)
  await expect(pane().getByRole('tab', { selected: true })).toHaveCount(1)
  await expect(room.getByRole('button', { name: 'New tab', exact: true })).toHaveCount(0)
  await expect(pane().getByTestId('native-browser-surface')).toHaveCount(1)
  await openBot(1)
  await expect(pane().getByRole('tab', { selected: true })).toHaveCount(1)
  await expect(room.getByRole('button', { name: 'New tab', exact: true })).toHaveCount(0)
  await openBot(0)
})

test('a background shell focus request does not raise the application', async () => {
  const coverId = await app.evaluate(({ BrowserWindow }) => {
    const cover = new BrowserWindow({ width: 360, height: 240, show: true })
    cover.focus()
    return cover.id
  })
  try {
    await expect.poll(() => app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.isFocused(), coverId)).toBe(true)
    await room.evaluate(async () => {
      window.engram.nativeFocusShell()
      ;(document.querySelector('textarea') as HTMLElement | null)?.focus()
      await new Promise(resolve => setTimeout(resolve, 300))
    })
    await expect.poll(() => app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.isFocused(), coverId)).toBe(true)
  } finally {
    await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.destroy(), coverId)
  }
})

test('right-clicking a list row while the live browser is open shows only the profile and deletes nothing', async () => {
  const row = list.getByTestId(`list-row-${ids[0]}`)
  await row.locator('button').click({ button: 'right' })
  const sheet = list.getByTestId('profile-sheet')
  await expect(sheet).toBeVisible()
  await expect(sheet.getByTestId('profile-chat')).toBeVisible()
  await expect(list.getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0)
  await expect(list.locator('.sidebar-menu, .sidebar-folder-head')).toHaveCount(0)
  await sheet.press('Escape')
  await expect(sheet).toHaveCount(0)
  await expect(row).toBeVisible()
  expect((await list.evaluate(() => window.engram.botsList())).map(bot => bot.id)).toEqual(expect.arrayContaining(ids))
  await expect(room.getByRole('dialog')).toHaveCount(0)
  await expect(pane().getByTestId('native-browser-surface')).toBeVisible()
  await windowPng(app, room, join(tmp, 'release-0710-split.png'))
})

test('a small window keeps the opened page in the chat\'s place, leaves it behind the work chip after going back, opens it full without a dialog and retains the page', async () => {
  await showBot(0, 960, 820)
  const chip = room.getByTestId('work-chip'), panel = room.getByTestId('work-panel'), preview = panel.getByTestId('preview-card')
  await expect(pane()).toHaveAttribute('data-mode', 'full')
  await room.getByTestId('web-pane-back').click()
  await expect(pane()).toHaveCount(0)
  await expect(chip).toBeVisible()
  await expect(panel).toHaveCount(0)
  await chip.click()
  await expect(panel).toHaveAttribute('data-mode', 'sheet')
  await expect(preview).toBeVisible()
  await room.getByTestId('work-panel-close').click()
  await expect(preview.locator('canvas')).toHaveCount(0)
  expect((await chip.boundingBox())!.height).toBeLessThan(45)
  await chip.click()
  await room.getByTestId('work-panel-bigger').click()
  await expect(room.getByTestId('mission-browser-dialog')).toHaveCount(0)
  await expect(room.getByRole('dialog')).toHaveCount(0)
  await expect(pane()).toHaveAttribute('data-mode', 'full')
  await expect(pane().getByTestId('native-browser-surface')).toBeVisible()
  const first = browser.contexts()[0]!.pages().find(page => page.url().startsWith(`${url}/?pane=0`))!
  await expectTiled(room)
  await expect.poll(async () => Math.abs(await first.evaluate(() => innerHeight) - (await pane().getByTestId('native-browser-surface').boundingBox())!.height)).toBeLessThanOrEqual(8)
  await first.getByRole('textbox', { name: 'Entry' }).fill('Full page keeps this 한글')
  await windowPng(app, room, join(tmp, 'split-browser-modal.png'))
  await room.getByTestId('web-pane-back').click()
  await expect(pane()).toHaveCount(0)
  await expect(panel).toHaveCount(0)
  await expectChatClear(room)
  await chip.click()
  await expect(preview).toBeVisible()
  await expect(preview.locator('canvas[data-painted]')).toBeVisible()
  await expect(first.getByRole('textbox', { name: 'Entry' })).toHaveValue('Full page keeps this 한글')
  await expect.poll(() => preview.locator('canvas').evaluate((canvas: HTMLCanvasElement) => canvas.width / canvas.height)).toBeCloseTo(await first.evaluate(() => innerWidth / innerHeight), 1)
  await room.getByTestId('work-panel-close').click()
  await expect(preview.locator('canvas')).toHaveCount(0)
  await windowPng(app, room, join(tmp, 'browser-minimized.png'))
  await chip.click()
})
