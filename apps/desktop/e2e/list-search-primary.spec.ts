import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { appendBotTurn, createBot, initVault, type Bot } from 'core'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp } from './navigation.js'
import { listWindow } from './room-window.mjs'

const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const AT = new Date(Date.now() - 60 * 60_000).toISOString()
let app: ElectronApplication
let page: Page
let hero: Bot
let plain: Bot

test.beforeAll(async () => {
  await mkdir(TMP, { recursive: true })
  const root = await mkdtemp(join(TMP, 'e2e-list-search-primary-')), userData = await mkdtemp(join(TMP, 'e2e-list-search-primary-userdata-'))
  const paths = await initVault(root, { git: false })
  hero = await createBot(paths, { name: 'Research Buddy' })
  for (const [role, text] of [['user', 'Summarise the history of printing presses.'], ['assistant', 'Here is the summary.'], ['user', 'Thanks.'], ['assistant', 'You are welcome.']] as const) await appendBotTurn(paths, hero.id, { role, text, at: AT })
  plain = await createBot(paths, { name: 'Garden planner' })
  await appendBotTurn(paths, plain.id, { role: 'user', text: 'Plan the tomato beds.', at: AT })
  const file = join(paths.cache, 'bots.json')
  await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')), version: 2 }, null, 2))
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'en' }))
  app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: root, ENGRAM_USERDATA: userData,
    ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1',
  } })
  page = await listWindow(app)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(page.getByTestId('list-window')).toBeVisible()
})

test.afterAll(async () => { await closeTestApp(app) })

test('the primary bot leads the list, search finds it by name and by its last line, and it opens its own chat', async () => {
  const mine = page.getByTestId('list-section-mine')
  const heroRow = page.getByTestId(`list-row-${hero.id}`), plainRow = page.getByTestId(`list-row-${plain.id}`)
  await expect(mine.locator('.list-row').first()).toHaveAttribute('data-testid', `list-row-${hero.id}`)
  await expect(plainRow.locator('.list-row-line')).toHaveText('You: Plan the tomato beds.')
  await page.getByTestId('list-search-open').click()
  for (const query of ['research', 'You are welcome']) {
    await page.getByTestId('list-search').fill(query)
    await expect(mine.locator('.list-row')).toHaveCount(1)
    await expect(heroRow).toBeVisible()
    await expect(plainRow).toHaveCount(0)
  }
  const [room] = await Promise.all([
    app.waitForEvent('window', { predicate: win => win.url().endsWith(`#room/${encodeURIComponent(hero.id)}`) }),
    heroRow.locator('button').click(),
  ])
  await expect(room.getByTestId('bots-thread')).toContainText('Summarise the history of printing presses.')
  await page.getByTestId('list-search').press('Escape')
  await expect(plainRow).toBeVisible()
  await expect(page.getByText('No matches', { exact: true })).toHaveCount(0)
})
