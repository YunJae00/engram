import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { appendBotTurn, createBot, initVault, resetBotsToV2 } from 'core'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openSettings, windowPng } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'

test.describe.configure({ mode: 'serial' })
let app: ElectronApplication, list: Page, botId = ''
const tmp = fileURLToPath(new URL('../../../tmp/', import.meta.url))
test.beforeAll(async () => {
  await mkdir(tmp, { recursive: true })
  const vault = await mkdtemp(join(tmp, 'e2e-polish-vault-'))
  const paths = await initVault(vault, { git: false })
  await resetBotsToV2(paths)
  const bot = await createBot(paths, { name: '한국어 대화' })
  botId = bot.id
  await appendBotTurn(paths, bot.id, { role: 'user', text: '한국어 입력은 유지', at: '2020-09-11T12:00:00Z' })
  const userData = await mkdtemp(join(tmp, 'e2e-polish-data-'))
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'en' }))
  app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: { ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: userData, ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_DEVELOPER_FIXTURE: '1' } })
  list = await listWindow(app)
  await expect(list.getByTestId('list-window')).toBeVisible()
})
test.afterAll(async () => { await app?.close() })
async function screenshot(page: Page, file: string) {
  await writeFile(join(tmp, file), await windowPng(app, page))
}

test('a bot room reads as a conversation with no premature copy action', async () => {
  const row = list.getByTestId(`list-row-${botId}`)
  await expect(row).toContainText('한국어 대화')
  await expect(row.locator('.list-row-time')).toHaveText('9/11/2020')
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    ipcMain.removeHandler('chat:send')
    ipcMain.handle('chat:send', (_event, request) => {
      for (const window of BrowserWindow.getAllWindows()) window.webContents.send('engram:event', { type: 'chat:token', channel: request.channel, text: 'Today we settled the release plan.\n\nThe next step is to verify the build.' })
    })
  })
  const page = await roomWindow(app, botId)
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.getByTestId('bots-input').fill('What did we decide today?')
  await page.getByTestId('bots-input').press('Enter')
  const thread = page.locator('.bots-thread')
  await expect(page.getByTestId('bots-typing')).toHaveCount(1)
  await expect(thread).not.toContainText('Today we settled the release plan.')
  await expect(thread.getByRole('button', { name: 'Copy answer', exact: true })).toHaveCount(0)
  await app.evaluate(({ BrowserWindow }, channel) => {
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send('engram:event', { type: 'chat:done', channel, text: 'Today we settled the release plan.\n\nThe next step is to verify the build.' })
  }, `bot-${botId}`)
  await expect(thread.getByRole('button', { name: 'Copy answer', exact: true })).toHaveCount(1)
  await expect(thread.locator('.bubble-msg.assistant')).toHaveCount(1)
  await expect(thread).toContainText('Today we settled the release plan.')
  await expect(page.getByTestId('bots-typing')).toHaveCount(0)
  await screenshot(page, 'release-111-bot-room.png')
})

test('settings has no external connections panel, and opening it connects no client', async () => {
  await app.evaluate(({ ipcMain }) => {
    const calls = globalThis as typeof globalThis & { connectCalls: number }
    calls.connectCalls = 0
    ipcMain.removeHandler('mcp:connectDesktop')
    ipcMain.handle('mcp:connectDesktop', () => { calls.connectCalls++; return { ok: true } })
  })
  const page = await openSettings(app)
  await expect(page.getByRole('region', { name: 'External connections', exact: true })).toHaveCount(0)
  await expect(page.getByTestId('settings-view').getByRole('switch', { name: /External connections/ })).toHaveCount(0)
  await expect(page.locator('[data-testid^="external-client-"]')).toHaveCount(0)
  await screenshot(page, 'release-112-connections.png')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('settings-view')).toHaveCount(0)
  expect(await app.evaluate(() => (globalThis as typeof globalThis & { connectCalls: number }).connectCalls)).toBe(0)
})

test('a new bot room composer has no web button, bookmarks or import: its + attaches a file and a typed message starts the chat', async () => {
  const bot = await list.evaluate(() => window.engram.botCreate({ name: 'Bookmarks check' }))
  const page = await roomWindow(app, bot.id)
  await expect(page.getByTestId('bot-empty')).toBeVisible()
  const add = page.getByTestId('bots-input-add')
  await expect(add).toHaveAttribute('aria-label', 'Add to conversation')
  await add.click()
  await expect(page.getByTestId('composer-menu').getByRole('menuitem')).toHaveText(['Attach files', 'Attach photos'])
  const chooser = page.waitForEvent('filechooser')
  await page.getByTestId('composer-add-file').click()
  await (await chooser).setFiles([])
  await expect(page.getByTestId('composer-menu')).toHaveCount(0)
  for (const id of ['welcome-web', 'chat-add-menu', 'welcome-input']) await expect(page.getByTestId(id)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Bookmarks', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Import bookmarks…' })).toHaveCount(0)
  await expect(page.getByRole('dialog', { name: /bookmarks/i })).toHaveCount(0)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await screenshot(page, 'release-111-bookmarks.png')
  await page.getByTestId('bots-input').fill('Open my bookmarks')
  await page.getByTestId('bots-input').press('Enter')
  await expect(page.locator('[data-testid="room-view"] .bubble-msg.user')).toHaveText(['Open my bookmarks'])
  await expect(page.getByTestId('bots-input')).toBeVisible()
  await screenshot(page, 'release-112-bookmark-folders.png')
})
