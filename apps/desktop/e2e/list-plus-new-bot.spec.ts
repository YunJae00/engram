import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp } from './navigation.js'
import { listWindow } from './room-window.mjs'
import { seedVisualVault } from './visual/seed.js'

const TMP = join(fileURLToPath(new URL('../../../', import.meta.url)), 'tmp')
let app: ElectronApplication | undefined
let page: Page
const dirs: string[] = []

const botList = () => page.evaluate(() => window.engram.botsList())
const plus = () => page.getByTestId('list-plus')
const menu = () => page.getByTestId('list-plus-menu')
const rooms = () => app!.windows().filter(win => win.url().includes('#room/'))
const created = async (before: { id: string }[]) => {
  await expect.poll(async () => (await botList()).length).toBe(before.length + 1)
  return (await botList()).find(bot => !before.some(old => old.id === bot.id))!
}

test.beforeEach(async () => {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'e2e-list-plus-')), profile = await mkdtemp(join(TMP, 'e2e-list-plus-profile-'))
  dirs.push(vault, profile)
  await seedVisualVault(vault)
  await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme: 'light', uiLanguage: 'en' }))
  app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile,
    ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
  } })
  page = await listWindow(app)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(plus()).toBeEnabled()
})

test.afterEach(async () => {
  await closeTestApp(app); app = undefined
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

test('+ opens a menu of exactly two items; New bot makes an untitled bot and opens its room with no dialog', async () => {
  const before = await botList()
  await plus().click()
  await expect(menu()).toBeVisible()
  await expect(menu().getByRole('menuitem')).toHaveCount(2)
  await expect(menu().getByRole('menuitem')).toHaveText(['Add friend', 'New bot'])
  await expect(page.getByTestId('list-add-friend')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(menu()).toHaveCount(0)
  expect((await botList()).length).toBe(before.length)

  const opened = app!.waitForEvent('window', { predicate: win => win.url().includes('#room/') })
  await plus().click()
  await page.getByTestId('list-new-bot').click()
  const room = await opened, bot = await created(before)
  expect(bot.name).toBe('New bot')
  expect(room.url().endsWith(`#room/${encodeURIComponent(bot.id)}`)).toBe(true)
  await expect(room.getByTestId('room-view')).toBeAttached()
  await expect(room.getByTestId('bots-input')).toBeFocused()
  for (const gone of ['create-bot-dialog', 'create-bot-name', 'create-bot-submit']) {
    await expect(page.getByTestId(gone)).toHaveCount(0)
    await expect(room.getByTestId(gone)).toHaveCount(0)
  }
  await expect(menu()).toHaveCount(0)
  await expect(page.getByTestId(`list-row-${bot.id}`)).toBeVisible()
  expect(app!.windows()).toHaveLength(2)
})

test('arrow keys move through the two items, Enter on New bot creates exactly one bot, and Cmd/Ctrl+N makes another', async () => {
  const before = await botList()
  await plus().focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('list-add-friend')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByTestId('list-new-bot')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByTestId('list-add-friend')).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(page.getByTestId('list-new-bot')).toBeFocused()
  await page.keyboard.press('Enter')
  const first = await created(before)
  await expect.poll(() => rooms().length).toBe(1)
  await page.waitForTimeout(400)
  expect((await botList()).length).toBe(before.length + 1)
  await page.bringToFront()
  await page.keyboard.press('ControlOrMeta+n')
  const second = await created([...before, first])
  expect(second.name).toBe('New bot')
  await expect.poll(() => rooms().length).toBe(2)
})

test('a failed create makes no bot and opens no room', async () => {
  const before = (await botList()).length
  await app!.evaluate(({ ipcMain }) => { ipcMain.removeHandler('bots:create'); ipcMain.handle('bots:create', () => { throw new Error('no') }) })
  await plus().click()
  await page.getByTestId('list-new-bot').click()
  await page.waitForTimeout(400)
  expect((await botList()).length).toBe(before)
  expect(rooms()).toHaveLength(0)
  await expect(page.getByTestId('list-window')).toBeVisible()
})
