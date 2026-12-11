import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { appendBotTurn, createBot, initVault, resetBotsToV2, type Bot, type VaultPaths } from 'core'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, seededRoom, sendEngramEvent, windowPng, windowSize } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'

test.describe.configure({ mode: 'serial' })
const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const FIRST_TITLE = 'Cobalt deployment decisions for the next three release cycles'
const STAMP = new Date(Date.now() - 60 * 60_000).toISOString()
const GONE = ['app-sidebar', 'app-sidebar-open', 'engram-menu-button', 'engram-menu', 'topbar', 'sidebar-create', 'bot-welcome', 'create-bot-dialog']
let app: ElectronApplication
let page: Page
let paths: VaultPaths
let screenshots: string, root: string, userData: string
const bots: Bot[] = []

async function launch(): Promise<void> {
  app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: { ...process.env, ENGRAM_VAULT: root, ENGRAM_USERDATA: userData, ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1' } })
  page = await listWindow(app)
  await windowSize(app, page, 400, 840)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(page.getByTestId('list-window')).toBeVisible()
}

test.beforeAll(async () => {
  await mkdir(TMP, { recursive: true })
  root = await mkdtemp(join(TMP, 'e2e-list-rows-'))
  userData = await mkdtemp(join(TMP, 'e2e-list-rows-userdata-'))
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'en' }))
  paths = await initVault(root, { git: false }); await resetBotsToV2(paths)
  screenshots = await mkdtemp(join(TMP, 'list-rows-shots-'))
  for (let index = 0; index < 28; index++) {
    const bot = await createBot(paths, { name: index === 0 ? FIRST_TITLE : `Project ${String(index).padStart(2, '0')} planning and delivery conversation` })
    bots.push(bot)
    await appendBotTurn(paths, bot.id, { role: 'user', text: 'Review the project details.', at: STAMP })
    await appendBotTurn(paths, bot.id, {
      role: index === 1 ? 'user' : 'assistant',
      text: index === 0 ? '**Tomorrow’s checkpoint is ready.**' : index === 1 ? 'Please verify the handoff checklist.' : `The project ${index} review is complete.`,
      at: STAMP,
    })
  }
  const weekly = await createBot(paths, { name: '주간회의' })
  bots.push(weekly)
  for (const [role, text] of [['user', '법무팀 검토 일정 잡아 주세요'], ['assistant', '11/16 오전으로 잡았습니다.'], ['user', 'Thanks.'], ['assistant', 'Done.']] as const) await appendBotTurn(paths, weekly.id, { role, text, at: STAMP })
  await launch()
})

test.afterAll(async () => { await closeTestApp(app) })

async function capture(name: string, target: Page = page): Promise<void> {
  await writeFile(join(screenshots, name), await windowPng(app, target))
}

const row = (id: string) => page.getByTestId(`list-row-${id}`)
const menus = () => page.locator('[role="menu"], .sidebar-organize-menu, .sidebar-menu, [role="dialog"][aria-label^="Options for"]')
const listed = () => page.getByTestId('list-section-mine').locator('.list-row').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-testid')))
const chats = (ids: string[]) => page.getByTestId('list-chats').locator('.list-row').evaluateAll((nodes, want) => nodes.map(node => node.getAttribute('data-testid')!.slice('list-row-'.length)).filter(id => want.includes(id)), ids)

test('rows show the name, the last line without markdown, a time and a face, and keep them after reload', async () => {
  const first = row(bots[0]!.id)
  await expect(first.locator('.list-row-name')).toHaveText(bots[0]!.name)
  await expect(first.locator('.list-row-line')).toHaveText('Tomorrow’s checkpoint is ready.')
  await expect(first.locator('.list-row-time')).not.toHaveText('')
  await expect(first.locator('.list-row-face .avatar')).toBeVisible()
  await expect(row(bots[1]!.id).locator('.list-row-line')).toHaveText('You: Please verify the handoff checklist.')
  const saved = await page.evaluate(id => window.engram.botsList().then(list => list.find(bot => bot.id === id)), bots[0]!.id)
  expect(saved?.lastMessage).toMatchObject({ role: 'assistant', text: '**Tomorrow’s checkpoint is ready.**', at: STAMP })
  const room = await roomWindow(app, bots[0]!.id)
  await expect(room.getByTestId('bots-thread')).toContainText('Tomorrow’s checkpoint is ready.')
  await page.reload()
  await expect(first.locator('.list-row-line')).toHaveText('Tomorrow’s checkpoint is ready.')
  await expect(first.locator('.list-row-time')).not.toHaveText('')
})

test('rows are not draggable: a drag gesture leaves the order alone', async () => {
  const source = row(bots[2]!.id), target = row(bots[0]!.id)
  await target.scrollIntoViewIfNeeded()
  await expect(source).not.toHaveAttribute('draggable')
  await expect(source.locator('button')).not.toHaveAttribute('draggable')
  const order = await listed()
  const transfer = await page.evaluateHandle(() => new DataTransfer())
  await source.dispatchEvent('dragstart', { dataTransfer: transfer })
  const box = (await target.boundingBox())!
  await target.dispatchEvent('dragover', { dataTransfer: transfer, clientY: box.y + 4 })
  await target.dispatchEvent('drop', { dataTransfer: transfer, clientY: box.y + 4 })
  await source.dispatchEvent('dragend', { dataTransfer: transfer })
  await transfer.dispose()
  await sendEngramEvent(app, { type: 'bots:changed' })
  await page.waitForTimeout(400)
  expect(await listed()).toEqual(order)
  await capture('list-no-insertion.png')
})

test('the list and a room carry no sidebar, top bar, app menu or memory screen', async () => {
  const room = await roomWindow(app, bots[2]!.id)
  for (const target of [page, room]) {
    for (const id of GONE) await expect(target.getByTestId(id)).toHaveCount(0)
    await expect(target.locator('[data-testid^="activity-"]')).toHaveCount(0)
    await expect(target.getByRole('group', { name: 'Workspace mode' })).toHaveCount(0)
  }
})

test('+ opens its two-item menu from the keyboard, stays inside the window and dismisses, and empty space opens no menu, in both themes', async () => {
  for (const [width, theme] of [[400, 'light'], [320, 'dark']] as const) {
    await windowSize(app, page, width, 840)
    await page.evaluate(async theme => window.engram.settingsSet({ ...await window.engram.settingsGet(), theme }), theme)
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    const body = page.locator('.list-body')
    await body.evaluate(node => { node.scrollTop = node.scrollHeight })
    const box = (await body.boundingBox())!
    await page.mouse.click(box.x + box.width - 4, box.y + box.height - 2, { button: 'right' })
    await expect(menus()).toHaveCount(0)
    await page.getByTestId('list-plus').focus()
    await page.keyboard.press('Enter')
    const menu = page.getByTestId('list-plus-menu')
    await expect(menu).toBeVisible()
    await expect(menu.getByRole('menuitem')).toHaveCount(2)
    await expect(page.getByTestId('list-add-friend')).toBeFocused()
    await expect.poll(() => menu.evaluate(node => { const box = node.getBoundingClientRect(); return box.left >= 0 && box.right <= innerWidth })).toBe(true)
    await capture(`list-plus-${theme}.png`)
    await page.keyboard.press('Escape'); await expect(menu).toHaveCount(0)
    await body.evaluate(node => { node.scrollTop = 0 })
  }
  await windowSize(app, page, 400, 840)
  await page.evaluate(async () => window.engram.settingsSet({ ...await window.engram.settingsGet(), theme: 'light' }))
})

test('+ and search stay in view while the long list scrolls', async () => {
  const plus = page.getByTestId('list-plus')
  const before = (await plus.boundingBox())!
  const body = page.locator('.list-body')
  expect(await body.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true)
  await body.evaluate(node => { node.scrollTop = node.scrollHeight })
  await expect.poll(() => body.evaluate(node => node.scrollTop)).toBeGreaterThan(0)
  await expect(plus).toBeInViewport()
  await expect(page.getByTestId('list-search')).toBeInViewport()
  expect(Math.abs((await plus.boundingBox())!.y - before.y)).toBeLessThanOrEqual(1)
  await body.evaluate(node => { node.scrollTop = 0 })
})

test('a long-titled conversation ellipsizes its name and keeps its row inside the list', async () => {
  const first = row(bots[0]!.id)
  await first.scrollIntoViewIfNeeded()
  expect(await first.locator('.list-row-name').evaluate(node => node.scrollWidth > node.clientWidth && getComputedStyle(node).textOverflow === 'ellipsis')).toBe(true)
  expect(await first.evaluate(node => node.getBoundingClientRect().right <= innerWidth)).toBe(true)
})

test('words from earlier messages are in the room that opens from its row', async () => {
  const weekly = bots.at(-1)!
  await expect(row(weekly.id).locator('.list-row-line')).toHaveText('Done.')
  const room = await roomWindow(app, weekly.id)
  await expect(room.getByTestId('bots-thread')).toContainText('법무팀 검토 일정 잡아 주세요')
})

test('the list fits light, dark and narrow windows with captured examples', async () => {
  for (const [theme, width] of [['light', 400], ['dark', 400], ['light', 320], ['dark', 320]] as const) {
    await windowSize(app, page, width, 840)
    await page.evaluate(async value => window.engram.settingsSet({ ...await window.engram.settingsGet(), theme: value }), theme)
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await expect(page.getByTestId('list-plus')).toBeInViewport()
    await expect(page.getByTestId('list-settings')).toBeInViewport()
    expect(await page.getByTestId('list-window').evaluate(node => {
      const box = node.getBoundingClientRect()
      return box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight + 1 && node.scrollWidth <= node.clientWidth
    })).toBe(true)
    await capture(`list-${theme}-${width}.png`)
  }
  await windowSize(app, page, 400, 840)
  await page.evaluate(async () => window.engram.settingsSet({ ...await window.engram.settingsGet(), theme: 'light' }))
})

test('rows open no options menu; an old pin on disk keeps the order and survives reload untouched', async () => {
  const id = bots[1]!.id
  await row(id).scrollIntoViewIfNeeded()
  await row(id).locator('button').click({ button: 'right' })
  await expect(menus()).toHaveCount(0)
  await expect(page.getByTestId('profile-sheet')).toBeVisible()
  await page.keyboard.press('Escape')
  const order = await listed()
  const file = join(paths.cache, 'sidebar-layout.json')
  const layout = JSON.stringify({ chat: { folders: [{ id: 'old', name: 'Release decisions' }], items: [{ id, folder: null, pinned: true }, { id: bots[0]!.id, folder: 'old' }] }, routine: { folders: [], items: [] } })
  await writeFile(file, layout)
  await sendEngramEvent(app, { type: 'bots:changed' })
  await page.waitForTimeout(400)
  expect(await listed()).toEqual(order)
  await page.reload()
  await expect(row(id)).toBeVisible()
  expect(await listed()).toEqual(order)
  await expect(page.locator('[data-pinned]')).toHaveCount(0)
  await expect(page.getByText('Release decisions', { exact: true })).toHaveCount(0)
  expect(await readFile(file, 'utf8')).toBe(layout)
  await capture('list-old-pin.png')
})

test('a bot made from + opens its own room with nothing sent', async () => {
  const before = await page.evaluate(() => window.engram.botsList())
  const room = await seededRoom(app, 'Release checklist')
  await expect(room.getByTestId('bots-input')).toBeFocused()
  const after = await page.evaluate(() => window.engram.botsList())
  expect(after).toHaveLength(before.length + 1)
  const created = after.find(bot => !before.some(old => old.id === bot.id))!
  expect(room.url().endsWith(`#room/${encodeURIComponent(created.id)}`)).toBe(true)
  await expect(row(created.id)).toBeVisible()
  expect(await page.evaluate(id => window.engram.botTranscript(id), created.id)).toEqual([])
  expect(await page.evaluate(() => window.engram.chatActive())).toEqual([])
  await capture('new-bot-room.png', room)
})

test('each room window keeps its own draft and holds one chat view', async () => {
  const one = await roomWindow(app, bots[2]!.id), two = await roomWindow(app, bots[1]!.id)
  for (const room of [one, two]) {
    for (const id of ['mission-layout-1', 'mission-layout-2', 'mission-layout-4', 'mission-control', 'mission-add-menu']) await expect(room.getByTestId(id)).toHaveCount(0)
    await expect(room.locator('.mission-tile, .mini-chat')).toHaveCount(0)
    await expect(room.getByTestId('room-view')).toHaveCount(1)
  }
  await expect(two.getByTestId('bots-thread')).toContainText('Please verify the handoff checklist.')
  await one.getByTestId('bots-input').fill('First conversation draft')
  await two.getByTestId('bots-input').fill('Second conversation draft')
  await expect(one.getByTestId('bots-input')).toHaveValue('First conversation draft')
  await expect(two.getByTestId('bots-input')).toHaveValue('Second conversation draft')
  expect(await roomWindow(app, bots[2]!.id)).toBe(one)
  await expect(one.getByTestId('bots-input')).toHaveValue('First conversation draft')
  await capture('room-drafts.png', one)
})

test('the chats tab follows the latest activity whatever the old pins, live and after relaunch', async () => {
  const at = (minutes: number) => new Date(Date.now() - minutes * 60_000)
  const [pinned, a, b] = [await createBot(paths, { name: 'Pinned older conversation' }, at(50)), await createBot(paths, { name: 'Pasta conversation' }, at(30)), await createBot(paths, { name: 'Airpods conversation' }, at(18))]
  await appendBotTurn(paths, pinned.id, { role: 'user', text: 'Older.', at: at(40).toISOString() })
  await appendBotTurn(paths, a.id, { role: 'user', text: 'Pasta?', at: at(20).toISOString() }); await appendBotTurn(paths, b.id, { role: 'assistant', text: 'Airpods.', at: at(16).toISOString() })
  await writeFile(join(paths.cache, 'sidebar-layout.json'), JSON.stringify({ chat: { folders: [], items: [{ id: pinned.id, folder: null, pinned: true }] }, routine: { folders: [], items: [] } }))
  const ids = [pinned.id, a.id, b.id]
  await sendEngramEvent(app, { type: 'bots:changed' })
  await page.getByTestId('list-tab-chats').click()
  await expect.poll(() => chats(ids)).toEqual([b.id, a.id, pinned.id])
  await expect(page.locator('[data-pinned]')).toHaveCount(0)
  await appendBotTurn(paths, a.id, { role: 'assistant', text: 'Fresh pasta.', at: at(1).toISOString() }); await sendEngramEvent(app, { type: 'bots:changed' })
  await expect.poll(() => chats(ids)).toEqual([a.id, b.id, pinned.id])
  await closeTestApp(app); await launch()
  await page.getByTestId('list-tab-chats').click()
  await expect.poll(() => chats(ids)).toEqual([a.id, b.id, pinned.id])
  await expect(page.locator('[data-pinned]')).toHaveCount(0)
})

test('a row waiting on a choice says so, then shows the preview again once it is answered', async () => {
  await page.getByTestId('list-tab-people').click()
  const id = bots[3]!.id
  await appendBotTurn(paths, id, { role: 'assistant', text: 'Which day?', options: ['Monday', 'Tuesday'], at: new Date().toISOString() })
  await sendEngramEvent(app, { type: 'bots:changed' })
  await expect(row(id).locator('.list-row-line')).toHaveText('Waiting for your answer')
  await appendBotTurn(paths, id, { role: 'user', text: 'Monday', at: new Date().toISOString() })
  await sendEngramEvent(app, { type: 'bots:changed' })
  await expect(row(id).locator('.list-row-line')).toHaveText('You: Monday')
})
