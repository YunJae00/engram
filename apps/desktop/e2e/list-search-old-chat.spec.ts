import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { appendBotTurn, createBot, initVault, resetBotsToV2, type Bot } from 'core'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp } from './navigation.js'
import { listWindow } from './room-window.mjs'

test.describe.configure({ mode: 'serial' })
const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const OLD = new Date(Date.now() - 3 * 86_400_000).toISOString()
const RECENT = new Date(Date.now() - 60 * 60_000).toISOString()
let app: ElectronApplication
let page: Page
let target: Bot
let other: Bot
let layout: string
let layoutFile: string

test.beforeAll(async () => {
  await mkdir(TMP, { recursive: true })
  const root = await mkdtemp(join(TMP, 'e2e-list-search-old-chat-')), userData = await mkdtemp(join(TMP, 'e2e-list-search-old-chat-userdata-'))
  const paths = await initVault(root, { git: false })
  await resetBotsToV2(paths)
  target = await createBot(paths, { name: 'Weekly sync notes' })
  for (const [role, text] of [['user', '회의코드 QX-7731 준비해 주세요'], ['assistant', 'QX-7731 agenda is drafted.'], ['user', 'Add the budget line.'], ['assistant', 'Updated the 견적서 summary.']] as const) await appendBotTurn(paths, target.id, { role, text, at: OLD })
  other = await createBot(paths, { name: 'Quarterly budget review' })
  await appendBotTurn(paths, other.id, { role: 'user', text: 'Check QX-7730 numbers.', at: RECENT })
  await appendBotTurn(paths, other.id, { role: 'assistant', text: 'Numbers checked.', at: RECENT })
  layoutFile = join(paths.cache, 'sidebar-layout.json')
  layout = JSON.stringify({ chat: { folders: [{ id: 'old-archive', name: 'Archive', collapsed: true }], items: [{ id: target.id, folder: 'old-archive' }, { id: other.id, folder: null }] }, routine: { folders: [], items: [] } })
  await writeFile(layoutFile, layout)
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

test('an old, unopened conversation that sat in a collapsed folder is listed openly, found by its last line, and opens its room', async () => {
  const targetRow = page.getByTestId(`list-row-${target.id}`), otherRow = page.getByTestId(`list-row-${other.id}`)
  await expect(targetRow).toBeVisible()
  await expect(otherRow).toBeVisible()
  await expect(page.getByText('Archive', { exact: true })).toHaveCount(0)
  await page.getByTestId('list-search-open').click()
  await page.getByTestId('list-search').fill('견적서')
  await expect(targetRow).toBeVisible()
  await expect(otherRow).toHaveCount(0)
  await page.getByTestId('list-search').fill('QX-7731')
  await expect(targetRow).toHaveCount(0)
  await expect(page.getByText('No matches', { exact: true })).toBeVisible()
  await page.getByTestId('list-search').fill('Weekly sync')
  const [room] = await Promise.all([
    app.waitForEvent('window', { predicate: win => win.url().endsWith(`#room/${encodeURIComponent(target.id)}`) }),
    targetRow.locator('button').click(),
  ])
  await expect(room.getByTestId('bots-thread')).toContainText('QX-7731 agenda is drafted.')
  await page.getByTestId('list-search').press('Escape')
  await page.getByTestId('list-tab-chats').click()
  await expect.poll(() => page.getByTestId('list-chats').locator('.list-row').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-testid')))).toEqual([`list-row-${other.id}`, `list-row-${target.id}`])
  expect(await readFile(layoutFile, 'utf8')).toBe(layout)
})
