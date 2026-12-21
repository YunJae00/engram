import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { createBot, initVault, resetBotsToV2, type Bot } from 'core'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp } from './navigation.js'
import { listWindow, shownRoom } from './room-window.mjs'

test.describe.configure({ mode: 'serial' })
const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
let app: ElectronApplication
let page: Page
let garden: Bot

test.beforeAll(async () => {
  await mkdir(TMP, { recursive: true })
  const root = await mkdtemp(join(TMP, 'e2e-list-search-focus-')), userData = await mkdtemp(join(TMP, 'e2e-list-search-focus-userdata-'))
  const paths = await initVault(root, { git: false })
  await resetBotsToV2(paths)
  garden = await createBot(paths, { name: 'Garden layout' })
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
const rows = () => page.getByTestId('list-section-mine').locator('.list-row')

test('typing in the list without a click on the search field fills nothing and filters nothing', async () => {
  const listed = await rows().count()
  await page.locator('.list-body').click({ position: { x: 4, y: 4 } })
  await page.keyboard.type('straytext')
  await expect(search()).toHaveValue('')
  await expect(search()).not.toBeFocused()
  await expect(page.getByTestId('list-window').locator('input:not([data-testid=list-search]), textarea')).toHaveCount(0)
  await expect(rows()).toHaveCount(listed)
  await page.keyboard.press('Escape')
  await expect(rows()).toHaveCount(listed)
})

test('the search shortcut focuses the field and the typed words go there', async () => {
  await page.keyboard.press('ControlOrMeta+f')
  await expect(search()).toBeFocused()
  await page.keyboard.type('garden')
  await expect(search()).toHaveValue('garden')
  await expect(rows()).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(search()).toHaveValue('')
  await expect(search()).not.toBeFocused()
})

test('a profile closed in the same moment the search shortcut is pressed leaves the focus in the search field', async () => {
  await page.getByTestId(`list-row-${garden.id}`).locator('button').click({ button: 'right' })
  await expect(page.getByTestId('profile-sheet')).toBeVisible()
  await page.getByTestId('profile-sheet').evaluate(node => {
    node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }))
  })
  await expect(page.getByTestId('profile-sheet')).toHaveCount(0)
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  await expect(search()).toBeFocused()
  await page.keyboard.type('layout')
  await expect(search()).toHaveValue('layout')
  await page.keyboard.press('Escape')
  await expect(search()).toHaveValue('')
})

test('a room opens with its composer focused, so typing goes into the chat and not into the list', async () => {
  await page.getByTestId(`list-row-${garden.id}`).locator('button').click()
  const room = await shownRoom(page, garden.id)
  const composer = room.getByTestId('bots-input')
  await expect(composer).toBeFocused()
  await page.keyboard.type('hello')
  await expect(composer).toHaveValue('hello')
  await expect(search()).toHaveValue('')
  await composer.fill('')
})

test('a new bot is listed at once, with no search text left to hide it', async () => {
  const existing = await page.evaluate(() => window.engram.botsList().then(list => list.map(bot => bot.id)))
  await page.getByTestId('list-plus').click()
  await page.getByTestId('list-new-bot').click()
  await expect.poll(() => page.evaluate(() => window.engram.botsList().then(list => list.length))).toBe(existing.length + 1)
  const created = await page.evaluate(ids => window.engram.botsList().then(list => list.find(bot => !ids.includes(bot.id))!.id), existing)
  await expect(page.getByTestId(`list-row-${created}`)).toBeVisible()
  await expect(search()).toHaveValue('')
  await expect(page.getByText('No bots or chats found', { exact: true })).toHaveCount(0)
})
