import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { initVault } from 'core'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openSettings, sendEngramEvent, windowPng } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'

let app: ElectronApplication, page: Page, popup: Page
const tmp = fileURLToPath(new URL('../../../tmp/', import.meta.url))
test.describe.configure({ mode: 'serial' })
test.beforeAll(async () => {
  await mkdir(tmp, { recursive: true })
  const vault = await mkdtemp(join(tmp, 'quick-bot-vault-')), responses = await mkdtemp(join(tmp, 'quick-bot-responses-'))
  await initVault(vault, { git: false })
  await writeFile(join(responses, 'default.md'), 'Your quick Bot is ready. No external changes were made.')
  app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: { ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: await mkdtemp(join(tmp, 'quick-bot-data-')), ENGRAM_ENGINE: 'mock', ENGRAM_MOCK_DIR: responses, ENGRAM_HIDDEN: '1', ENGRAM_DEVELOPER_FIXTURE: '0', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1' } })
  page = await listWindow(app)
  await expect(page.getByTestId('list-window')).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.engram.botsList().then(() => true).catch(() => false))).toBe(true)
})
test.afterAll(async () => { await app?.close() })
async function visible() {
  return app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('#quick'))?.isVisible() ?? false)
}
async function openPopup() {
  await page.evaluate(() => window.engram.showQuickBot())
  popup = app.windows().find(window => window.url().endsWith('#quick'))!
  await expect(popup.getByTestId('quick-capture')).toBeVisible()
  await expect.poll(visible).toBe(true)
}
async function primaryId() {
  return page.evaluate(() => window.engram.botsList().then(bots => bots.find(bot => bot.primary)!.id))
}
async function transcriptHas(id: string, text: string) {
  await expect.poll(() => page.evaluate(({ id, text }) => window.engram.botTranscript(id).then(turns => turns.some(turn => turn.role === 'user' && turn.text === text)), { id, text })).toBe(true)
}
async function answeredAndIdle(id: string, text: string) {
  await expect.poll(() => page.evaluate(async ({ id, text }) => {
    const turns = await window.engram.botTranscript(id)
    const asked = turns.map(turn => turn.role === 'user' && turn.text === text).lastIndexOf(true)
    return asked >= 0 && turns.slice(asked + 1).some(turn => turn.role === 'assistant') && !(await window.engram.chatActive()).includes(`bot-${id}`)
  }, { id, text }), { timeout: 60_000 }).toBe(true)
}

test('Developers entry points are hidden without removing stored preferences', async () => {
  await expect(page.getByTestId('activity-developers')).toHaveCount(0)
  await openSettings(app)
  for (const size of [{ width: 1000, height: 740 }, { width: 600, height: 800 }]) {
    await page.setViewportSize(size)
    const close = page.getByRole('button', { name: 'Close settings', exact: true })
    await expect(close).toBeVisible()
    expect(await close.evaluate(node => {
      const box = node.getBoundingClientRect()
      for (let above: Element | null = node; above; above = above.parentElement) if (getComputedStyle(above).getPropertyValue('-webkit-app-region') === 'no-drag') return []
      return [...document.querySelectorAll<HTMLElement>('*')].filter(one => getComputedStyle(one).getPropertyValue('-webkit-app-region') === 'drag').map(one => ({ name: one.className, box: one.getBoundingClientRect() }))
        .filter(one => one.box.left < box.right && one.box.right > box.left && one.box.top < box.bottom && one.box.bottom > box.top).map(one => one.name)
    }), 'a window drag strip lies under the close button and nothing above it takes it out of the strip').toEqual([])
    expect((await page.getByTestId('settings-view').boundingBox())!.y).toBeGreaterThanOrEqual(0)
    await windowPng(app, page, join(tmp, `settings-safe-controls-${size.width}.png`))
  }
  await page.setViewportSize({ width: 1000, height: 740 })
  await expect(page.getByTestId('settings-developers')).toHaveCount(0)
  await expect(page.getByRole('checkbox', { name: 'Developers', exact: true })).toHaveCount(0)
  await expect(page.getByText('New bot anywhere')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.dispatchEvent(new Event('engram:open-developers')))
  await expect(page.getByTestId('developers-view')).toHaveCount(0)
  expect(await page.evaluate(() => Object.keys(window.engram).filter(name => name.startsWith('dev') && name !== 'devUsage'))).toEqual([])
})

test('popup is compact, focused, preserves dismissed drafts and supports new lines', async () => {
  await openPopup()
  const input = popup.getByTestId('quick-input')
  await expect(input).toBeFocused()
  await expect(popup.getByRole('button')).toHaveCount(3)
  await windowPng(app, popup, join(tmp, 'quick-bot-empty.png'))
  await expect(popup.getByRole('button', { name: 'Send', exact: true })).toBeDisabled()
  await input.fill('Keep this draft')
  await input.press('Shift+Enter')
  await input.type('Second line')
  await expect(input).toHaveValue('Keep this draft\nSecond line')
  await input.press('Escape')
  await expect.poll(visible).toBe(false)
  await openPopup()
  await expect(input).toHaveValue('Keep this draft\nSecond line')
  await expect(input).toBeFocused()
  const bounds = await app.evaluate(({ BrowserWindow, screen }) => {
    const window = BrowserWindow.getAllWindows().find(one => one.webContents.getURL().endsWith('#quick'))!
    return { bounds: window.getBounds(), area: screen.getDisplayMatching(window.getBounds()).workArea }
  })
  expect(bounds.bounds.width).toBeLessThanOrEqual(480)
  expect(bounds.bounds.x).toBeGreaterThanOrEqual(bounds.area.x)
  expect(bounds.bounds.y + bounds.bounds.height).toBeLessThanOrEqual(bounds.area.y + bounds.area.height)
  await windowPng(app, popup, join(tmp, 'quick-bot-light.png'))
  await popup.evaluate(async () => window.engram.settingsSet({ ...await window.engram.settingsGet(), theme: 'dark' }))
  await expect(popup.locator('html')).toHaveAttribute('data-theme', 'dark')
  await windowPng(app, popup, join(tmp, 'quick-bot-dark.png'))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(one => one.webContents.getURL().endsWith('#quick'))!.emit('blur'))
  await expect.poll(visible).toBe(false)
})

test('the add menu expands above the input, attaches files and opens the app without losing the draft', async () => {
  await openPopup()
  await popup.getByTestId('quick-input').fill('Use this attachment')
  await popup.getByRole('button', { name: 'More', exact: true }).click()
  await expect(popup.getByRole('button', { name: 'Attach files', exact: true })).toBeVisible()
  const menu = (await popup.getByRole('group', { name: 'More' }).boundingBox())!
  expect(menu.y + menu.height).toBeLessThan((await popup.locator('.quick-bar').boundingBox())!.y)
  await windowPng(app, popup, join(tmp, 'quick-bot-menu.png'))
  await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, join(tmp, 'quick-bot-attachment.txt'))
  await writeFile(join(tmp, 'quick-bot-attachment.txt'), 'Quick attachment evidence')
  await popup.getByRole('button', { name: 'Attach files', exact: true }).click()
  await expect(popup.getByRole('button', { name: 'Remove quick-bot-attachment.txt' })).toBeVisible()
  await expect.poll(visible).toBe(true)
  await popup.getByRole('button', { name: 'More', exact: true }).click()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => !window.webContents.getURL().includes('#'))!.minimize())
  await popup.getByRole('button', { name: 'Open Openus', exact: true }).click()
  await expect.poll(visible).toBe(false)
  expect(await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(window => !window.webContents.getURL().includes('#'))!
    return window.isVisible() && !window.isMinimized()
  })).toBe(true)
  await openPopup()
  await expect(popup.getByTestId('quick-input')).toHaveValue('Use this attachment')
  await popup.getByTestId('quick-input').press('Enter')
  await expect.poll(visible).toBe(false)
  const id = await primaryId()
  await expect.poll(() => page.evaluate(async id => (await window.engram.botTranscript(id)).some(turn => turn.role === 'user' && turn.attachments?.length === 1), id)).toBe(true)
  await answeredAndIdle(id, 'Use this attachment')
})

test('invalid input creates nothing; Enter sends to the primary bot and starts the normal task', async () => {
  const id = await primaryId()
  const initial = await page.evaluate(() => window.engram.botsList().then(bots => bots.length))
  for (const text of ['', ' ', 'x'.repeat(20_001)]) {
    expect(await page.evaluate(text => window.engram.quickBot(text).then(() => false).catch(() => true), text)).toBe(true)
  }
  expect(await page.evaluate(() => window.engram.botsList().then(bots => bots.length))).toBe(initial)
  await openPopup()
  await popup.getByTestId('quick-input').fill('Say hello from my quick Bot')
  await popup.getByTestId('quick-input').press('Enter')
  await expect.poll(visible).toBe(false)
  await transcriptHas(id, 'Say hello from my quick Bot')
  expect(await page.evaluate(() => window.engram.botsList().then(bots => bots.length))).toBe(initial)
  const room = await roomWindow(app, id)
  await expect(room.getByTestId('room-head').locator('svg:not(.avatar > [data-art] svg)')).toHaveCount(0)
  await expect(room.getByTestId('bots-thread').getByText('Say hello from my quick Bot', { exact: true })).toBeVisible()
  await answeredAndIdle(id, 'Say hello from my quick Bot')
  await openPopup()
  await expect(popup.getByTestId('quick-input')).toHaveValue('')
  await popup.getByTestId('quick-input').press('Escape')
})

test('a quick send keeps the primary chat draft', async () => {
  const id = await primaryId()
  const initial = await page.evaluate(() => window.engram.botsList().then(bots => bots.length))
  const room = await roomWindow(app, id)
  await room.getByTestId('bots-input').fill('Unsent primary draft')
  await openPopup()
  await popup.getByTestId('quick-input').fill('Second quick message')
  await popup.getByTestId('quick-input').press('Enter')
  await expect.poll(visible).toBe(false)
  await transcriptHas(id, 'Second quick message')
  await expect(room.getByTestId('bots-input')).toHaveValue('Unsent primary draft')
  expect(await page.evaluate(() => window.engram.botsList().then(bots => bots.length))).toBe(initial)
  await answeredAndIdle(id, 'Second quick message')
  await room.getByTestId('bots-input').fill('')
})

test('missing AI keeps the draft, and composition Enter never submits', async () => {
  const initial = await page.evaluate(() => window.engram.botsList().then(bots => bots.length))
  await app.evaluate(() => { process.env['ENGRAM_ENGINE'] = 'none' })
  await openPopup()
  const input = popup.getByTestId('quick-input')
  await input.fill('한글 작성 중')
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await expect(input).toHaveValue('한글 작성 중')
  await expect(popup.getByRole('alert')).toHaveCount(0)
  await input.press('Enter')
  await expect(popup.getByRole('alert')).toContainText('Connect an AI')
  await expect(input).toHaveValue('한글 작성 중')
  await expect.poll(visible).toBe(true)
  expect(await page.evaluate(() => window.engram.botsList().then(bots => bots.length))).toBe(initial)
  await popup.getByTestId('quick-input').press('Escape')
})

test('spoken progress stays out of the chat, the live step line shows the tool step, and one final result lands', async () => {
  const bot = await page.evaluate(() => window.engram.botsList().then(bots => bots.at(-1)!))
  const room = await roomWindow(app, bot.id)
  const tile = room.getByTestId('bots-thread')
  await expect(tile).toBeVisible()
  const channel = `bot-${bot.id}`
  for (const event of [{ type: 'bot:continue', botId: bot.id }, { type: 'bot:working', channel, working: true }, { type: 'chat:token', channel, text: 'Checking your work now.' }, { type: 'chat:token', channel, text: '', reset: true }, { type: 'bot:step', channel, line: 'read_open_page: Current page' }]) await sendEngramEvent(app, event)
  await expect(room.getByTestId('bots-typing')).toHaveText('Reading “Current page”')
  await expect(tile).not.toContainText('Checking your work now.')
  for (const event of [{ type: 'chat:done', channel, text: 'One final checked result.' }, { type: 'bot:working', channel, working: false }]) await sendEngramEvent(app, event)
  await expect(tile.getByText('One final checked result.', { exact: true })).toHaveCount(1)
  await expect(tile).not.toContainText('Checking your work now.')
  await expect(room.getByTestId('bots-typing')).toHaveCount(0)
})
