import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { sendEngramEvent, windowPng } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'
import { initVault } from 'core'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { EngramEvent } from '../src/shared/types.js'

const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
let app: ElectronApplication
let page: Page
let ids: string[]

test.beforeAll(async () => {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'e2e-activity-vault-'))
  await initVault(vault, { git: false })
  app = await electron.launch({
    args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
    env: {
      ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: await mkdtemp(join(TMP, 'e2e-activity-userdata-')),
      ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_DEVELOPER_FIXTURE: '1',
    },
  })
  page = await listWindow(app, 60_000)
  await page.setViewportSize({ width: 1440, height: 940 })
  await expect(page.getByTestId('list-window')).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.engram.botsList().then(() => true).catch(() => false))).toBe(true)
  ids = await page.evaluate(async () => {
    const bots = await Promise.all(['Research scout', 'Review request', 'Release planning', 'Next project'].map((name) => window.engram.botCreate({ name, purpose: '' })))
    return bots.map((bot) => bot.id)
  })
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('chat:send')
    ipcMain.handle('chat:send', (_event, request) => ({ channel: request.channel }))
  })
})

test.afterAll(async () => { await app?.close() })

async function emit(event: EngramEvent) {
  await sendEngramEvent(app, event)
}

test('low memory rejects a new embedded browser without blocking the app', async () => {
  test.skip(process.platform !== 'win32', 'Embedded browser is Windows-only')
  const message = await app.evaluate(async ({ BrowserWindow }, url) => {
    const os = process.getBuiltinModule('node:os') as typeof import('node:os')
    const original = os.freemem
    os.freemem = () => 1e9
    try {
      return await BrowserWindow.getAllWindows().find(one => one.webContents.getURL() === url)!.webContents.executeJavaScript(
        "window.engram.agentGo('https://example.com', 'bot-memory-check').then(() => '', error => error.message)",
      ) as string
    } finally { os.freemem = original }
  }, page.url())
  expect(message).toContain('not enough free memory')
  expect((await page.evaluate(() => window.engram.botsList())).filter(bot => !bot.primary).map(bot => bot.id).sort()).toEqual([...ids].sort())
})

test('the list window has no menu, nav rows, mode switch or footer status, and filing events leave it unchanged', async () => {
  const gone = ['app-sidebar', 'engram-menu-button', 'engram-menu', 'activity-mission', 'activity-routines', 'activity-developers', 'activity-bots', 'sidebar-create', 'sidebar-search-toggle', 'workspace-github-backup', 'sweep-status', 'filing-retry']
  const expectBare = async () => {
    for (const id of gone) await expect(page.getByTestId(id)).toHaveCount(0)
    await expect(page.locator('.sidebar-nav-row, .sidebar-footer, .recent-web')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Bots mode', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Developers mode', exact: true })).toHaveCount(0)
    await expect(page.getByTestId('list-settings')).toBeVisible()
  }
  await expectBare()
  await emit({ type: 'filing:start' })
  await expectBare()
  await emit({ type: 'filing:done' })
  await emit({ type: 'sweep:start' })
  await expectBare()
  await emit({ type: 'sweep:done', report: { executed: 0, skipped: 0, failed: 0, deferred: 2, briefWritten: false } })
  await expectBare()
  await writeFile(join(TMP, 'list-filing-done.png'), await windowPng(app, page))
})

test('each room window tracks its own busy state and settles on done or error', async () => {
  const rooms: Page[] = []
  for (const id of ids) rooms.push(await roomWindow(app, id))
  const status = (index: number) => rooms[index]!.locator('.bubble-stop')
  const send = async (index: number, text: string) => {
    const input = rooms[index]!.getByTestId('bots-input')
    await expect(input).toBeEnabled()
    await input.fill(text)
    await input.press('Enter')
    await expect(status(index)).toBeVisible()
  }
  for (const index of [0, 1, 2]) await send(index, 'Review the current task')
  await expect(rooms[0]!.getByTestId('bots-typing')).toBeVisible()
  await emit({ type: 'press:ask', channel: `bot-${ids[1]}`, words: 'Submit this review?', host: 'example.com' })
  await emit({ type: 'chat:error', channel: `bot-${ids[2]}`, message: 'Connection interrupted' })
  await expect(status(0)).toBeVisible()
  await expect(status(2)).toHaveCount(0)
  await expect(status(3)).toHaveCount(0)
  await expect(rooms[3]!.getByTestId('bots-typing')).toHaveCount(0)
  await writeFile(join(TMP, 'activity-room-light.png'), await windowPng(app, rooms[0]!))
  await send(2, 'Try again')
  for (const id of ids.slice(0, 3)) await emit({ type: 'chat:done', channel: `bot-${id}`, text: 'Complete' })
  for (const index of [0, 1, 2, 3]) await expect(status(index)).toHaveCount(0)
  for (const room of rooms) await expect(room.getByTestId('bots-typing')).toHaveCount(0)
  await send(1, 'A new task')
  await expect(status(0)).toHaveCount(0)
  await emit({ type: 'chat:done', channel: `bot-${ids[1]}`, text: 'Complete' })
  await expect(status(1)).toHaveCount(0)
})

test('old sidebar folders are gone: every bot is one flat row in my bots with no disclosure controls', async () => {
  const mine = page.getByTestId('list-section-mine')
  for (const id of ids) await expect(mine.getByTestId(`list-row-${id}`)).toHaveCount(1)
  await expect(page.locator('[data-testid^="sidebar-folder-"], .sidebar-disclosure-content, [aria-controls^="folder-"]')).toHaveCount(0)
  await expect(mine.locator('[aria-expanded]')).toHaveCount(0)
})

test('settings loading uses the same padded header and content on compact and wide screens', async () => {
  const settings = await page.evaluate(() => window.engram.settingsGet())
  await page.evaluate(() => {
    const original = window.setTimeout
    const control = window as typeof window & { restoreSettingsTimer?: () => void }
    control.restoreSettingsTimer = () => { window.setTimeout = original }
    window.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => original(handler, delay === 8000 ? 120_000 : delay, ...args)) as typeof window.setTimeout
  })
  await app.evaluate(({ ipcMain }, value) => {
    ipcMain.removeHandler('settings:get')
    ipcMain.handle('settings:get', () => new Promise((resolve) => {
      const control = globalThis as typeof globalThis & { engramSettingsRelease?: () => void }
      control.engramSettingsRelease = () => resolve(value)
    }))
  }, settings)
  for (const width of [1280, 620]) {
    await page.setViewportSize({ width, height: 720 })
    await page.getByTestId('list-settings').click()
    const loading = page.getByTestId('settings-loading')
    await expect(loading).toBeVisible()
    expect(await loading.evaluate((node) => {
      const box = node.getBoundingClientRect()
      const title = node.querySelector('.sheet-title')!.getBoundingClientRect()
      const row = node.querySelector('.settings-skeleton-row')!.getBoundingClientRect()
      const scroll = node.querySelector('.settings-skeleton')!
      const contentLeft = scroll.getBoundingClientRect().left + parseFloat(getComputedStyle(scroll).paddingLeft)
      return { aligned: Math.abs(contentLeft - row.left) <= 1 && title.left >= box.left && title.right <= box.right, padded: row.left - box.left >= 16 && box.right - row.right >= 16, fits: box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight }
    })).toEqual({ aligned: true, padded: true, fits: true })
    await windowPng(app, page, join(TMP, `settings-loading-${width}.png`))
    await app.evaluate(() => {
      const control = globalThis as typeof globalThis & { engramSettingsRelease?: () => void }
      control.engramSettingsRelease?.()
      delete control.engramSettingsRelease
    })
    await expect(page.getByTestId('settings-view')).toBeVisible()
    await page.keyboard.press('Escape')
  }
  await page.evaluate(() => {
    const control = window as typeof window & { restoreSettingsTimer?: () => void }
    control.restoreSettingsTimer?.()
    delete control.restoreSettingsTimer
  })
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('settings:get')
    ipcMain.handle('settings:get', () => { throw new Error('Settings unavailable') })
  })
  await page.getByTestId('list-settings').click()
  await expect(page.getByRole('alert')).toContainText('Settings could not be loaded')
  await app.evaluate(({ ipcMain }, value) => {
    ipcMain.removeHandler('settings:get')
    ipcMain.handle('settings:get', () => value)
  }, settings)
  await page.getByRole('button', { name: 'Try again', exact: true }).click()
  await expect(page.getByTestId('settings-view')).toBeVisible()
  await page.keyboard.press('Escape')
})
