import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { appendBotTurn, createBot, initVault, resetBotsToV2, type VaultPaths } from 'core'
import { createServer, type Server } from 'node:http'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, sendEngramEvent, windowSize } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'

test.describe.configure({ mode: 'serial' })
const tmp = fileURLToPath(new URL('../../../tmp/', import.meta.url))
let app: ElectronApplication, list: Page, page: Page, server: Server, url: string, lane: string, shots: string, paths: VaultPaths

test.beforeAll(async () => {
  await mkdir(tmp, { recursive: true })
  const vault = await mkdtemp(join(tmp, 'e2e-preview-vault-'))
  paths = await initVault(vault, { git: false })
  await resetBotsToV2(paths)
  lane = `bot-${(await createBot(paths, { name: 'Browser preview' })).id}`
  shots = await mkdtemp(join(tmp, 'browser-preview-shots-'))
  server = createServer((_req, response) => {
    response.setHeader('content-type', 'text/html')
    response.end('<html><title>Preview fixture</title><style>body{font:18px sans-serif;margin:24px;background:#f8fafc}h1{color:#30465c}article{margin:16px 0;padding:24px;background:white;border-radius:12px}</style><h1>Weekly work summary</h1><article>Monday · Service development</article><article>Tuesday · Issue review</article><button onclick="this.textContent=\'Clicked\'">Website button</button></html>')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No fixture port')
  url = `http://127.0.0.1:${address.port}/`
  app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: await mkdtemp(join(tmp, 'e2e-preview-profile-')),
    ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_BROWSER_EXTERNAL: '0',
  } })
  list = await listWindow(app)
  page = await roomWindow(app, lane.slice(4))
  await windowSize(app, page, 1400, 900)
  await app.evaluate(({ BrowserWindow }, url) => BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === url)!.show(), page.url())
})
test.afterAll(async () => {
  try { await closeTestApp(app) } finally {
    server?.closeAllConnections()
    await new Promise<void>(resolve => server?.close(() => resolve()))
  }
})

test('page work with no website open shows no browser card beside the chat', async () => {
  await expect(list.locator('[data-testid=welcome-web], [data-testid=composer-web], [data-testid=preview-card], [data-testid=web-pane]')).toHaveCount(0)
  const empty = await list.evaluate(async () => (await window.engram.botCreate({ name: 'Empty browser', purpose: '' })).id)
  const room = await roomWindow(app, empty)
  await windowSize(app, room, 970, 730)
  await expect(room.getByTestId('bots-input')).toBeVisible()
  await expect(room.getByTestId('composer-web')).toHaveCount(0)
  await sendEngramEvent(app, { type: 'bot:step', channel: `bot-${empty}`, line: 'open_page: page' })
  await room.waitForTimeout(1000)
  await expect(room.getByTestId('preview-card')).toHaveCount(0)
  await expect(room.getByTestId('preview-card-collapsed')).toHaveCount(0)
  await expect(room.locator('.preview-card-state')).toHaveCount(0)
  await expect(room.getByTestId('web-pane')).toHaveCount(0)
})

test('automatic work keeps chat wide and switches between preview, split and full without navigation', async () => {
  await sendEngramEvent(app, { type: 'bot:working', channel: lane, working: true })
  await sendEngramEvent(app, { type: 'bot:step', channel: lane, line: 'read_open_page: Weekly summary' })
  await page.evaluate(async ({ lane, url }) => window.engram.agentGo(url, lane), { lane, url })
  const preview = page.locator('.preview-card')
  await expect(preview).toBeVisible()
  await expect(page.getByTestId('native-browser-surface')).toHaveCount(0)
  const expandPreview = page.getByTestId('preview-card-collapsed')
  if (await expandPreview.isVisible()) await expandPreview.click()
  await expect(preview.locator('canvas')).toHaveAttribute('data-painted', '', { timeout: 60000 })
  await expect.poll(() => preview.locator('canvas').evaluate(element => {
    const canvas = element as HTMLCanvasElement
    const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
    let ink = 0
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i]! < 90 && pixels[i + 1]! < 110 && pixels[i + 2]! < 140) ink++
    return ink
  }), { timeout: 15000 }).toBeGreaterThan(100)
  await expect(page.getByTestId('live-address')).toHaveCount(0)
  const main = await page.locator('.bots-main').boundingBox(), chat = await page.locator('.bots-chat').boundingBox()
  expect(Math.abs(main!.width - chat!.width)).toBeLessThan(2)
  await page.screenshot({ path: join(shots, 'preview-light.png') })
  await preview.getByRole('button', { name: 'Open browser beside chat', exact: true }).click()
  await expect(page.getByTestId('live-address')).toHaveValue(url)
  if (process.platform === 'win32') await expect(page.getByTestId('native-browser-surface')).toBeVisible()
  else await expect(page.getByTestId('web-pane').locator('canvas[data-painted]')).toBeVisible()
  await windowSize(app, page, 970, 730)
  await expect(preview).toBeVisible()
  await expect(page.getByTestId('live-address')).toHaveCount(0)
  await windowSize(app, page, 1400, 900)
  await expect(page.getByTestId('live-address')).toHaveValue(url)
  await page.getByRole('button', { name: 'Back to the small preview' }).click()
  await preview.getByRole('button', { name: /Open (browser beside chat|full browser)/, exact: true }).click()
  if (await page.getByTestId('web-pane-expand').getAttribute('aria-label') === 'Make the page bigger') await page.getByTestId('web-pane-expand').click()
  await expect(page.getByTestId('web-pane')).toHaveClass(/expanded/)
  await expect(page.locator('.bots-chat')).toBeHidden()
  await page.getByRole('button', { name: 'Show the chat beside the page' }).click()
  await expect(page.locator('.bots-chat')).toBeVisible()
  await expect(page.getByTestId('live-address')).toHaveValue(url)
  await page.getByRole('button', { name: 'Back to the small preview' }).click()
  await expect(preview.locator('.preview-card-actions button')).toHaveCount(3)
  await preview.getByRole('button', { name: 'Collapse preview', exact: true }).click()
  await expect(preview.locator('canvas')).toHaveCount(0)
  await page.getByTestId('preview-card-collapsed').click()
  await expect(preview.locator('canvas[data-painted]')).toBeVisible()
  await expect(preview.getByText('Open browser', { exact: true })).toHaveCount(0)
  await preview.getByRole('button', { name: 'Hide preview', exact: true }).click()
  await expect(preview).toHaveCount(0)
  await page.getByTestId('preview-card-reopen').click()
  await preview.getByRole('button', { name: 'Open browser beside chat', exact: true }).click()
  await page.getByRole('button', { name: 'Back to the small preview' }).click()
  await expect(preview.locator('canvas')).toHaveAttribute('data-painted', '')
  await preview.getByRole('button', { name: 'Open browser beside chat', exact: true }).click()
  if (await page.getByTestId('web-pane-expand').isVisible()) await page.getByTestId('web-pane-expand').click()
  await sendEngramEvent(app, { type: 'press:ask', channel: lane, words: 'Submit report', host: 'example.com' })
  await expect(page.getByTestId('press-ask')).toBeVisible()
  await expect(page.getByTestId('preview-card')).toBeVisible()
  await sendEngramEvent(app, { type: 'bot:working', channel: lane, working: false })
  await expect(page.getByTestId('preview-card')).toBeVisible()
})

test('small windows show the page as a preview and expand only on request', async () => {
  await sendEngramEvent(app, { type: 'bot:working', channel: lane, working: true })
  await sendEngramEvent(app, { type: 'bot:working', channel: lane, working: false })
  await windowSize(app, page, 970, 730)
  const preview = page.locator('.preview-card')
  const collapsed = page.getByTestId('preview-card-collapsed')
  if (await collapsed.isVisible()) await collapsed.click()
  await preview.getByRole('button', { name: 'Hide preview', exact: true }).click()
  await expect(preview).toHaveCount(0)
  await expect(page.getByTestId('web-pane')).toHaveCount(0)
  await page.getByTestId('preview-card-reopen').click()
  await expect(preview).toBeVisible()
  await expect(preview).toHaveCSS('animation-name', 'preview-card-in')
  await expect(page.getByTestId('live-address')).toHaveCount(0)
  const main = await page.locator('.bots-main').boundingBox(), chat = await page.locator('.bots-chat').boundingBox()
  expect(Math.abs(main!.width - chat!.width)).toBeLessThan(2)
  await preview.getByRole('button', { name: /Open (browser beside chat|full browser)/, exact: true }).click()
  if (await page.getByTestId('web-pane-expand').getAttribute('aria-label') === 'Make the page bigger') await page.getByTestId('web-pane-expand').click()
  await expect(page.getByTestId('web-pane')).toHaveClass(/expanded/)
  await expect(page.getByTestId('live-address')).toHaveValue(url)
  await page.getByRole('button', { name: 'Back to the small preview' }).click()
  await expect(preview).toBeVisible()
  const expandPreview = page.getByTestId('preview-card-collapsed')
  if (await expandPreview.isVisible()) await expandPreview.click()
  await expect(preview.locator('canvas')).toHaveAttribute('data-painted', '', { timeout: 60000 })
  await expect(preview).toHaveCSS('opacity', '1')
  await page.screenshot({ path: join(shots, 'preview-compact.png') })
})

test('preview stays within a narrow window, stays above the thread and supports dark and reduced-motion modes', async () => {
  const picture = page.locator('.preview-card canvas')
  await expect(picture).toHaveAttribute('data-painted', '')
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
  await page.screenshot({ path: join(shots, 'preview-dark.png') })
  await windowSize(app, page, 620, 800)
  await expect(page.locator('.app-sidebar, [data-testid=app-sidebar]')).toHaveCount(0)
  await sendEngramEvent(app, { type: 'press:ask', channel: lane, words: 'Submit report', host: 'example.com' })
  const preview = page.getByTestId('preview-card')
  await expect(page.getByTestId('preview-card')).toBeVisible()
  await page.getByTestId('press-ask').getByRole('button', { name: 'Go ahead', exact: true }).click({ trial: true })
  await expect(page.locator('.preview-card-bar')).toHaveCount(0)
  const bounds = (await preview.boundingBox())!, main = (await page.locator('.bots-chat').boundingBox())!
  const thread = (await page.getByTestId('bots-thread').boundingBox())!
  expect(bounds.x).toBeGreaterThanOrEqual(main.x)
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(main.x + main.width + 1)
  expect(bounds.y).toBeGreaterThanOrEqual(main.y)
  expect(bounds.y).toBeLessThanOrEqual(thread.y + thread.height / 2)
  const covered = await page.evaluate(() => {
    const card = document.querySelector('[data-testid="preview-card"]')!.getBoundingClientRect()
    const view = document.querySelector('[data-testid="bots-thread"]')!.getBoundingClientRect()
    return [...document.querySelectorAll('[data-testid="bots-thread"] .bubble-msg')].map(node => node.getBoundingClientRect())
      .filter(box => box.bottom > view.top && box.top < view.bottom)
      .map(box => Math.max(0, Math.min(box.right, card.right) - Math.max(box.left, card.left)) * Math.max(0, Math.min(box.bottom, card.bottom) - Math.max(box.top, card.top)))
  })
  expect(Math.max(0, ...covered)).toBeLessThanOrEqual(1)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(preview).toHaveCSS('animation-name', 'none')
  await page.screenshot({ path: join(shots, 'preview-narrow.png') })
  console.log(`Browser preview screenshots: ${shots}`)
})


test('finished work keeps its preview expanded with the last screen', async () => {
  await sendEngramEvent(app, { type: 'bot:working', channel: lane, working: true })
  await sendEngramEvent(app, { type: 'bot:step', channel: lane, line: 'read_open_page: Final page' })
  await expect(page.locator('.preview-card')).toBeVisible()
  await appendBotTurn(paths, lane.slice(4), { role: 'assistant', text: 'The result is ready to read.', at: new Date().toISOString() })
  await windowSize(app, page, 1400, 900)
  await sendEngramEvent(app, { type: 'chat:done', channel: lane, text: 'The result is ready to read.' })
  await sendEngramEvent(app, { type: 'bot:working', channel: lane, working: false })
  await expect(page.getByTestId('bots-thread')).toContainText('The result is ready to read.')
  await expect(page.getByTestId('preview-card')).toBeVisible()
  await expect(page.getByTestId('preview-card')).toContainText('Last snapshot')
  await page.screenshot({ path: join(shots, 'preview-finished.png') })
  await expect(page.locator('.preview-card canvas')).toHaveAttribute('data-painted', '')
})


test('status notices leave the conversation composer unobscured', async () => {
  expect(await page.evaluate(() => CSS.supports('top', 'calc(anchor(--status-banner bottom, 44px) + 8px)'))).toBe(true)
  await page.addStyleTag({ content: '.connect-banner { min-height: 80px }' })
  await expect(page.locator('[data-testid^="mission-layout-"]')).toHaveCount(0)
  for (const width of [1280, 620]) {
    await windowSize(app, page, width, 850)
    console.info('NOTICE_VIEWPORT', { requestedWidth: width, ...await page.evaluate(() => ({ actualWidth: innerWidth, actualHeight: innerHeight })) })
    await page.mouse.move(1, await page.evaluate(() => innerHeight - 2))
    await expect(page.locator('.toast')).toHaveCount(0)
    await sendEngramEvent(app, { type: 'task:notice', message: 'The current task is paused.', foreground: { lane, app: `Notes ${width}` } })
    await expect(page.locator('.toast')).toBeVisible()
    const composer = page.locator('.bots-write')
    await expect(composer).toBeVisible()
    await expect.poll(async () => {
      const notice = (await page.locator('.toast').boundingBox())!
      const input = (await composer.boundingBox())!
      return notice.y + notice.height <= input.y || notice.x + notice.width <= input.x || notice.x >= input.x + input.width
    }).toBe(true)
    for (const banner of await page.locator('.connect-banner').all()) await expect(banner).toBeVisible()
    const toast = (await page.locator('.toast').boundingBox())!
    expect(Math.round(toast.y)).toBe(16)
    expect(toast.x).toBeGreaterThanOrEqual(0)
    expect(toast.x + toast.width).toBeLessThanOrEqual(await page.evaluate(() => innerWidth) + 1)
    await expect(page.locator('.toast')).toHaveCSS('pointer-events', 'none')
    await page.screenshot({ path: join(shots, `notice-${width}.png`) })
  }
})
