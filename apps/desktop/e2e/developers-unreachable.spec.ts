import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { initVault } from 'core'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openSettings } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'

let app: ElectronApplication, list: Page, room: Page
test.describe.configure({ mode: 'serial' })
const tmp = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const DEV_CONTROLS = ['Developers mode', 'Bots mode', 'Enable Developers', 'Start a session', 'Task access', 'Branch session', 'Changes', 'Steer', 'Stop development task', 'Queue development message', '2 panes', '4 panes', 'Single conversation']
const DEV_PARTS = '[data-testid="developers-view"], [data-testid="settings-developers"], .dev-pane, .dev-composer, .dev-message, .dev-folder-button, .dev-task-link, .workspace-mode-toggle'

test.beforeAll(async () => {
  await mkdir(tmp, { recursive: true })
  const vault = await mkdtemp(join(tmp, 'dev-e2e-vault-')), userData = await mkdtemp(join(tmp, 'dev-e2e-data-'))
  await initVault(vault, { git: false })
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'en' }))
  app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: { ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: userData, ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1' } })
  list = await listWindow(app)
  await expect(list.getByTestId('list-window')).toBeVisible()
  room = await roomWindow(app)
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('accounts:states')
    ipcMain.handle('accounts:states', () => ['claude', 'codex'].map(provider => ({ provider, id: 'system', name: 'System account', installed: true, loggedIn: true, selected: true })))
  })
})

test.afterAll(async () => { await app?.close() })

async function expectNoDeveloperScreen() {
  for (const page of [list, room]) {
    await expect(page.locator(DEV_PARTS)).toHaveCount(0)
    for (const name of DEV_CONTROLS) await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0)
    await expect(page.getByRole('textbox', { name: 'Development message' })).toHaveCount(0)
  }
}

test('no developer mode, workspace or developer settings can be reached from the list, the room or Settings', async () => {
  await expectNoDeveloperScreen()
  await openSettings(app)
  await expect(list.getByTestId('settings-developers')).toHaveCount(0)
  await expect(list.getByTestId('settings-view').locator('summary').filter({ hasText: /^Developer tools$/ })).toHaveCount(0)
  for (const id of ['settings-theme', 'settings-shortcut', 'settings-start-fresh', 'settings-about']) await expect(list.getByTestId('settings-view').getByTestId(id)).toHaveCount(1)
  await list.keyboard.press('Escape')
  await expect(list.getByTestId('settings-view')).toHaveCount(0)
})

test('the app exposes no development session calls, only account usage', async () => {
  expect(await list.evaluate(() => Object.keys(window.engram).filter(name => name.startsWith('dev')))).toEqual(['devUsage'])
  await expectNoDeveloperScreen()
})

test('the app offers no IDE file or command controls', async () => {
  expect(await list.evaluate(() => ['devSaveFile', 'devCreateFile', 'devRunCommand', 'devLanguage'].some(name => name in window.engram))).toBe(false)
  for (const page of [list, room]) await expect(page.getByRole('button', { name: 'Session options', exact: true })).toHaveCount(0)
})
