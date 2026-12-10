import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { openSettings, windowPng } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'
import { initVault } from 'core'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { DesktopControlStatusDto } from '../src/shared/desktop.js'

interface DesktopMock { available: boolean; control: DesktopControlStatusDto; stops: number; resumes: number }
type MockGlobal = typeof globalThis & { desktopMock: DesktopMock }
const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
let app: ElectronApplication
let page: Page
let chat: Page

test.beforeAll(async () => {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'e2e-computer-vault-'))
  await initVault(vault, { git: false })
  const userData = await mkdtemp(join(TMP, 'e2e-computer-userdata-'))
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'en' }))
  app = await electron.launch({
    args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
    env: {
      ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: userData,
      ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1',
    },
  })
  page = await listWindow(app)
  await expect(page.getByTestId('list-window')).toBeVisible()
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    const state: DesktopMock = { available: true, control: { state: 'idle' }, stops: 0, resumes: 0 }
    ipcMain.removeHandler('engines:list')
    ipcMain.handle('engines:list', () => [{ id: 'claude', installed: true, loggedIn: true, desktopToolIsolation: true }])
    ;(globalThis as MockGlobal).desktopMock = state
    const tell = () => { for (const window of BrowserWindow.getAllWindows()) window.webContents.send('engram:event', { type: 'desktop:control', control: state.control }) }
    const install = (name: string, handler: (...args: unknown[]) => unknown) => {
      ipcMain.removeHandler(`desktop:${name}`)
      ipcMain.handle(`desktop:${name}`, (_event, ...args: unknown[]) => handler(...args))
    }
    install('available', () => state.available)
    install('visible', () => false)
    install('windows', () => [])
    install('bindings', () => [])
    install('controlStatus', () => state.control)
    install('overlayStatus', () => state.control)
    install('controlStop', () => {
      state.stops++
      state.control = state.control.state === 'paused' ? { state: 'idle' } : { ...state.control, state: 'paused', resumable: false }
      tell()
    })
    install('controlResume', () => { state.resumes++ })
    install('prepare', () => { throw new Error('Native capture is disabled in this fixture.') })
    install('cancelCapture', () => true)
    tell()
  })
  await expect.poll(() => page.evaluate(() => window.engram.botsList().then(() => true).catch(() => false))).toBe(true)
  const ids = await page.evaluate(async () => {
    const ids: string[] = []
    for (const name of ['Computer review', 'Planning review']) ids.push((await window.engram.botCreate({ name, purpose: 'Review the spreadsheet' })).id)
    return ids
  })
  expect(ids).toHaveLength(2)
  await page.reload()
  await expect(page.getByTestId('list-window')).toBeVisible()
  await page.setViewportSize({ width: 1440, height: 900 })
})

test.afterAll(async () => { await app?.close() })

test('the overlay pill renders and its resume and stop buttons reach the host', async () => {
  await control({ state: 'paused', lane: 'bot-one', engine: 'claude', engineLabel: 'Claude', resumable: true })
  const url = page.url().split('#')[0]! + '#overlay-pill'
  const nextWindow = app.waitForEvent('window')
  await app.evaluate(async ({ BrowserWindow }, { target, preload }) => {
    const overlay = new BrowserWindow({ show: false, frame: false, autoHideMenuBar: true, width: 480, height: 80, webPreferences: {
      preload, contextIsolation: true, nodeIntegration: false, sandbox: false,
    } })
    await overlay.loadURL(target)
  }, { target: url, preload: fileURLToPath(new URL('../out/preload/index.mjs', import.meta.url)) })
  const overlay = await nextWindow
  try {
    await expect(overlay.getByTestId('control-pill')).toContainText('You took over')
    await overlay.getByTestId('overlay-resume').click()
    await expect.poll(() => app.evaluate(() => (globalThis as MockGlobal).desktopMock.resumes)).toBe(1)
    await control({ state: 'running', lane: 'bot-one', engine: 'claude', engineLabel: 'Claude' })
    await expect(overlay.getByTestId('control-pill')).toContainText('Bots using your computer')
    await control({ state: 'running', lane: 'bot-one', engine: 'claude', engineLabel: 'Claude', inputActive: false })
    await expect(overlay.getByTestId('control-pill')).toContainText('Planning the next move')
    await control({ state: 'running', lane: 'bot-one', inputActive: false, application: { name: 'PowerPoint', bounds: { x: 100, y: 100, width: 800, height: 600 }, visible: true } })
    await expect(overlay.getByTestId('control-pill')).toContainText('Bots at work · PowerPoint')
    await expect(overlay.getByTestId('control-pill')).toContainText('Your mouse stays yours')
    await windowPng(app, overlay, join(TMP, 'bots-control-pill.png'))
    await expect(overlay.getByTestId('control-pill')).not.toContainText('controlling your computer')
    await control({ state: 'running', lane: 'bot-one', engine: 'claude', engineLabel: 'Claude' })
    await expect(overlay.getByTestId('control-pill')).toContainText('Bots using your computer')
    await overlay.getByTestId('overlay-stop').click()
    await expect.poll(() => app.evaluate(() => (globalThis as MockGlobal).desktopMock.stops)).toBe(1)
    await expect(overlay.locator('.control-pill-stage')).toHaveCSS('opacity', '0')
    await expect(overlay.getByTestId('overlay-stop')).toBeDisabled()
  } finally { await overlay.close() }
})
test.beforeEach(async () => {
  await app.evaluate(() => {
    const mock = (globalThis as MockGlobal).desktopMock
    Object.assign(mock, { available: true, control: { state: 'idle' }, stops: 0, resumes: 0 })
  })
  await page.reload()
  await expect(page.getByTestId('list-window')).toBeVisible()
})

test('application glow follows its window and pointer movement has no ghost copies', async () => {
  const nextWindow = app.waitForEvent('window')
  await app.evaluate(async ({ BrowserWindow }, { target, preload }) => {
    const surface = new BrowserWindow({ show: false, frame: false, width: 1000, height: 750, webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: false } })
    await surface.loadURL(target)
  }, { target: page.url().split('#')[0]! + '#overlay', preload: fileURLToPath(new URL('../out/preload/index.mjs', import.meta.url)) })
  const surface = await nextWindow
  try {
    await control({ state: 'running', application: { name: 'PowerPoint', bounds: { x: 80, y: 90, width: 800, height: 600 }, visible: true } })
    const glow = surface.locator('.control-overlay-glow')
    await expect(glow).toHaveCSS('width', '800px')
    await expect(glow).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 80, 90)')
    await expect(surface.locator('.control-overlay-mark')).toHaveCount(0)
    await control({ state: 'running', engine: 'claude' })
    await app.evaluate(({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send('engram:event', { type: 'desktop:pointer', x: 100, y: 200 })
        win.webContents.send('engram:event', { type: 'desktop:pointer', x: 200, y: 300, press: true })
      }
    })
    await expect(surface.locator('.control-overlay-mark')).toHaveCount(1)
    await expect(surface.locator('.control-overlay-ghost')).toHaveCount(0)
    await expect(surface.locator('.control-overlay-mark')).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 214, 312)')
    await control({ state: 'idle' })
    await expect(surface.locator('.control-overlay-glow')).toHaveCSS('opacity', '0')
  } finally { await surface.close() }
})

async function state() { return app.evaluate(() => (globalThis as MockGlobal).desktopMock) }
async function control(next: DesktopControlStatusDto) {
  await app.evaluate(({ BrowserWindow }, status) => {
    ;(globalThis as MockGlobal).desktopMock.control = status
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send('engram:event', { type: 'desktop:control', control: status })
  }, next)
}
async function openSettingsWithoutComputerControls() {
  await openSettings(app)
  await expect(page.getByTestId('settings-start-fresh')).toBeVisible()
  for (const id of ['computer-settings', 'computer-use-state', 'computer-controls-open', 'computer-dialog', 'computer-control-start']) await expect(page.getByTestId(id)).toHaveCount(0)
}
async function openChat() {
  const bots = await page.evaluate(() => window.engram.botsList())
  chat = await roomWindow(app, bots.find(bot => bot.name === 'Computer review')!.id)
  await chat.reload()
  await chat.setViewportSize({ width: 1440, height: 900 })
  await expect(chat.getByTestId('bots-input')).toBeVisible()
}

test('the chat has no split panes, page dialog or computer picker: its + only offers files and photos', async () => {
  await openChat()
  for (const count of [1, 2, 4]) await expect(chat.getByTestId(`mission-layout-${count}`)).toHaveCount(0)
  await expect(chat.getByTestId('mission-control')).toHaveCount(0)
  await expect(chat.getByTestId('mission-browser-dialog')).toHaveCount(0)
  await expect(chat.getByTestId('orbit-surface')).toHaveCount(0)
  const room = chat.getByTestId('room-view')
  await expect(room.getByRole('button', { name: 'Add to conversation', exact: true })).toHaveCount(1)
  await room.getByTestId('bots-input-add').click()
  await expect(room.getByTestId('composer-menu').getByRole('menuitem')).toHaveText(['Attach files', 'Attach photos'])
  for (const name of ['Show website', 'Computer', 'Choose an app window']) await expect(room.getByRole('button', { name, exact: true }).or(room.getByRole('menuitem', { name, exact: true }))).toHaveCount(0)
  await chat.keyboard.press('Escape')
  await expect(room.getByTestId('composer-menu')).toHaveCount(0)
  await expect(chat.getByTestId('chat-add-menu')).toHaveCount(0)
  await expect(chat.getByTestId('composer-computer')).toHaveCount(0)
  await expect(chat.getByTestId('desktop-chat-pane')).toHaveCount(0)
  await expect(chat.getByTestId('computer-control-status')).toHaveCount(0)
})

test('control stays out of the app even after Esc takes it back', async () => {
  await openChat()
  await control({ state: 'running', lane: 'bot-one', name: 'Excel', engine: 'claude', engineLabel: 'Claude' })
  const banner = chat.getByTestId('computer-control-status')
  await expect(banner).toHaveCount(0)
  await chat.keyboard.press('Escape')
  await expect.poll(async () => (await state()).stops).toBe(1)
  await expect(banner).toHaveCount(0)
  expect((await state()).control).toMatchObject({ state: 'paused', resumable: false })
  await chat.keyboard.press('Escape')
  expect((await state()).stops).toBe(1)
})

test('terminal errors never add an in-app banner or bottom space at any width', async () => {
  await openChat()
  await control({ state: 'paused', lane: 'bot-one', engine: 'claude', engineLabel: 'Claude', resumable: true })
  const banner = chat.getByTestId('computer-control-status')
  await expect(banner).toHaveCount(0)
  await control({ state: 'paused', lane: 'bot-one', name: 'Excel', engine: 'claude', engineLabel: 'Claude', resumable: false, reason: 'The app could not be read.' })
  await mkdir(join(TMP, 'desktop-control-ui'), { recursive: true })
  for (const width of [1440, 760]) {
    await chat.setViewportSize({ width, height: 900 })
    await expect(banner).toHaveCount(0)
    await expect(chat.getByTestId('computer-control-stop')).toHaveCount(0)
    await expect(chat.getByTestId('room-shell')).toHaveCSS('padding-bottom', '0px')
    expect(await chat.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    const png = await windowPng(app, chat)
    expect(png.length).toBeGreaterThan(0)
    await writeFile(join(TMP, 'desktop-control-ui', `electron-orbit-${width}.png`), png)
  }
  await chat.setViewportSize({ width: 1440, height: 900 })
})

test('settings show no computer use state or permission switch and a turned-off computer use stays off', async () => {
  await openChat()
  await control({ state: 'running', lane: 'bot-one', name: 'Excel', engine: 'claude', engineLabel: 'Claude' })
  await openSettingsWithoutComputerControls()
  const settings = page.getByTestId('settings-view')
  await expect(settings).not.toContainText('Apps on this computer')
  await expect(settings).not.toContainText('select a window')
  await expect(page.getByTestId('setting-computer-use')).toHaveCount(0)
  await expect(settings).not.toContainText('Claude is controlling your computer')
  await expect(page.getByTestId('computer-control-status')).toHaveCount(0)
  await expect(chat.getByTestId('computer-control-status')).toHaveCount(0)
  await page.evaluate(() => window.engram.settingsSet({ computerUse: false }))
  await expect.poll(() => page.evaluate(() => window.engram.settingsGet().then((value) => value.computerUse))).toBe(false)
  await page.evaluate(() => window.engram.settingsSet({ computerUse: true }))
  await control({ state: 'idle' })
  await expect(page.getByTestId('computer-use-state')).toHaveCount(0)
})


test('session app previews stay inside the conversation and preserve drafts', async () => {
  await openChat()
  const bots = await page.evaluate(() => window.engram.botsList())
  const one = bots.find(bot => bot.name === 'Computer review')!
  const two = bots.find(bot => bot.name === 'Planning review')!
  const windows = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
  await chat.getByTestId('bots-input').fill('Keep my draft')
  await chat.getByTestId('bots-input').focus()
  const frames = [one, two].map((bot, i) => ({ id: `frame-${i}`, lane: `bot-${bot.id}`, title: `Owned app ${i}`, at: Date.now() }))
  await app.evaluate(({ BrowserWindow }, frames) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', { type: 'desktop:preview', frames })
  }, frames)
  const preview = chat.getByTestId('preview-card')
  await expect(preview).toHaveAttribute('data-lane', `bot-${one.id}`)
  await expect(chat.getByTestId('bots-input')).toBeFocused()
  await expect(chat.getByTestId('preview-card')).toBeVisible()
  await expect(preview).toContainText('Owned app 0')
  await expect(preview).not.toContainText('Owned app 1')
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(windows)
  expect(await preview.evaluate(element => {
    const box = element.getBoundingClientRect(), parent = element.closest('.bots-main')!.getBoundingClientRect()
    return box.left >= parent.left && box.right <= parent.right && box.top >= parent.top && box.bottom <= parent.bottom
  })).toBe(true)
  await chat.setViewportSize({ width: 1000, height: 640 })
  await expect.poll(() => preview.locator('.preview-card-stage').evaluate(element => {
    const box = element.getBoundingClientRect(), parent = element.closest('.preview-card')!.getBoundingClientRect()
    return innerHeight === 640 && box.bottom <= parent.bottom
  })).toBe(true)
  await chat.setViewportSize({ width: 1000, height: 600 })
  await expect(preview).toHaveCount(0)
  await expect(chat.getByTestId('work-chip')).toBeVisible()
  await chat.setViewportSize({ width: 1440, height: 900 })
  await expect(preview).toBeVisible()
  await chat.getByTestId('work-panel-close').click()
  await expect(preview).toHaveCount(0)
  await chat.getByTestId('work-chip').click()
  await expect(preview).toBeVisible()
  await expect(chat.getByTestId('bots-input')).toHaveValue('Keep my draft')
  await expect(chat.getByTestId('bots-input-add')).toHaveAttribute('aria-label', 'Add to conversation')
  await expect(chat.getByTestId('computer-controls-open')).toHaveCount(0)
  await openSettingsWithoutComputerControls()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('settings-view')).toHaveCount(0)
  await openSettingsWithoutComputerControls()
  await page.getByTestId('settings-view').getByRole('button', { name: 'Close settings', exact: true }).click()
  await expect(page.getByTestId('settings-view')).toHaveCount(0)
  await expect(chat.getByTestId('bots-input')).toHaveValue('Keep my draft')
})

test('foreground access requires the explicit session control button', async () => {
  const bot = await page.evaluate(async () => (await window.engram.botsList()).find(bot => bot.name === 'Computer review')!)
  await app.evaluate(({ ipcMain, BrowserWindow }, lane) => {
    ipcMain.removeHandler('desktop:bindings')
    ipcMain.handle('desktop:bindings', () => [{ lane, source: 'window:fixture:0', name: 'Draft fixture', readable: true }])
    const asks: unknown[] = []
    ;(globalThis as unknown as { permissionAsks: unknown[] }).permissionAsks = asks
    ipcMain.removeHandler('desktop:permissionCard')
    ipcMain.handle('desktop:permissionCard', (_event, requested) => requested === lane ? { permission: 'accessibility', lang: 'en', label: 'Permission needed', title: 'Allow Openus to use this app', why: 'Needed to work in Draft fixture.', button: 'Open System Settings' } : null)
    ipcMain.removeHandler('desktop:permissionPane')
    ipcMain.handle('desktop:permissionPane', (_event, permission) => { asks.push(permission) })
    ipcMain.removeHandler('desktop:controlStart')
    ipcMain.handle('desktop:controlStart', (_event, requested) => {
      if (requested !== lane) throw new Error('Wrong conversation')
      const state = (globalThis as MockGlobal).desktopMock
      state.resumes++
      state.control = { state: 'ready', lane }
      for (const window of BrowserWindow.getAllWindows()) window.webContents.send('engram:event', { type: 'desktop:control', control: state.control })
      return state.control
    })
  }, `bot-${bot.id}`)
  chat = await roomWindow(app, bot.id)
  await chat.reload()
  expect((await state()).resumes).toBe(0)
  await expect(chat.getByTestId('bots-input')).toBeVisible()
  await expect(chat.getByTestId('computer-controls-open')).toHaveCount(0)
  const card = chat.getByTestId('bots-thread').getByTestId('permission-card')
  await expect(card).toContainText('Allow Openus to use this app')
  expect((await state()).resumes).toBe(0)
  await card.getByTestId('permission-card-open').click()
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { permissionAsks: unknown[] }).permissionAsks)).toEqual(['accessibility'])
  await openSettingsWithoutComputerControls()
  await page.getByTestId('settings-view').getByRole('button', { name: 'Close settings', exact: true }).click()
  expect(await state()).toMatchObject({ resumes: 0, control: { state: 'idle' } })
})

test('a delayed first-run tour does not cover a conversation already in use', async () => {
  await page.evaluate(() => localStorage.removeItem('engram.tour.done'))
  await page.reload()
  await expect(page.getByTestId('list-window')).toBeVisible()
  await expect(page.getByTestId('tour-overlay')).toHaveCount(0)
  expect(await page.evaluate(() => 'tourEligible' in window.engram)).toBe(false)
  await openChat()
  await chat.getByTestId('bots-input').fill('Keep typing without an introductory overlay')
  await chat.getByTestId('bots-input').press('End')
  await chat.waitForTimeout(1100)
  await expect(chat.getByTestId('tour-overlay')).toHaveCount(0)
  await expect(page.getByTestId('tour-overlay')).toHaveCount(0)
  await expect(chat.getByTestId('bots-input')).toHaveValue('Keep typing without an introductory overlay')
})
