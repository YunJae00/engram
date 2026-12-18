import { expect, test, chromium, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { checkMissionLiveView } from './live-view-mission-fixture.js'
import { closeTestApp, expandPreview, sendEngramEvent, windowSize, windowPng } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'
import { createBot, initVault, resetBotsToV2 } from 'core'
import { createServer, type Server } from 'node:http'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

test.describe.configure({ mode: 'serial' })

const REPO_TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const MAIN_ENTRY = fileURLToPath(new URL('../out/main/index.js', import.meta.url))

let app: ElectronApplication
let page: Page
let list: Page
const sized = new Set<Page>()
let server: Server
let siteUrl: string
let browserPort: number
let userData: string
const requests = new Map<string, number>()

test.beforeAll(async () => {
  await mkdir(REPO_TMP, { recursive: true })
  const root = await mkdtemp(join(REPO_TMP, 'e2e-live-'))
  userData = await mkdtemp(join(REPO_TMP, 'e2e-live-userdata-'))
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'en' }))
  const paths = await initVault(root, { git: false })
  await resetBotsToV2(paths)
  await createBot(paths, { name: 'Watching', purpose: '' })

  server = createServer((req, res) => {
    requests.set(req.url ?? '/', (requests.get(req.url ?? '/') ?? 0) + 1)
    res.setHeader('content-type', 'text/html')
    if (req.url?.startsWith('/typed'))
      res.end(
        '<html><head><title>Typed</title></head><body>' +
          '<a href="/clicked" style="position:fixed;left:0;top:0;width:100%;height:40%;display:block;background:#dfe">Back</a>' +
          '<main style="margin-top:45%"><h1>Typed</h1></main></body></html>',
      )
    else if (req.url === '/scroll') res.end('<html><body style="margin:0"><div style="height:3000px;background:rgb(240,40,40)"></div><div style="height:6000px;background:rgb(30,80,220)"></div><script>window.wheels=[];addEventListener("wheel",e=>wheels.push([e.deltaX,e.deltaY,e.clientX,e.clientY]),{passive:true})</script></body></html>')
    else if (req.url === '/motion') res.end('<html><body><h1>Sharp moving page</h1><div id="box" style="width:200px;height:200px;background:#3478f6"></div><script>function move(t){document.getElementById("box").style.transform="translateX("+(t/5%500)+"px)";requestAnimationFrame(move)}requestAnimationFrame(move)</script></body></html>')
    else if (req.url === '/clicked' || req.url === '/popup') res.end('<html><head><title>Clicked</title></head><body><main><h1>Clicked</h1></main></body></html>')
    else
      res.end(
        '<html><head><title>Form</title></head><body style="min-height:4000px"><main><h1>Form</h1>' +
          '<form action="/typed"><input name="q" aria-label="Query" style="position:fixed;left:0;top:0;width:100%;height:40%;font-size:40px"/></form>' +
          '<a href="/popup" target="_blank" style="position:fixed;left:0;top:50%;width:100%;height:30%;display:block">Open popup</a></main></body></html>',
      )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('the local site did not start')
  siteUrl = `http://127.0.0.1:${address.port}/`
  const portProbe = createServer()
  await new Promise<void>((resolve) => portProbe.listen(0, '127.0.0.1', resolve))
  const probeAddress = portProbe.address()
  if (!probeAddress || typeof probeAddress === 'string') throw new Error('no browser test port')
  browserPort = probeAddress.port
  await new Promise<void>((resolve) => portProbe.close(() => resolve()))

  app = await electron.launch({
    args: [MAIN_ENTRY, '--no-sandbox'],
    env: {
      ...process.env,
      ENGRAM_VAULT: root,
      ENGRAM_USERDATA: userData,
      ENGRAM_NO_GIT: '1',
      ENGRAM_NO_AUTOTIDY: '1',
      ENGRAM_ENGINE: 'none',
      ENGRAM_HIDDEN: '1',
      ENGRAM_AGENT_CDP: String(browserPort),
      ENGRAM_BROWSER_EXTERNAL: '1',
    },
  })
  list = await listWindow(app, 60_000)
  list.on('pageerror', (err) => console.error('[renderer pageerror]', err))
})

async function openRoom(name: string): Promise<Page> {
  const id = await list.evaluate(async (one) => (await window.engram.botsList()).find((bot) => bot.name === one)!.id, name)
  const room = await roomWindow(app, id, 60_000)
  if (!sized.has(room)) {
    sized.add(room)
    await windowSize(app, room, 1400, 900)
    room.on('pageerror', (err) => console.error('[renderer pageerror]', err))
  }
  page = room
  return room
}

test.afterAll(async () => {
  try { await closeTestApp(app) } catch (error) {
    console.log('shutdown log', await readFile(join(userData, 'logs/quit.log'), 'utf8').then(log => log.slice(-8000)).catch(() => 'unavailable'))
    throw error
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('the docked work panel watches automatic work without changing the website viewport', async () => {
  await openRoom('Watching')
  const lane = await page.evaluate(async () => `bot-${(await window.engram.botsList()).find(bot => bot.name === 'Watching')!.id}`)
  await sendEngramEvent(app, { type: 'bot:step', channel: lane, line: 'read_open_page: Form' })
  await page.evaluate(async ({ lane, url }) => window.engram.agentGo(url, lane), { lane, url: siteUrl })
  const panel = page.getByTestId('work-panel'), preview = panel.getByTestId('preview-card'), chip = page.getByTestId('work-chip')
  await expect(panel).toHaveAttribute('data-mode', 'docked')
  await expect(preview).toBeVisible()
  await expect(chip).toHaveCount(0)
  await expect(preview.locator('canvas')).toHaveAttribute('data-painted', '', { timeout: 60000 })
  await expect(page.locator('.mirror-surface')).toHaveCount(0)
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${browserPort}`)
  try {
    const website = browser.contexts()[0]!.pages().find(item => item.url() === siteUrl)!
    const viewport = await website.evaluate(() => [innerWidth, innerHeight])
    expect(viewport[0]).toBeGreaterThan(800)
    await expect(panel.locator('.work-panel-act')).toHaveCount(2)
    await page.getByTestId('work-panel-close').click()
    await expect(preview.locator('canvas')).toHaveCount(0)
    await chip.click()
    await expect(preview.locator('canvas[data-painted]')).toBeVisible()
    expect(await website.evaluate(() => [innerWidth, innerHeight])).toEqual(viewport)
    await page.getByTestId('work-panel-bigger').click()
    await expect(page.getByTestId('live-address')).toHaveValue(siteUrl)
    await expect(website.getByRole('textbox', { name: 'Query' })).toHaveValue('')
    await windowPng(app, page, join(REPO_TMP, 'floating-mirror.png'))
  } finally { await browser.close() }
})

test('browser controls navigate history and reload the website; the page pane lists only the bot\'s own page as a tab, with no new-tab or bookmark control', async () => {
  await openRoom('Watching')
  const lane = await page.evaluate(async () => `bot-${(await window.engram.botsList()).find((bot) => bot.name === 'Watching')!.id}`)
  await page.evaluate(async ({ lane, url }) => {
    await window.engram.agentGo(url, lane)
    await window.engram.agentGo(`${url}clicked`, lane)
  }, { lane, url: siteUrl })
  const pane = page.getByTestId('web-pane')
  await expect(pane).toBeVisible({ timeout: 60000 })
  await expect(pane.getByRole('button', { name: 'Back', exact: true })).toBeEnabled()
  await pane.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(page.getByTestId('live-address')).toHaveValue(siteUrl)
  await pane.getByRole('button', { name: 'Forward', exact: true }).click()
  await expect(page.getByTestId('live-address')).toHaveValue(`${siteUrl}clicked`)
  const before = requests.get('/clicked') ?? 0
  await pane.getByRole('button', { name: 'Reload page', exact: true }).click()
  await expect.poll(() => requests.get('/clicked') ?? 0).toBeGreaterThan(before)
  await expect(pane.getByTestId('live-reset')).toHaveCount(0)
  await expect(pane.getByRole('button', { name: /bookmark/i })).toHaveCount(0)
  await expect(pane.getByRole('tab')).toHaveCount(1)
  await expect(pane.getByRole('tab', { selected: true })).toHaveCount(1)
  await expect(pane.getByRole('button', { name: /new tab/i })).toHaveCount(0)
  await expect(page.getByTestId('live-address')).toHaveValue(`${siteUrl}clicked`)
})

test('the mirror is watchable and acted in: the address, the keys and the clicks all reach the window', async () => {
  await openRoom('Watching')
  await page.evaluate(() => window.engram.agentWatch(true))
  await page.evaluate((url) => window.engram.agentGo(url), siteUrl)
  await expect(page.getByTestId('web-pane')).toBeVisible({ timeout: 60_000 })
  await page.getByTestId('live-address').fill(siteUrl)
  await page.getByTestId('live-address').press('Enter')
  await expect(page.getByTestId('live-address')).not.toHaveValue('')
  await expect(page.getByTestId('live-address')).toHaveValue(siteUrl, { timeout: 20_000 })
  const stage = page.getByTestId('web-pane').locator('.mirror-surface')
  await expect(stage.locator('canvas[data-painted]')).toBeVisible({ timeout: 15_000 })

  const screen = stage.locator('canvas[data-painted]')
  const box = (await screen.boundingBox())!
  await screen.click({ position: { x: box.width / 2, y: box.height * 0.2 } })
  await page.keyboard.type('hello')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('live-address')).toHaveValue(`${siteUrl}typed?q=hello`, { timeout: 15_000 })

  await screen.click({ position: { x: box.width / 2, y: box.height * 0.2 } })
  await expect(page.getByTestId('live-address')).toHaveValue(`${siteUrl}clicked`, { timeout: 15_000 })
})

test('each bot keeps its own page in its own room window and its list row opens that room', async () => {
  await checkMissionLiveView(app, list, siteUrl, browserPort, REPO_TMP)
})

test('a saved wide page panel becomes a preview on a compact window', async () => {
  await openRoom('Watching')
  await page.evaluate(() => localStorage.setItem('engram.webpane.width', '1200'))
  await page.reload()
  await page.setViewportSize({ width: 948, height: 760 })
  await expect(page.getByTestId('room-view')).toBeVisible({ timeout: 60_000 })
  await expandPreview(page)
  await expect(page.getByTestId('preview-card')).toBeVisible({ timeout: 30_000 })

  await expect(page.getByTestId('preview-card')).toHaveCSS('transform', 'none')
  await expect(page.locator('.preview-card')).toBeVisible()
  await expect(page.getByTestId('live-address')).toHaveCount(0)
  const [mainBox, paneBox, chatBox] = await Promise.all([
    page.locator('.bots-main').boundingBox(),
    page.getByTestId('preview-card').boundingBox(),
    page.locator('.bots-chat').boundingBox(),
  ])
  expect(paneBox!.x).toBeGreaterThanOrEqual(mainBox!.x)
  expect(paneBox!.x + paneBox!.width).toBeLessThanOrEqual(mainBox!.x + mainBox!.width + 1)
  expect(Math.abs(chatBox!.width - mainBox!.width)).toBeLessThan(2)
  await page.setViewportSize({ width: 1400, height: 900 })
  await expect(page.getByTestId('live-address')).toBeVisible()
})

test('window and chat handoffs preserve independent input, composition and monitoring', async () => {
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${browserPort}`)
  try {
    const context = browser.contexts()[0]!
    const pages = context.pages().filter((one) => one.url().startsWith(siteUrl))
    expect(pages).toHaveLength(4)
    const windowIds = await Promise.all(pages.map(async (one) => {
      const cdp = await context.newCDPSession(one)
      try { return (await cdp.send('Browser.getWindowForTarget')).windowId } finally { await cdp.detach() }
    }))
    expect(new Set(windowIds).size).toBe(4)
    const bots = await page.evaluate(() => window.engram.botsList())
    const first = bots.find((bot) => bot.name === 'Watching')!
    const second = bots.find((bot) => bot.name === 'Parallel watch')!
    await page.evaluate(async ({ url, first, second }) => {
      await Promise.all([
        window.engram.agentGo(`${url}?lane=first`, `bot-${first}`),
        window.engram.agentGo(`${url}?lane=second`, `bot-${second}`),
      ])
    }, { url: siteUrl, first: first.id, second: second.id })
    await expect.poll(() => context.pages().map((one) => one.url())).toEqual(expect.arrayContaining([`${siteUrl}?lane=first`, `${siteUrl}?lane=second`]))
    const firstPage = context.pages().find((one) => one.url() === `${siteUrl}?lane=first`)!
    const secondPage = context.pages().find((one) => one.url() === `${siteUrl}?lane=second`)!
    await expect(firstPage.locator('input')).toBeVisible()
    await expect(secondPage.locator('input')).toBeVisible()
    const clickInput = async () => {
      const canvas = page.getByTestId('web-pane').locator('canvas[data-painted]')
      await expect(canvas).toBeVisible()
      const point = await canvas.evaluate((node) => {
        const surface = node as HTMLCanvasElement, box = surface.getBoundingClientRect()
        const scale = Math.min(box.width / surface.width, box.height / surface.height)
        return { x: box.width / 2, y: (box.height - surface.height * scale) / 2 + surface.height * scale * 0.2 }
      })
      await canvas.click({ position: point })
    }
    await openRoom('Watching')
    await expect(page.getByTestId('live-address')).toHaveValue(`${siteUrl}?lane=first`)
    await clickInput()
    const keys = page.getByTestId('web-pane').locator('.live-keys')
    await keys.evaluate((node) => {
      node.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }))
      node.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: '한글' }))
      node.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '한글' }))
    })
    await page.keyboard.insertText(' 입력 123')
    await expect(firstPage.locator('input')).toHaveValue('한글 입력 123')
    for (let turn = 0; turn < 3; turn++) {
      await openRoom('Parallel watch')
      await openRoom('Watching')
    }
    await openRoom('Parallel watch')
    await expect(page.getByTestId('live-address')).toHaveValue(`${siteUrl}?lane=second`)
    await clickInput()
    await page.evaluate((id) => window.engram.agentInput({ kind: 'text', text: 'stale' }, `bot-${id}`), first.id)
    await page.keyboard.type('second')
    await expect(secondPage.locator('input')).toHaveValue('second')
    await expect(firstPage.locator('input')).toHaveValue('한글 입력 123')
    await firstPage.evaluate(() => window.scrollTo(0, 360))
    await secondPage.evaluate(() => window.scrollTo(0, 720))
    for (let turn = 0; turn < 3; turn++) {
      await openRoom('Watching')
      await expect(page.getByTestId('live-address')).toHaveValue(`${siteUrl}?lane=first`)
      await openRoom('Parallel watch')
      await expect(page.getByTestId('live-address')).toHaveValue(`${siteUrl}?lane=second`)
      await expect(page.getByTestId('web-pane').locator('canvas[data-painted]')).toBeVisible()
    }
    await clickInput()
    await page.keyboard.press('End')
    await page.keyboard.insertText(' 유지')
    await expect(secondPage.locator('input')).toHaveValue('second 유지')
    expect(await firstPage.evaluate(() => window.scrollY)).toBe(360)
    expect(await secondPage.evaluate(() => window.scrollY)).toBe(720)
    const opened = secondPage.waitForEvent('popup')
    await secondPage.getByRole('link', { name: 'Open popup' }).click()
    const popup = await opened
    await expect(page.getByTestId('live-address')).toHaveValue(`${siteUrl}popup`)
    await popup.close()
    await expect(page.getByTestId('live-address')).toHaveValue(`${siteUrl}?lane=second`)
    await expect(secondPage.locator('input')).toHaveValue('second 유지')
    const status = () => page.getByTestId('web-pane').getByTestId('web-work-status')
    await expect(status()).toHaveAttribute('data-held', 'true')
    await status().getByTestId('web-hand-back').click()
    await expect(status()).not.toHaveAttribute('data-held', 'true')
    await openRoom('Watching')
    await expect(status()).toHaveAttribute('data-held', 'true')
    await status().getByTestId('web-hand-back').click()
    await expect(status()).not.toHaveAttribute('data-held', 'true')
    expect(await page.evaluate(() => window.engram.agentTaken())).toEqual([])
  } finally { await browser.close() }
})

test('web phases auto-open only their own conversation and folds never leak across chats', async () => {
  const bots = await page.evaluate(() => window.engram.botsList())
  const first = `bot-${bots.find((bot) => bot.name === 'Watching')!.id}`
  const second = `bot-${bots.find((bot) => bot.name === 'Parallel watch')!.id}`
  await app.evaluate(({ ipcMain }, lanes) => {
    ipcMain.removeHandler('chat:active')
    ipcMain.handle('chat:active', () => lanes)
  }, [first, second])
  for (const name of ['Parallel watch', 'Watching']) {
    await openRoom(name)
    await page.reload()
    await expect(page.getByTestId('room-view')).toBeVisible()
  }
  const step = (channel: string, tool: string) => sendEngramEvent(app, { type: 'bot:step', channel, line: `${tool}: page` })
  const pane = () => page.getByTestId('web-pane')
  await expect(pane()).toBeVisible()
  await page.getByTestId('web-pane-fold').click()
  await expect(pane()).toHaveCount(0)
  await step(first, 'open_page')
  await expandPreview(page)
  await expect(page.getByTestId('preview-card')).toBeVisible()
  await page.getByTestId('work-panel-bigger').click()
  await expect(pane().getByTestId('web-work-status')).toHaveAttribute('aria-hidden', 'false')
  await expect(pane()).toHaveAttribute('data-work', 'working')
  await expect(page.getByTestId('live-address')).toHaveValue(`${siteUrl}?lane=first`)
  await pane().getByTestId('web-take-over').click()
  await expect(pane().getByTestId('web-work-status')).toContainText('The page is yours')
  await pane().getByTestId('web-hand-back').click()
  await expect(pane().getByTestId('web-work-status')).toContainText('Working on this page')
  await page.getByTestId('web-pane-fold').click()
  await expect(pane()).toHaveCount(0)
  await step(second, 'read_open_page')
  await expect(pane()).toHaveCount(0)
  await openRoom('Parallel watch')
  await expandPreview(page)
  await expect(page.getByTestId('preview-card')).toBeVisible()
  await page.getByTestId('work-panel-bigger').click()
  await expect(page.getByTestId('live-address')).toHaveValue(`${siteUrl}?lane=second`)
  await expect(pane().getByTestId('web-work-status')).toContainText('Working on this page')
  await windowPng(app, page, join(REPO_TMP, 'web-work-visibility.png'))
  await openRoom('Watching')
  await expect(pane()).toHaveCount(0)
  await step(first, 'scroll')
  await expect(pane()).toHaveCount(0)
  await step(first, 'excel_write')
  await step(first, 'open_page')
  await page.getByTestId('work-panel-bigger').click()
  await expect(pane()).toBeVisible()
  await expect(page.getByTestId('live-address')).toHaveValue(`${siteUrl}?lane=first`)
  await step(first, 'excel_write')
  await expect(pane().getByTestId('web-work-status')).toHaveAttribute('aria-hidden', 'true')
  await expect(pane()).toBeVisible()
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${browserPort}`)
  try {
    const web = browser.contexts()[0]!.pages().find(one => one.url() === `${siteUrl}?lane=first`)!
    await web.goto('about:blank')
    await expect(page.getByTestId('mission-browser-dialog')).toHaveCount(0)
    await expect(pane().locator('.browser-start')).toBeVisible()
    await expect(pane().locator('canvas')).toHaveCount(0)
    await web.goto(`${siteUrl}?lane=first`)
    await expect(pane().locator('canvas[data-painted]')).toBeVisible()
  } finally { await browser.close() }
})
