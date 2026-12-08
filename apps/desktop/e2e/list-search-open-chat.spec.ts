import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { appendBotTurn, createBot, initVault, resetBotsToV2, type Bot, type VaultPaths } from 'core'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, sendEngramEvent } from './navigation.js'
import { listWindow } from './room-window.mjs'

test.describe.configure({ mode: 'serial' })
const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const EARLY = new Date(Date.now() - 90 * 60_000).toISOString()
const LATE = new Date(Date.now() - 60 * 60_000).toISOString()
let app: ElectronApplication
let page: Page
let paths: VaultPaths
let alpha: Bot
let beta: Bot
let layout: string

test.beforeAll(async () => {
  await mkdir(TMP, { recursive: true })
  const root = await mkdtemp(join(TMP, 'e2e-list-search-open-chat-')), userData = await mkdtemp(join(TMP, 'e2e-list-search-open-chat-userdata-'))
  paths = await initVault(root, { git: false })
  await resetBotsToV2(paths)
  alpha = await createBot(paths, { name: 'Alpha garden plan' })
  for (const [role, text] of [['user', 'Order the tulip bulbs.'], ['assistant', 'Tulip order placed.']] as const) await appendBotTurn(paths, alpha.id, { role, text, at: EARLY })
  beta = await createBot(paths, { name: 'Beta budget review' })
  for (const [role, text] of [['user', 'Check the quarterly numbers.'], ['assistant', 'Numbers checked.']] as const) await appendBotTurn(paths, beta.id, { role, text, at: LATE })
  layout = JSON.stringify({ chat: { folders: [], items: [{ id: alpha.id, folder: null, pinned: true }, { id: beta.id, folder: null }] }, routine: { folders: [], items: [] } })
  await writeFile(join(paths.cache, 'sidebar-layout.json'), layout)
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'en' }))
  app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: root, ENGRAM_USERDATA: userData,
    ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1',
  } })
  page = await listWindow(app)
  await expect(page.getByTestId('list-window')).toBeVisible()
})

test.afterAll(async () => { await closeTestApp(app) })

const search = () => page.getByTestId('list-search')
const row = (bot: Bot | string) => page.getByTestId(`list-row-${typeof bot === 'string' ? bot : bot.id}`)
const chats = () => page.getByTestId('list-chats').locator('.list-row').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-testid')))
async function find(query: string): Promise<void> {
  if (!await search().count()) await page.getByTestId('list-search-open').click()
  await search().fill(query)
}
async function open(bot: Bot): Promise<Page> {
  const [room] = await Promise.all([
    app.waitForEvent('window', { predicate: win => win.url().endsWith(`#room/${encodeURIComponent(bot.id)}`) }),
    row(bot).locator('button').click(),
  ])
  return room
}

test('words from one chat\'s last line find exactly that chat, and it opens with one click', async () => {
  await find('Tulip order')
  await expect(page.getByTestId('list-section-mine').locator('.list-row')).toHaveCount(1)
  await expect(row(alpha)).toBeVisible()
  await expect(row(beta)).toHaveCount(0)
  const room = await open(alpha)
  await expect(room.getByTestId('bots-thread')).toContainText('Tulip order placed.')
})

test('words found nowhere match nothing and say so', async () => {
  await find('orchid greenhouse')
  await expect(page.locator('.list-row')).toHaveCount(0)
  await expect(page.getByText('No matches', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(row(alpha)).toBeVisible()
  await expect(row(beta)).toBeVisible()
})

test('the chats tab lists newest first whatever the old pin says, and the search filters it too', async () => {
  await page.getByTestId('list-tab-chats').click()
  await expect.poll(chats).toEqual([`list-row-${beta.id}`, `list-row-${alpha.id}`])
  await sendEngramEvent(app, { type: 'bots:changed' })
  await page.waitForTimeout(400)
  expect(await chats()).toEqual([`list-row-${beta.id}`, `list-row-${alpha.id}`])
  await find('quarterly')
  await expect.poll(chats).toEqual([`list-row-${beta.id}`])
  await page.keyboard.press('Escape')
  await appendBotTurn(paths, alpha.id, { role: 'assistant', text: 'The bulbs arrive Friday.', at: new Date().toISOString() })
  await sendEngramEvent(app, { type: 'bots:changed' })
  await expect.poll(chats).toEqual([`list-row-${alpha.id}`, `list-row-${beta.id}`])
  await expect(page.locator('[data-pinned]')).toHaveCount(0)
  expect(await readFile(join(paths.cache, 'sidebar-layout.json'), 'utf8')).toBe(layout)
  await page.getByTestId('list-tab-people').click()
})

test('a new bot from + is listed at once and opens in its own room', async () => {
  const existing = await page.evaluate(() => window.engram.botsList().then(list => list.map(bot => bot.id)))
  const opened = app.waitForEvent('window', { predicate: win => win.url().includes('#room/') && !existing.some(id => win.url().endsWith(`#room/${encodeURIComponent(id)}`)) })
  await page.getByTestId('list-plus').click()
  await page.getByTestId('list-new-bot').click()
  await expect.poll(() => page.evaluate(() => window.engram.botsList().then(list => list.length))).toBe(existing.length + 1)
  const created = await page.evaluate(ids => window.engram.botsList().then(list => list.find(bot => !ids.includes(bot.id))!.id), existing)
  await expect(row(created)).toBeVisible()
  expect((await opened).url().endsWith(`#room/${encodeURIComponent(created)}`)).toBe(true)
  await expect(page.getByText('No matches', { exact: true })).toHaveCount(0)
})
