import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { closeTestApp } from './navigation.js'
import { listWindow } from './room-window.mjs'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
const REPO_TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const MAIN_ENTRY = fileURLToPath(new URL('../out/main/index.js', import.meta.url))
let app: ElectronApplication
let page: Page
let vaultRoot: string
let mockDir: string

async function launch() {
  const userData = await mkdtemp(join(REPO_TMP, 'e2e-first-bot-home-'))
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'en' }))
  mockDir = join(userData, 'mock')
  await mkdir(mockDir); await writeFile(join(mockDir, 'default.txt'), 'OK')
  const env = { ...process.env, ENGRAM_VAULT: '', ENGRAM_USERDATA: userData, ENGRAM_ONBOARD_ROOT: vaultRoot, ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_BROWSER_EXTERNAL: '0' }
  app = await electron.launch({ timeout: 90000, args: [MAIN_ENTRY, '--no-sandbox'], env })
  page = await listWindow(app, 90000)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  page.on('pageerror', (err) => console.error('[renderer pageerror]', err))
}

async function toStep2() {
  await expect(page.getByTestId('onboarding')).toBeVisible()
  await app.evaluate(({ ipcMain, BrowserWindow }, dir) => {
    process.env['ENGRAM_ENGINE'] = 'mock'; process.env['ENGRAM_MOCK_DIR'] = dir
    ipcMain.removeHandler('engines:states'); ipcMain.handle('engines:states', () => [{ id: 'claude', installed: true, loggedIn: true }])
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', { type: 'engines:detected' })
  }, mockDir)
  await expect(page.getByTestId('onboard-brain-claude')).toBeVisible()
  await expect(page.getByTestId('onboard-choice')).toHaveCount(0)
  await page.getByTestId('onboard-ai-next').click()
  await expect(page.getByTestId('onboard-step-2')).toBeVisible()
}

const bots = () => page.evaluate(() => window.engram.botsList())
const landed = () => page.getByTestId('list-window')

test.beforeEach(async () => {
  await mkdir(REPO_TMP, { recursive: true })
  vaultRoot = join(await mkdtemp(join(REPO_TMP, 'e2e-first-bot-')), 'Openus')
  await launch()
})

test.afterEach(async () => { await closeTestApp(app) })

test('finishing setup lands on the list with the person named and exactly one primary bot', async () => {
  await toStep2()
  await expect(page.getByTestId('onboard-bot-name')).toHaveCount(0)
  await expect(page.getByTestId('onboard-bot-label')).toHaveCount(0)
  await page.getByTestId('onboard-name').click()
  await page.keyboard.type('Sol')
  await expect(page.getByTestId('onboard-name')).toHaveValue('Sol')
  await page.getByTestId('onboard-finish').click()
  await expect(landed()).toBeVisible({ timeout: 60000 })
  await expect(page.getByTestId('list-me')).toHaveAttribute('title', 'Sol')
  const list = await bots()
  expect(list).toHaveLength(1)
  expect(list[0]).toMatchObject({ primary: true })
  await expect(page.getByTestId('list-section-mine').locator('.list-row')).toHaveCount(1)
  await expect(page.getByTestId(`list-row-${list[0]!.id}`)).toBeVisible()
  expect(await page.evaluate(() => window.engram.settingsGet().then(settings => settings.personName))).toBe('Sol')
  expect(await page.evaluate(() => localStorage.getItem('engram.onboardBot'))).toBeNull()
})

test('re-running onboarding on the same vault keeps exactly one primary bot', async () => {
  await toStep2()
  await page.getByTestId('onboard-name').fill('Sol')
  await page.getByTestId('onboard-finish').click()
  await expect(landed()).toBeVisible({ timeout: 60000 })
  const first = await bots()
  await closeTestApp(app)
  await launch()
  await toStep2()
  await page.getByTestId('onboard-name').fill('Again')
  await page.getByTestId('onboard-finish').click()
  await expect(page.getByTestId('list-me')).toHaveAttribute('title', 'Again', { timeout: 60000 })
  const list = await bots()
  expect(list).toHaveLength(1)
  expect(list.filter(bot => bot.primary === true)).toHaveLength(1)
  expect(list[0]!.id).toBe(first[0]!.id)
})

test('the name step cannot be skipped and fits a small window', async () => {
  await toStep2()
  for (const id of ['onboard-prefs-skip', 'onboard-bot-skip', 'onboard-step-3', 'onboard-step-4', 'onboard-sources']) await expect(page.getByTestId(id)).toHaveCount(0)
  await expect(page.getByTestId('onboard-finish')).toBeDisabled()
  await page.getByTestId('onboard-name').fill('   ')
  await expect(page.getByTestId('onboard-finish')).toBeDisabled()
  await page.getByTestId('onboard-name').press('Enter')
  await expect(page.getByTestId('onboard-step-2')).toBeVisible()
  await app.evaluate(({ BrowserWindow }, url) => BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === url)!.setContentSize(480, 520), page.url())
  await page.getByTestId('onboard-name').fill('Sol')
  await expect(page.getByTestId('onboard-finish')).toBeInViewport()
  expect(await page.locator('.onboard-card').evaluate(card => card.scrollWidth <= card.clientWidth)).toBe(true)
  await page.getByTestId('onboard-finish').click()
  await expect(landed()).toBeVisible({ timeout: 60000 })
  expect(await page.evaluate(() => window.engram.settingsGet().then(settings => [settings.workMap, settings.workFiles, settings.workApps]))).toEqual([false, false, false])
})

test('onboarding never asks for a login or an account', async () => {
  const asks = () => page.getByTestId('onboarding').evaluate(root => [...root.querySelectorAll('*')].filter(el => !el.closest('.onboard-providers')).flatMap(el => {
    const own = [...el.childNodes].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent ?? '').join(' ')
    return [own, el.getAttribute('aria-label') ?? '', el.getAttribute('title') ?? '', el.getAttribute('placeholder') ?? ''].filter(text => /log ?in|sign ?up|account/i.test(text))
  }))
  await expect(page.getByTestId('onboard-step-1')).toBeVisible()
  expect(await asks()).toEqual([])
  await toStep2()
  expect(await asks()).toEqual([])
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(page.getByTestId('onboard-step-1')).toBeVisible()
  expect(await asks()).toEqual([])
  await page.getByTestId('onboard-ai-next').click()
  await expect(page.getByTestId('onboard-step-2')).toBeVisible()
  expect(await asks()).toEqual([])
})
