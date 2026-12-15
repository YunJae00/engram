import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { createBot, initVault, resetBotsToV2 } from 'core'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { listWindow, roomWindow } from './room-window.mjs'

let app: ElectronApplication, page: Page, botId: string
test.beforeEach(async () => {
  const tmp = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(tmp, { recursive: true })
  const root = await mkdtemp(join(tmp, 'e2e-queue-'))
  const paths = await initVault(root, { git: false })
  await resetBotsToV2(paths)
  botId = (await createBot(paths, { name: 'Queue fixture' })).id
  app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: { ...process.env, ENGRAM_VAULT: root, ENGRAM_USERDATA: await mkdtemp(join(tmp, 'e2e-queue-data-')), ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1' } })
  await expect((await listWindow(app)).getByTestId(`list-row-${botId}`)).toBeVisible()
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    const fixture = globalThis as typeof globalThis & { pending: { request: { message: string; channel: string }; resolve(): void }[]; requests: string[] }
    fixture.pending = []; fixture.requests = []
    for (const channel of ['chat:send', 'chat:active', 'chat:abort', 'chat:say', 'queue:list']) ipcMain.removeHandler(channel)
    const lined = globalThis as typeof globalThis & { waiting: string[] }
    lined.waiting = []
    ipcMain.handle('queue:list', () => lined.waiting)
    ipcMain.handle('chat:active', () => fixture.pending.map(call => call.request.channel))
    ipcMain.handle('chat:send', (_event, request) => new Promise<void>(resolve => {
      fixture.requests.push(request.message); fixture.pending.push({ request, resolve })
      for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', { type: 'chat:token', channel: request.channel, text: 'Working on the current request.' })
    }))
    ipcMain.handle('chat:abort', () => { for (const call of fixture.pending.splice(0)) call.resolve() })
    ipcMain.handle('chat:say', (_event, _channel: string, text: string) => { if (!text.startsWith('Later:')) return { ok: true, action: 'relay', instruction: text }; lined.waiting = ['i-later']; return { ok: true, inbox: 'i-later', waits: true } })
  })
  page = await roomWindow(app, botId)
  await expect(page.getByTestId('bots-input')).toBeVisible()
})
test.afterEach(async () => { await app?.close() })
async function finish() {
  await app.evaluate(({ BrowserWindow }) => {
    const fixture = globalThis as typeof globalThis & { pending: { request: { message: string; channel: string }; resolve(): void }[] }
    const call = fixture.pending.shift()!
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', { type: 'chat:done', channel: call.request.channel, text: `Finished: ${call.request.message}` })
    call.resolve()
  })
}
async function requests() { return app.evaluate(() => (globalThis as typeof globalThis & { requests: string[] }).requests) }

test('words sent during a reply stay in chronological conversation order without automatic resend', async () => {
  const input = page.getByTestId('bots-input')
  await input.fill('First'); await input.press('Enter')
  await expect(page.locator('.bubble-stop')).toBeVisible()
  await input.fill('Only the recent ones'); await input.press('Enter')
  await input.fill('Then sum it up'); await input.press('Enter')
  await expect(input).toHaveValue('')
  await expect(page.locator('.bubble-msg.user')).toHaveText(['First', 'Only the recent ones', 'Then sum it up'])
  await expect(page.getByTestId('bots-typing')).not.toContainText('as soon as this is done')
  await expect(page.getByTestId('queued-messages')).toHaveCount(0)
  await input.fill('Draft still being typed')
  expect(await requests()).toEqual(['First'])
  await finish()
  await expect(page.locator('.bubble-stop')).toHaveCount(0)
  expect(await requests()).toEqual(['First'])
  await expect(input).toHaveValue('Draft still being typed')
  await app.evaluate(({ BrowserWindow }, channel) => { for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', { type: 'chat:steer-returned', channel, texts: ['Only the recent ones'] }) }, `bot-${botId}`)
  await page.waitForTimeout(500)
  expect(await requests()).toEqual(['First'])
  await expect(page.locator('.bubble-msg.user')).toHaveCount(3)
})
test('Stop ends the work and what was set to follow, and nothing is sent after a reload', async () => {
  const input = page.getByTestId('bots-input')
  await input.fill('First'); await input.press('Enter')
  await input.fill('Then this'); await input.press('Enter')
  await expect(page.locator('.bubble-msg.user').last()).toHaveText('Then this')
  await page.locator('.bubble-stop').click()
  await expect(page.locator('.bubble-stop')).toHaveCount(0)
  await page.reload(); await expect(page.getByTestId('room-view')).toBeAttached()
  await expect(page.getByTestId('bots-input')).toBeVisible()
  await page.waitForTimeout(500)
  expect(await requests()).toEqual(['First'])
})
test('words that have to wait show at the foot of the thread marked as waiting from the host\'s list, lose the mark when their turn starts, and are never sent again by the window', async () => {
  const input = page.getByTestId('bots-input')
  await input.fill('First'); await input.press('Enter')
  await expect(page.locator('.bubble-stop')).toBeVisible()
  await input.fill('Later: and the totals'); await input.press('Enter')
  await expect(input).toHaveValue('')
  const waiting = page.locator('.bubble-msg.user', { hasText: 'Later: and the totals' })
  await expect(waiting).toHaveClass(/waiting/)
  await expect(page.getByTestId('inbox-note')).toHaveAttribute('data-state', 'queued')
  await expect(page.locator('.bubble-msg.user')).toHaveText(['First', 'Later: and the totals'])
  await finish()
  await expect(page.locator('.bubble-stop')).toHaveCount(0)
  await expect(waiting).toHaveClass(/waiting/)
  await page.reload(); await expect(page.getByTestId('room-view')).toBeAttached()
  await app.evaluate(({ BrowserWindow }, botId) => {
    (globalThis as typeof globalThis & { waiting: string[] }).waiting = []
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', { type: 'inbox:changed', botId })
  }, botId)
  await expect(page.getByTestId('inbox-note')).toHaveCount(0)
  await page.waitForTimeout(500)
  expect(await requests()).toEqual(['First'])
})
