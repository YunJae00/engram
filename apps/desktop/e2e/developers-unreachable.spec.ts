import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { initVault } from 'core'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openSettings, sendEngramEvent } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'

let app: ElectronApplication, list: Page, room: Page, project: string
test.describe.configure({ mode: 'serial' })
const tmp = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const DEV_CONTROLS = ['Developers mode', 'Bots mode', 'Enable Developers', 'Start a session', 'Task access', 'Branch session', 'Changes', 'Steer', 'Stop development task', 'Queue development message', '2 panes', '4 panes', 'Single conversation']
const DEV_PARTS = '[data-testid="developers-view"], [data-testid="settings-developers"], .dev-pane, .dev-composer, .dev-message, .dev-folder-button, .dev-task-link, .workspace-mode-toggle'

test.beforeAll(async () => {
  await mkdir(tmp, { recursive: true })
  const vault = await mkdtemp(join(tmp, 'dev-e2e-vault-')), userData = await mkdtemp(join(tmp, 'dev-e2e-data-'))
  project = await mkdtemp(join(tmp, 'dev-e2e-project-'))
  await initVault(vault, { git: false })
  await writeFile(join(project, 'example.ts'), 'export const answer = 42\n')
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'en' }))
  app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: { ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: userData, ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_DEVELOPER_FIXTURE: '1' } })
  list = await listWindow(app)
  await expect(list.getByTestId('list-window')).toBeVisible()
  room = await roomWindow(app)
  await app.evaluate(({ ipcMain, dialog }, path) => {
    ipcMain.removeHandler('accounts:states')
    ipcMain.handle('accounts:states', () => ['claude', 'codex'].map(provider => ({ provider, id: 'system', name: 'System account', installed: true, loggedIn: true, selected: true })))
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, project)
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

test('a project session made through the app keeps its folder and survives a provider switch', async () => {
  const session = await list.evaluate(async () => {
    const api = window.engram
    await api.devPreferences({ enabled: true })
    const repo = await api.devAddRepo()
    return api.devCreate({ repoId: repo!.id, provider: 'codex', model: '', mode: 'review', isolate: false })
  })
  expect((await list.evaluate(() => window.engram.devState())).sessions.map(one => one.id)).toContain(session.id)
  await list.evaluate(id => window.engram.devConfigure(id, { provider: 'claude', model: '', mode: 'review' }), session.id)
  const after = await list.evaluate(id => window.engram.devSession(id), session.id)
  expect(after.id).toBe(session.id)
  expect(after.cwd).toBe(session.cwd)
  expect(after.provider).toBe('claude')
  await expectNoDeveloperScreen()
})

test('live developer updates draw nothing in the list or the room', async () => {
  const id = await list.evaluate(async () => (await window.engram.devState()).sessions.at(-1)!.id)
  await sendEngramEvent(app, { type: 'dev:changed', update: { id, state: 'waiting', usage: { input: 1200, output: 240 }, items: [
    { id: 'request', kind: 'user', text: 'Fix the off-by-one error and add a focused check.' },
    { id: 'response', kind: 'assistant', text: 'The boundary includes one extra item.' },
  ], pending: [{ id: 'question', kind: 'question', title: 'Your input is needed', detail: '', questions: [{ id: 'scope', text: 'How should a zero limit behave?', options: ['Return an empty list', 'Use the default limit'] }] }] } })
  for (const page of [list, room]) {
    await expect(page.getByText('Fix the off-by-one error and add a focused check.')).toHaveCount(0)
    await expect(page.getByLabel('Return an empty list', { exact: true })).toHaveCount(0)
  }
  await expectNoDeveloperScreen()
})

test('the app offers no IDE file or command controls', async () => {
  expect(await list.evaluate(() => ['devSaveFile', 'devCreateFile', 'devRunCommand', 'devLanguage'].some(name => name in window.engram))).toBe(false)
  for (const page of [list, room]) await expect(page.getByRole('button', { name: 'Session options', exact: true })).toHaveCount(0)
})
