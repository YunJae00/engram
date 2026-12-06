import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { initVault, loadBotMemory, PERSON_MEMORY, PROFILE_NOTE_ID, type VaultPaths } from 'core'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, createBotFromPlus, openActivity } from './navigation.js'

test.describe.configure({ mode: 'serial' })

const REPO_TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const MAIN_ENTRY = fileURLToPath(new URL('../out/main/index.js', import.meta.url))
const DECISION = 'Client demos happen on Thursday mornings from now on'
const REPLY = 'Got it, Thursday mornings for demos.'

let app: ElectronApplication | undefined
let page: Page
let paths: VaultPaths

test.beforeAll(async () => {
  await mkdir(REPO_TMP, { recursive: true })
  const root = await mkdtemp(join(REPO_TMP, 'e2e-chat-save-'))
  const userData = await mkdtemp(join(REPO_TMP, 'e2e-chat-save-home-'))
  const mock = await mkdtemp(join(REPO_TMP, 'e2e-chat-save-mock-'))
  paths = await initVault(root, { git: false })
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'en' }))
  await writeFile(join(mock, 'BOT-STEP.json'), JSON.stringify({ tool: 'keep_in_mind', args: { facts: [DECISION], kind: 'project' } }))
  await writeFile(join(mock, 'BOT-ANSWER.md'), REPLY)
  await writeFile(join(mock, 'default.md'), 'OK.')
  app = await electron.launch({
    args: [MAIN_ENTRY, '--no-sandbox'],
    env: { ...process.env, ENGRAM_VAULT: root, ENGRAM_USERDATA: userData, ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'mock', ENGRAM_MOCK_DIR: mock, ENGRAM_HIDDEN: '1' },
  })
  page = await app.firstWindow()
  page.on('pageerror', (err) => console.error('[renderer pageerror]', err))
})

test.afterAll(async () => { await closeTestApp(app) })

test('asking a teammate to keep a decision gets a plain reply, with no card and nothing technical shown', async () => {
  await expect(page.getByTestId('shell')).toBeVisible()
  await openActivity(page, 'bots')
  await createBotFromPlus(page, 'Planner')
  const composer = page.getByTestId('bots-view').getByTestId('bots-input')
  await composer.fill('Note that client demos are Thursday mornings now')
  await composer.press('Enter')
  const thread = page.getByTestId('bots-thread')
  await expect(thread).toContainText(REPLY, { timeout: 60_000 })
  for (const leak of ['keep_in_mind', '"count"', '{"facts"', 'Remembered']) await expect(thread).not.toContainText(leak)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByTestId('bots-view').getByTestId('bots-input')).toBeEnabled()
})

test('the decision is kept in the memory every teammate reads', async () => {
  await expect.poll(async () => (await loadBotMemory(paths, PERSON_MEMORY)).facts.map(fact => fact.text), { timeout: 15_000 }).toEqual([DECISION])
})

test('the decision shows in the person note in the notebook', async () => {
  await expect.poll(async () => readFile(join(paths.notes, `${PROFILE_NOTE_ID}.md`), 'utf8').catch(() => ''), { timeout: 15_000 }).toContain(`- ${DECISION}`)
})
