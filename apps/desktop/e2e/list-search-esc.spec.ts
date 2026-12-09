import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { createBot, initVault, resetBotsToV2, type VaultPaths } from 'core'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp } from './navigation.js'
import { listWindow } from './room-window.mjs'

test.describe.configure({ mode: 'serial' })
const tmp = fileURLToPath(new URL('../../../tmp/', import.meta.url))
let app: ElectronApplication, page: Page, paths: VaultPaths

test.beforeAll(async () => {
  await mkdir(tmp, { recursive: true })
  const vault = await mkdtemp(join(tmp, 'e2e-list-search-esc-vault-')), userData = await mkdtemp(join(tmp, 'e2e-list-search-esc-data-'))
  paths = await initVault(vault, { git: false })
  await resetBotsToV2(paths)
  for (const name of ['Alpha chat', 'Beta chat']) await createBot(paths, { name })
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'en' }))
  app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: { ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: userData, ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1' } })
  page = await listWindow(app)
  await expect(page.getByTestId('list-window')).toBeVisible()
})
test.afterAll(async () => { await closeTestApp(app) })

const mine = () => page.getByTestId('list-section-mine')
const search = () => page.getByTestId('list-search')

test('Esc in the search field clears the query, leaves the field and shows every row again', async () => {
  await expect(mine().getByText('Alpha chat')).toBeVisible()
  await expect(search()).toHaveValue('')
  await page.keyboard.press('ControlOrMeta+f')
  await expect(search()).toBeFocused()
  await search().fill('Beta')
  await expect(mine().getByText('Beta chat')).toBeVisible()
  await expect(mine().getByText('Alpha chat')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(search()).toHaveValue('')
  await expect(search()).not.toBeFocused()
  await expect(search()).toBeVisible()
  await expect(mine().getByText('Alpha chat')).toBeVisible()
  await expect(mine().getByText('Beta chat')).toBeVisible()
})

test('a query that matches nothing says so, and one Esc brings back the list with nothing left to clear', async () => {
  await search().click()
  await search().fill('zzz-nothing')
  await expect(page.getByText('No bots or chats found', { exact: true })).toBeVisible()
  await expect(page.locator('.list-row')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(search()).toHaveValue('')
  await expect(page.getByText('No bots or chats found', { exact: true })).toHaveCount(0)
  await expect(mine().getByText('Alpha chat')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('list-window')).toBeVisible()
  await expect(mine().getByText('Beta chat')).toBeVisible()
})
