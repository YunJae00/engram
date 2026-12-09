import { expect, test, _electron as electron } from '@playwright/test'
import { appendBotTurn, createBot, initVault, resetBotsToV2 } from 'core'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, sendEngramEvent, windowSize } from './navigation.js'
import { listWindow, shownRoom } from './room-window.mjs'

const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
async function launchStreamFixture() {
  await mkdir(TMP, { recursive: true })
  const paths = await initVault(await mkdtemp(join(TMP, 'app-stream-')), { git: false })
  await resetBotsToV2(paths)
  const bot = await createBot(paths, { name: 'Stream fixture' })
  await appendBotTurn(paths, bot.id, { role: 'assistant', text: 'Ready.', at: new Date().toISOString() })
  const lane = `bot-${bot.id}`
  const app = await electron.launch({
    args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
    env: { ...process.env, ENGRAM_VAULT: paths.root, ENGRAM_USERDATA: await mkdtemp(join(TMP, 'app-stream-user-')), ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1' },
  })
  try {
    const page = await listWindow(app)
    await page.addInitScript(() => {
      const counts = { opened: 0, closed: 0 }
      Object.assign(window, { streamCounts: counts })
      navigator.mediaDevices.getDisplayMedia = async () => {
        counts.opened++
        const canvas = document.createElement('canvas')
        canvas.width = 320; canvas.height = 200
        const context = canvas.getContext('2d')!
        const stream = canvas.captureStream(24)
        let frame = 0
        const timer = setInterval(() => { context.fillStyle = `rgb(${frame++ % 255}, 80, 120)`; context.fillRect(0, 0, 320, 200) }, 40)
        stream.getVideoTracks()[0]!.addEventListener('ended', () => clearInterval(timer))
        const track = stream.getVideoTracks()[0]!
        const stop = track.stop.bind(track)
        track.stop = () => { counts.closed++; clearInterval(timer); stop() }
        return stream
      }
    })
    await app.evaluate(({ ipcMain }, lane) => {
      const handlers: Record<string, () => unknown> = {
        'desktop:available': () => true, 'desktop:bindings': () => [],
        'desktop:previews': () => [{ id: `${lane}:window:42:0`, lane, title: 'Owned stream', at: Date.now(), captureState: 'waiting' }],
        'desktop:prepare': () => 'owned-fixture', 'desktop:cancelCapture': () => undefined,
      }
      for (const [channel, handler] of Object.entries(handlers)) { ipcMain.removeHandler(channel); ipcMain.handle(channel, handler) }
    }, lane)
    await page.reload()
    await page.getByTestId(`list-row-${bot.id}`).click()
    await shownRoom(page, bot.id)
    await expect(page.getByTestId('room-view')).toBeVisible()
    await app.evaluate(({ BrowserWindow }, url) => BrowserWindow.getAllWindows().find(one => one.webContents.getURL() === url)!.showInactive(), page.url())
    await expect.poll(() => page.evaluate(() => document.visibilityState)).toBe('visible')
    await windowSize(app, page, 1440, 800)
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1440)
    await page.getByTestId('bots-input').focus()
    return { app, page, lane, bot }
  } catch (error) { await closeTestApp(app); throw error }
}
test('paints an owned app stream within two seconds of binding and keeps it after the turn', async () => {
  const { app, page, lane } = await launchStreamFixture()
  try {
    await app.evaluate(({ ipcMain }, lane) => {
      ipcMain.removeHandler('desktop:bindings')
      ipcMain.handle('desktop:bindings', () => [{ lane, source: 'window:42:0', name: 'Owned stream', readable: true }])
    }, lane)
    await sendEngramEvent(app, { type: 'desktop:changed' })
    await sendEngramEvent(app, { type: 'bot:working', channel: lane, working: true })
    const painted = page.getByTestId('preview-card').locator('canvas[data-painted]')
    await expect(painted).toBeVisible({ timeout: 2000 })
    await expect(page.getByTestId('preview-card')).toContainText('Live')
    await expect(page.getByTestId('bots-input')).toBeFocused()
    await sendEngramEvent(app, { type: 'bot:step', channel: lane, line: 'read_open_page: Preview' })
    await sendEngramEvent(app, { type: 'agent:frame', lane, url: 'https://example.test/stream', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=', width: 320, height: 200 })
    const panel = page.getByTestId('work-panel')
    await expect(panel).toHaveAttribute('data-mode', 'docked')
    await expect(panel.getByRole('tab')).toHaveCount(2)
    await expect(panel.locator(`[role=tab][data-frame="${lane}:web:https://example.test/stream"]`)).toBeVisible()
    await expect(panel.getByRole('tab', { selected: true })).toHaveAttribute('data-frame', `${lane}:window:42:0`)
    await expect(panel.getByRole('tab', { name: 'Owned stream', exact: true })).toBeVisible()
    await expect(painted).toBeVisible()
    expect(await page.evaluate(() => (window as unknown as { streamCounts: { opened: number; closed: number } }).streamCounts)).toEqual({ opened: 1, closed: 0 })
    await panel.getByRole('tab', { name: 'Owned stream', exact: true }).press('Enter')
    await expect(painted).toBeVisible()
    expect(await page.evaluate(() => (window as unknown as { streamCounts: { opened: number; closed: number } }).streamCounts)).toEqual({ opened: 1, closed: 0 })

    await sendEngramEvent(app, { type: 'chat:done', channel: lane, text: 'Done.' })
    await sendEngramEvent(app, { type: 'bot:working', channel: lane, working: false })
    await expect(page.getByTestId('preview-card')).toContainText('Live')
    expect(await page.evaluate(() => (window as unknown as { streamCounts: { opened: number; closed: number } }).streamCounts)).toEqual({ opened: 1, closed: 0 })
    await expect(page.getByTestId('preview-card').locator('canvas[data-painted], img')).toBeVisible()
    await sendEngramEvent(app, { type: 'press:ask', channel: lane, words: 'Confirm local action', host: 'example.test' })
    await expect(page.getByTestId('preview-card')).toBeVisible()
    await expect(page.getByTestId('press-ask')).toBeVisible()
    await page.getByTestId('work-panel-close').click()
    await expect(painted).toHaveCount(0)
    await sendEngramEvent(app, { type: 'chat:done', channel: lane, text: 'Done.' })
    await expect(page.getByTestId('work-chip')).toBeVisible()
    await page.getByTestId('work-chip').click()
    await expect(painted).toBeVisible()
    await page.getByTestId('work-panel-close').click()
    await expect(painted).toHaveCount(0)
    await sendEngramEvent(app, { type: 'bot:working', channel: lane, working: true })
    await expect(painted).toBeVisible()
  } finally { await closeTestApp(app) }
})

test('rebinding the lane to another window keeps the earlier card on its own app and moves Live to the new card', async () => {
  const { app, page, lane } = await launchStreamFixture()
  const counts = () => page.evaluate(() => (window as unknown as { streamCounts: { opened: number; closed: number } }).streamCounts)
  const bind = async (source: string, name: string) => {
    await app.evaluate(({ ipcMain }, { lane, source, name }) => {
      ipcMain.removeHandler('desktop:bindings')
      ipcMain.handle('desktop:bindings', () => [{ lane, source, name, readable: true }])
    }, { lane, source, name })
    await sendEngramEvent(app, { type: 'desktop:changed' })
  }
  try {
    await bind('window:42:0', 'Owned stream')
    await sendEngramEvent(app, { type: 'bot:working', channel: lane, working: true })
    const panel = page.getByTestId('work-panel')
    const front = panel.getByTestId('preview-card')
    const selected = panel.getByRole('tab', { selected: true })
    await expect(front.locator('canvas[data-painted]')).toBeVisible({ timeout: 2000 })
    await expect(front).toContainText('Live')
    expect(await counts()).toEqual({ opened: 1, closed: 0 })
    await bind('window:43:0', 'Second app')
    await expect(selected).toHaveAttribute('data-frame', `${lane}:window:43:0`)
    await expect(front.locator('.preview-card-caption')).toContainText('Second app')
    await expect(front.locator('canvas[data-painted]')).toBeVisible({ timeout: 2000 })
    await expect(front).toContainText('Live')
    const owned = panel.getByRole('tab', { name: 'Owned stream', exact: true })
    await expect(owned).toBeVisible()
    await expect.poll(counts).toEqual({ opened: 2, closed: 1 })
    await owned.press('Enter')
    await expect(selected).toHaveAttribute('data-frame', `${lane}:window:42:0`)
    await expect(front.locator('.preview-card-caption')).toContainText('Owned stream')
    await expect(front.locator('.preview-card-caption')).not.toContainText('Live')
    await expect(front.locator('canvas[data-painted]')).toHaveCount(0)
    await expect(panel.getByRole('tab', { name: 'Second app', exact: true })).toBeVisible()
  } finally { await closeTestApp(app) }
})
