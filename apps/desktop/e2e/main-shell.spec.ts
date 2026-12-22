import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { appendBotTurn, createBot, initVault, loadBots, resetBotsToV2 } from 'core'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, windowSize } from './navigation.js'
import { listWindow, shownRoom } from './room-window.mjs'

const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
let app: ElectronApplication, page: Page, lead = '', loom = '', kiln = ''
const dirs: string[] = []

const roomWindows = (room: string) => app.windows().filter(win => win.url().endsWith(`#room/${encodeURIComponent(room)}`))
const row = (room: string) => page.getByTestId(`list-row-${room}`).locator('button')
const current = () => page.locator('.list-row-main[aria-current]')
const shownHere = () => page.getByTestId('main-room').getByTestId('bots-thread')


test.describe.configure({ mode: 'serial' })

test.beforeAll(async () => {
  await mkdir(TMP, { recursive: true })
  const root = await mkdtemp(join(TMP, 'e2e-main-shell-')), userData = await mkdtemp(join(TMP, 'e2e-main-shell-profile-'))
  dirs.push(root, userData)
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'en' }))
  const paths = await initVault(root, { git: false })
  await resetBotsToV2(paths)
  loom = (await createBot(paths, { name: 'Loom keeper' })).id
  kiln = (await createBot(paths, { name: 'Kiln notes' })).id
  lead = (await loadBots(paths)).find(bot => bot.primary)!.id
  await appendBotTurn(paths, loom, { role: 'assistant', text: 'The warp is threaded for the blue runner.', at: '2026-02-03T08:00:00.000Z' })
  await appendBotTurn(paths, kiln, { role: 'assistant', text: 'Cone six glaze firing is booked for Friday.', at: '2026-02-03T09:00:00.000Z' })
  app = await electron.launch({
    args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
    env: { ...process.env, ENGRAM_VAULT: root, ENGRAM_USERDATA: userData, ENGRAM_ENGINE: 'none', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_HIDDEN: '1' },
  })
  page = await listWindow(app)
})

test.afterAll(async () => {
  await closeTestApp(app)
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
})

test('the edge of the list shows under the pointer, moves by drag and by arrow keys inside its limits, and keeps its place', async () => {
  await windowSize(app, page, 1040, 720)
  const grip = page.locator('.main-shell > .pane-grip'), wide = () => page.getByTestId('list-window').evaluate(node => node.getBoundingClientRect().width)
  const line = () => grip.evaluate(node => getComputedStyle(node, '::after').opacity)
  await page.mouse.move(700, 400)
  await expect.poll(line).toBe('0')
  const edge = (await grip.boundingBox())!, x = edge.x + edge.width / 2, before = await wide()
  await page.mouse.move(x, 400)
  await expect.poll(line).toBe('1')
  await page.mouse.down()
  await page.mouse.move(x + 30, 400, { steps: 3 })
  await page.mouse.up()
  await expect.poll(wide).toBe(before + 30)
  await page.mouse.move(700, 400)
  await expect.poll(line).toBe('0')
  await grip.press('ArrowLeft')
  await expect.poll(wide).toBe(before + 14)
  await expect.poll(line).toBe('1')
  await grip.press('End')
  await expect.poll(wide).toBe(360)
  await grip.press('Home')
  await expect.poll(wide).toBe(260)
  await page.reload()
  await expect(page.getByTestId('list-window')).toBeVisible()
  await expect.poll(wide).toBe(260)
  await page.evaluate(() => localStorage.removeItem('engram:sidebar-width'))
  await page.reload()
  await expect.poll(wide).toBe(before)
})

test('the first window shows the list and the lead\'s room together, and a click on another row swaps the room in that same window', async () => {
  await expect(page.getByTestId('list-window')).toBeVisible()
  await shownRoom(page, lead)
  await expect(current()).toHaveCount(1)
  await expect(row(lead)).toHaveAttribute('aria-current', 'true')
  expect(app.windows()).toHaveLength(1)

  await row(loom).click()
  await shownRoom(page, loom)
  await expect(shownHere()).toHaveCount(1)
  await expect(shownHere()).toContainText('The warp is threaded for the blue runner.')
  await expect(page.getByTestId('main-room').getByTestId('room-head')).toContainText('Loom keeper')
  await expect(row(loom)).toHaveAttribute('aria-current', 'true')
  await expect(current()).toHaveCount(1)
  expect(app.windows()).toHaveLength(1)
  expect(await page.title()).not.toBe('Loom keeper')
})

test('a double click gives a room exactly one window of its own, the main window goes back to the room before it, and that row then only brings its window forward', async () => {
  await Promise.all([app.waitForEvent('window', { predicate: win => win.url().endsWith(`#room/${encodeURIComponent(kiln)}`) }), row(kiln).dblclick()])
  await expect.poll(() => roomWindows(kiln).length).toBe(1)
  await shownRoom(page, loom)
  await expect(row(kiln)).not.toHaveAttribute('aria-current', 'true')

  await row(kiln).dblclick()
  await row(kiln).click()
  await page.waitForTimeout(400)
  expect(roomWindows(kiln)).toHaveLength(1)
  expect(app.windows()).toHaveLength(2)
  await expect(shownHere()).toHaveAttribute('data-room', loom)

  await Promise.all([roomWindows(kiln)[0]!.waitForEvent('close'), app.evaluate(({ BrowserWindow }, hash) => BrowserWindow.getAllWindows().find(one => one.webContents.getURL().endsWith(hash))!.close(), `#room/${encodeURIComponent(kiln)}`)])
  await row(kiln).click()
  await shownRoom(page, kiln)
  expect(app.windows()).toHaveLength(1)
})

test('narrower than 560 the window is the list alone and a click opens the room in its own window; widened again it shows a room beside the list', async () => {
  await windowSize(app, page, 480, 640)
  await expect(page.getByTestId('main-room')).toHaveCount(0)
  await expect(page.getByTestId('list-window')).toBeVisible()
  await expect(current()).toHaveCount(0)
  expect(await page.getByTestId('list-window').evaluate(node => node.getBoundingClientRect().width)).toBe(480)
  await Promise.all([app.waitForEvent('window', { predicate: win => win.url().endsWith(`#room/${encodeURIComponent(loom)}`) }), row(loom).click()])
  await expect.poll(() => roomWindows(loom).length).toBe(1)
  await expect(page.getByTestId('main-room')).toHaveCount(0)

  await windowSize(app, page, 1040, 720)
  await shownRoom(page, kiln)
  await Promise.all([roomWindows(loom)[0]!.waitForEvent('close'), app.evaluate(({ BrowserWindow }, hash) => BrowserWindow.getAllWindows().find(one => one.webContents.getURL().endsWith(hash))!.close(), `#room/${encodeURIComponent(loom)}`)])
  expect(app.windows()).toHaveLength(1)
})

test('the keyboard reaches everything: find, travel through the results, open one, clear, and make a bot', async () => {
  const search = page.getByTestId('list-search')
  await page.getByTestId('main-room').getByTestId('bots-input').focus()
  await page.keyboard.press('ControlOrMeta+f')
  await expect(search).toBeFocused()
  await page.keyboard.type('glaze')
  await expect(page.locator('.list-row')).toHaveCount(1)
  await expect(page.getByTestId(`list-row-${kiln}`).locator('mark')).toHaveText('glaze')
  await search.fill('keeper')
  await expect(page.getByTestId(`list-row-${loom}`).locator('.list-row-name mark')).toHaveText('keeper')

  await page.keyboard.press('ArrowDown')
  await expect(row(loom)).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(search).toBeFocused()
  await page.keyboard.press('Enter')
  await shownRoom(page, loom)
  expect(app.windows()).toHaveLength(1)

  await search.fill('no such thread anywhere')
  await expect(page.locator('.list-row')).toHaveCount(0)
  await expect(page.getByText('No bots or chats found', { exact: true })).toBeVisible()
  await search.focus()
  await page.keyboard.press('Escape')
  await expect(search).toHaveValue('')
  await expect(page.locator('.list-row')).toHaveCount(3)

  await row(lead).focus()
  await page.keyboard.press('ArrowDown')
  await expect(row(loom)).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(row(kiln)).toBeFocused()
  await page.keyboard.press('Enter')
  await shownRoom(page, kiln)

  await page.keyboard.press('ControlOrMeta+n')
  await expect(page.locator('.list-row')).toHaveCount(4)
  const made = (await page.evaluate(() => window.engram.botsList())).find(bot => ![lead, loom, kiln].includes(bot.id))
  await shownRoom(page, made!.id)
  await expect(row(made!.id)).toHaveAttribute('aria-current', 'true')
  await expect(page.getByTestId('main-room').getByTestId('room-head').getByTestId('bot-name-field')).toBeFocused()
  await expect(page.locator('[role="dialog"]')).toHaveCount(0)
  expect(app.windows()).toHaveLength(1)
})
