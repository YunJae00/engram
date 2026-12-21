import { expect, test, _electron as electron, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { createBot, initVault, resetBotsToV2 } from 'core'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, windowPng } from './navigation.js'
import { listWindow, roomWindow, shownRoom } from './room-window.mjs'

test.describe.configure({ mode: 'serial' })
let app: ElectronApplication, page: Page, room: Page, botId: string
const seats: string[] = []
const tmp = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const NARROW = { width: 780, height: 720 }, WIDE = { width: 1280, height: 900 }

test.beforeAll(async () => {
  await mkdir(tmp, { recursive: true })
  const vault = await mkdtemp(join(tmp, 'e2e-overlay-esc-vault-')), userData = await mkdtemp(join(tmp, 'e2e-overlay-esc-data-'))
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'en' }))
  const paths = await initVault(vault, { git: false })
  await resetBotsToV2(paths)
  for (const name of ['Overlay chat', 'Second chat', 'Third chat', 'Fourth chat']) seats.push((await createBot(paths, { name })).id)
  botId = seats[0]!
  app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: { ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: userData, ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_DEVELOPER_FIXTURE: '1' } })
  page = await listWindow(app)
  await page.evaluate(() => { localStorage.setItem('engram.tour.done', '1') })
  await expect(page.getByTestId('list-window')).toBeVisible()
  await page.setViewportSize(NARROW)
  room = await roomWindow(app, botId)
  await room.setViewportSize(NARROW)
})
test.afterAll(async () => { await closeTestApp(app) })

async function screenshot(shown: Page, file: string) {
  await shown.waitForTimeout(400)
  await writeFile(join(tmp, file), await windowPng(app, shown))
}
const row = () => page.getByTestId(`list-row-${botId}`).locator('button')
const sheet = () => page.getByTestId('profile-sheet')
const menu = () => page.getByTestId('list-plus-menu')
const composer = () => room.getByTestId('bots-input')
async function expectNoSidebar(shown: Page) {
  for (const id of ['app-sidebar', 'app-sidebar-open', 'app-sidebar-close']) await expect(shown.getByTestId(id)).toHaveCount(0)
  await expect(shown.locator('.sidebar-scrim')).toHaveCount(0)
}
async function typesInto(field: Locator, text: string) {
  await expect(field).toBeFocused()
  await field.page().keyboard.type(text)
  await expect(field).toHaveValue(new RegExp(`${text}$`))
}

test('the old sidebar shortcut opens nothing in the room, Esc leaves the composer and typing lands there', async () => {
  await composer().click()
  await room.keyboard.press('ControlOrMeta+B')
  await expectNoSidebar(room)
  await screenshot(room, 'overlay-esc-before.png')
  await expect(room.getByRole('textbox', { name: 'Search conversations' })).toHaveCount(0)
  await room.keyboard.press('Escape')
  await expectNoSidebar(room)
  await typesInto(composer(), 'hello')
  await screenshot(room, 'overlay-esc-after.png')
})

test('a profile sheet opened by pointer closes on a scrim click', async () => {
  await row().click({ button: 'right' })
  await expect(sheet()).toBeVisible()
  await page.locator('.sheet-scrim').click({ position: { x: 4, y: 4 } })
  await expect(sheet()).toHaveCount(0)
})

test('the plus menu opened by pointer closes on Esc', async () => {
  await page.getByTestId('list-plus').click()
  await expect(menu()).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu()).toHaveCount(0)
})

test('the old palette shortcut opens nothing, and New bot shows its room in place with no dialog to dismiss', async () => {
  await page.keyboard.press('ControlOrMeta+Shift+P')
  await expect(page.getByTestId('palette-input')).toHaveCount(0)
  const before = await page.evaluate(async () => (await window.engram.botsList()).map(bot => bot.id))
  await page.getByTestId('list-plus').click()
  const count = app.windows().length
  await page.getByTestId('list-new-bot').click()
  await expect.poll(() => page.evaluate(async () => (await window.engram.botsList()).length)).toBe(before.length + 1)
  const after = await page.evaluate(async () => (await window.engram.botsList()).map(bot => bot.id))
  expect(after.filter(id => !before.includes(id))).toHaveLength(1)
  const opened = await shownRoom(page, after.find(id => !before.includes(id))!)
  await expect(opened.getByTestId('room-view')).toBeAttached()
  await expect(page.getByTestId('create-bot-dialog')).toHaveCount(0)
  await expect(menu()).toHaveCount(0)
  expect(app.windows()).toHaveLength(count)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('list-window')).toBeVisible()
})

test('right-clicking a row opens its profile, not a menu, and Esc closes it', async () => {
  await row().click({ button: 'right' })
  await expect(page.locator('.sidebar-menu, [role="menu"]')).toHaveCount(0)
  await expect(sheet()).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(sheet()).toHaveCount(0)
  await expect(row()).toBeVisible()
})

test('right-clicking empty list space opens no create menu or sheet', async () => {
  const body = page.locator('.list-body')
  const box = (await body.boundingBox())!
  await body.click({ button: 'right', position: { x: 20, y: box.height - 4 } })
  await expect(page.getByTestId('sidebar-space-new-folder')).toHaveCount(0)
  await expect(page.locator('.sidebar-menu, [role="menu"]')).toHaveCount(0)
  await expect(sheet()).toHaveCount(0)
})

test('IME composition Esc is ignored by an open sheet', async () => {
  await row().click({ button: 'right' })
  await expect(sheet()).toBeVisible()
  await sheet().evaluate(node => {
    node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true }))
    const legacy = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    Object.defineProperty(legacy, 'keyCode', { value: 229 })
    node.dispatchEvent(legacy)
  })
  await expect(sheet()).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(sheet()).toHaveCount(0)
})

test('a field the person moves to while a new bot\'s room opens keeps the focus when the list catches up', async () => {
  const before = await page.evaluate(async () => (await window.engram.botsList()).map(bot => bot.id))
  const moved = await page.evaluateHandle(known => ({
    made: new Promise<{ kept: boolean; early: boolean }>(done => {
      const frame = () => new Promise(next => requestAnimationFrame(next))
      const field = document.querySelector<HTMLInputElement>('[data-testid=list-search]')!
      const grabbed = (event: FocusEvent) => {
        const name = event.target instanceof Element && event.target.closest('[data-testid=main-room] [data-testid=bot-name-field]')
        const id = name && document.querySelector('[data-testid=main-room] [data-room]')?.getAttribute('data-room')
        if (!id || known.includes(id)) return
        document.removeEventListener('focusin', grabbed)
        const early = !document.querySelector(`[data-testid="list-row-${id}"]`)
        field.focus()
        void (async () => {
          while (!document.querySelector(`[data-testid="list-row-${id}"]`)) await frame()
          for (let one = 0; one < 3; one++) await frame()
          done({ kept: document.activeElement === field, early })
        })()
      }
      document.addEventListener('focusin', grabbed)
    }),
  }), before)
  await page.getByTestId('list-plus').click()
  await page.getByTestId('list-new-bot').click()
  const made = await moved.evaluate(one => one.made)
  expect(made).toEqual({ kept: true, early: true })
  await page.getByTestId('list-search').blur()
})

test('the search field keeps its own Esc: it clears and leaves the search only', async () => {
  const search = page.getByTestId('list-search')
  await page.keyboard.press('ControlOrMeta+f')
  await typesInto(search, 'Overlay')
  await expect(page.getByTestId(`list-row-${seats[1]!}`)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(search).toHaveValue('')
  await expect(search).not.toBeFocused()
  await expect(search).toBeVisible()
  await expect(page.getByTestId(`list-row-${seats[1]!}`)).toBeVisible()
})

test('a wide room and a resize keep one chat with no sidebar', async () => {
  await room.setViewportSize(WIDE)
  await expectNoSidebar(room)
  await expect(composer()).toBeVisible()
  await room.keyboard.press('Escape')
  await expect(room.getByTestId('room-shell')).not.toHaveClass(/sidebar-open/)
  await screenshot(room, 'overlay-esc-wide.png')
  await room.setViewportSize(NARROW)
  await expectNoSidebar(room)
  await expect(composer()).toBeVisible()
})

test('Chat on the profile of a bot that has its own window goes to that one window, closes the sheet and the room composer takes typing', async () => {
  await expect(room.locator('.mission-tile')).toHaveCount(0)
  await row().click({ button: 'right' })
  await page.getByTestId('profile-chat').click()
  await expect(sheet()).toHaveCount(0)
  expect(app.windows().filter(win => win.url().endsWith(`#room/${encodeURIComponent(botId)}`))).toHaveLength(1)
  await expect(row()).not.toHaveAttribute('aria-current', 'true')
  await composer().click()
  await typesInto(composer(), 'single')
  await room.keyboard.press('Escape')
  await expect(composer()).toBeFocused()
  await screenshot(room, 'overlay-esc-single.png')
})

test('no Development composer or Developers mode is reachable from the list or the room', async () => {
  for (const shown of [page, room]) {
    await expect(shown.getByRole('button', { name: 'Developers mode', exact: true })).toHaveCount(0)
    await expect(shown.getByRole('button', { name: 'Enable Developers', exact: true })).toHaveCount(0)
    await expect(shown.getByRole('textbox', { name: 'Development message' })).toHaveCount(0)
  }
  await screenshot(page, 'overlay-esc-developers.png')
})
