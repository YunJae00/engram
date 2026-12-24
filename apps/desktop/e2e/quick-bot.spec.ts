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
  const profile = await mkdtemp(join(tmp, 'quick-bot-data-'))
  await writeFile(join(profile, 'settings.json'), JSON.stringify({ uiLanguage: 'en' }))
  await writeFile(join(responses, 'default.md'), 'Your quick Bot is ready. No external changes were made.')
  app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: { ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile, ENGRAM_ENGINE: 'mock', ENGRAM_TEST_SPEECH: 'unavailable', ENGRAM_MOCK_DIR: responses, ENGRAM_HIDDEN: '1', ENGRAM_DEVELOPER_FIXTURE: '0', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1' } })
  page = await listWindow(app)
  await expect(page.getByTestId('list-window')).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.engram.botsList().then(() => true).catch(() => false))).toBe(true)
})
test.afterAll(async () => { await app?.close() })
async function visible() {
  return app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('#voice'))?.isVisible() ?? false)
}
async function openPopup() {
  await page.evaluate(() => window.engram.toggleVoice())
  popup = app.windows().find(window => window.url().endsWith('#voice'))!
  await expect(popup.getByTestId('voice-pill')).toBeVisible()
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
  await expect(page.getByText('Speak a request anywhere')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.dispatchEvent(new Event('engram:open-developers')))
  await expect(page.getByTestId('developers-view')).toHaveCount(0)
  expect(await page.evaluate(() => Object.keys(window.engram).filter(name => name.startsWith('dev') && name !== 'devUsage'))).toEqual([])
})

test('the pill is compact, sits at the top centre, takes no focus when it opens, keeps a dismissed draft and follows the theme', async () => {
  await openPopup()
  const input = popup.getByTestId('voice-input')
  await expect(input).not.toBeFocused()
  await expect(popup.getByRole('button')).toHaveCount(2)
  await expect(popup.getByTestId('voice-pill')).toHaveAttribute('data-state', 'idle')
  await expect(input).toHaveAttribute('placeholder', 'Talk or type')
  await windowPng(app, popup, join(tmp, 'voice-pill-empty.png'))
  await input.fill('Keep this draft')
  await input.press('Escape')
  await expect.poll(visible).toBe(false)
  await openPopup()
  await expect(input).toHaveValue('Keep this draft')
  const bounds = await app.evaluate(({ BrowserWindow, screen }) => {
    const window = BrowserWindow.getAllWindows().find(one => one.webContents.getURL().endsWith('#voice'))!
    return { bounds: window.getBounds(), area: screen.getDisplayMatching(window.getBounds()).workArea, focused: window.isFocused() }
  })
  expect(bounds.focused).toBe(false)
  expect(bounds.bounds.width).toBeLessThanOrEqual(420)
  expect(bounds.bounds.y).toBe(bounds.area.y + 12)
  expect(Math.abs(bounds.bounds.x + bounds.bounds.width / 2 - (bounds.area.x + bounds.area.width / 2))).toBeLessThanOrEqual(1)
  await windowPng(app, popup, join(tmp, 'voice-pill-light.png'))
  await popup.evaluate(async () => window.engram.settingsSet({ ...await window.engram.settingsGet(), theme: 'dark' }))
  await expect(popup.locator('html')).toHaveAttribute('data-theme', 'dark')
  await windowPng(app, popup, join(tmp, 'voice-pill-dark.png'))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(one => one.webContents.getURL().endsWith('#voice'))!.emit('blur'))
  await expect.poll(visible).toBe(false)
  await openPopup()
  await input.fill('')
  await input.press('Escape')
})

test('the pill has no menu and no attach control, and a click on its line opens the primary room', async () => {
  const id = await primaryId()
  await openPopup()
  await expect(popup.getByRole('group')).toHaveCount(0)
  await expect(popup.locator('input[type=file], textarea')).toHaveCount(0)
  await expect(popup.getByRole('button', { name: 'Stop', exact: true })).toBeVisible()
  await popup.getByTestId('voice-line').click()
  await expect.poll(() => app.evaluate(({ BrowserWindow }, id) => BrowserWindow.getAllWindows().some(window => window.webContents.getURL().endsWith(`#room/${encodeURIComponent(id)}`)), id)).toBe(true)
  await popup.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect.poll(visible).toBe(false)
})

test('invalid input creates nothing; Enter sends to the primary bot, raises no room window and the answer shows on the pill', async () => {
  const id = await primaryId()
  const initial = await page.evaluate(() => window.engram.botsList().then(bots => bots.length))
  await openPopup()
  for (const text of ['', ' ', 'x'.repeat(20_001)]) {
    expect(await page.evaluate(text => window.engram.voiceSay(text).then(() => false).catch(() => true), text)).toBe(true)
  }
  expect(await page.evaluate(() => window.engram.botsList().then(bots => bots.length))).toBe(initial)
  const windows = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(window => `${window.webContents.getURL().split('#')[1] ?? ''}:${window.isVisible()}`).sort())
  await popup.getByTestId('voice-input').fill('Say hello from my quick Bot')
  await popup.getByTestId('voice-input').press('Enter')
  await transcriptHas(id, 'Say hello from my quick Bot')
  await expect(popup.getByTestId('voice-input')).toHaveValue('')
  await expect(popup.getByTestId('voice-pill')).toHaveAttribute('data-state', 'answer', { timeout: 60_000 })
  await expect(popup.getByTestId('voice-line')).toContainText('Your quick Bot is ready.')
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(window => `${window.webContents.getURL().split('#')[1] ?? ''}:${window.isVisible()}`).sort())).toEqual(windows)
  await expect.poll(visible).toBe(true)
  expect(await page.evaluate(() => window.engram.botsList().then(bots => bots.length))).toBe(initial)
  const room = await roomWindow(app, id)
  await expect(room.getByTestId('room-head').locator('svg:not(.avatar > [data-art] svg)')).toHaveCount(0)
  await expect(room.getByTestId('bots-thread').getByText('Say hello from my quick Bot', { exact: true })).toBeVisible()
  await answeredAndIdle(id, 'Say hello from my quick Bot')
  await popup.getByTestId('voice-input').press('Escape')
  await expect.poll(visible).toBe(false)
})

test('a pill send keeps the primary chat draft', async () => {
  const id = await primaryId()
  const initial = await page.evaluate(() => window.engram.botsList().then(bots => bots.length))
  const room = await roomWindow(app, id)
  await room.getByTestId('bots-input').fill('Unsent primary draft')
  await openPopup()
  await popup.getByTestId('voice-input').fill('Second quick message')
  await popup.getByTestId('voice-input').press('Enter')
  await transcriptHas(id, 'Second quick message')
  await expect(room.getByTestId('bots-input')).toHaveValue('Unsent primary draft')
  expect(await page.evaluate(() => window.engram.botsList().then(bots => bots.length))).toBe(initial)
  await answeredAndIdle(id, 'Second quick message')
  await room.getByTestId('bots-input').fill('')
  await popup.getByTestId('voice-input').press('Escape')
  await expect.poll(visible).toBe(false)
})

test('missing AI keeps the draft and says so on the pill line, and composition Enter never submits', async () => {
  const id = await primaryId()
  const initial = await page.evaluate(() => window.engram.botsList().then(bots => bots.length))
  await openPopup()
  const input = popup.getByTestId('voice-input')
  await input.fill('한글 작성 중')
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await expect(input).toHaveValue('한글 작성 중')
  await app.evaluate(() => { process.env['ENGRAM_ENGINE'] = 'none' })
  await input.press('Enter')
  await expect(popup.getByTestId('voice-pill')).toHaveAttribute('data-state', 'signIn')
  await expect(popup.getByTestId('voice-line')).toHaveText('Sign in to an AI in Settings first.')
  await expect(input).toHaveValue('한글 작성 중')
  await expect.poll(visible).toBe(true)
  expect(await page.evaluate(({ id }) => window.engram.botTranscript(id).then(turns => turns.some(turn => turn.text === '한글 작성 중')), { id })).toBe(false)
  expect(await page.evaluate(() => window.engram.botsList().then(bots => bots.length))).toBe(initial)
  await input.press('Escape')
  await app.evaluate(() => { process.env['ENGRAM_ENGINE'] = 'mock' })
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
