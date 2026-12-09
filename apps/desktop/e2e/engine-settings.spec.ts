import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { createBotFromPlus, openSettings, sendEngramEvent, windowPng } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'
import { initVault } from 'core'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { EngineLoginDto } from '../src/shared/types.js'
test.describe.configure({ mode: 'serial' })

const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
let app: ElectronApplication
let page: Page
type Fixture = { delayed: boolean; signed: Record<string, boolean>; login: EngineLoginDto[]; opened: number; finish?: () => void; modelReplies?: Array<() => void> }
type Global = typeof globalThis & { engineFixture: Fixture }
test.beforeAll(async () => {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'e2e-engines-vault-'))
  await initVault(vault, { git: false })
  const userData = await mkdtemp(join(TMP, 'e2e-engines-userdata-'))
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'en' }))
  app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: userData,
    ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1',
  } })
  page = await listWindow(app)
  await expect(page.getByTestId('list-window')).toBeVisible()
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    const state: Fixture = { delayed: true, signed: { claude: false, codex: false }, login: [], opened: 0 }
    ;(globalThis as Global).engineFixture = state
    const tell = (login: EngineLoginDto) => { state.login = [login]; for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', { type: 'engines:login', login }) }
    const handle = (name: string, fn: (...args: unknown[]) => unknown) => { ipcMain.removeHandler(name); ipcMain.handle(name, (_event, ...args) => fn(...args)) }
    handle('engines:states', () => state.delayed ? new Promise(() => undefined) : ['claude', 'codex'].map((id) => ({ id, installed: true, loggedIn: state.signed[id] })))
    handle('engines:logins', () => state.login)
    handle('models:list', (id) => [{ value: `${id}-fast`, label: 'Quick', detail: 'For everyday work', efforts: ['low', 'medium', 'high'] }, { value: `${id}-deep`, label: 'Thorough', detail: 'For harder tasks', efforts: ['low', 'medium', 'high', 'xhigh'] }])
    handle('engines:connect', (value) => {
      const id = value as 'claude' | 'codex'
      tell({ id, phase: 'browser', canOpen: true })
      return new Promise((resolve) => { state.finish = () => { state.signed[id] = true; tell({ id, phase: 'connected', canOpen: false }); resolve({ ok: true }) } })
    })
    handle('engines:openLogin', () => { state.opened++ })
    handle('engines:cancelLogin', (id) => { tell({ id: id as 'claude' | 'codex', phase: 'idle', canOpen: false }); state.finish = undefined })
  })
  await page.setViewportSize({ width: 1280, height: 880 })
})
test.afterAll(async () => { await app?.close() })

test('settings stays usable while a runtime probe never answers', async () => {
  await openSettings(app)
  await expect(page.getByTestId('settings-view')).toBeVisible({ timeout: 2000 })
  await expect(page.getByTestId('brain-claude-status')).toContainText('Checking connection')
  await expect(page.getByTestId('settings-theme').getByRole('radio')).toHaveCount(3)
  await expect(page.getByTestId('settings-reset')).toBeEnabled()
  await page.keyboard.press('Escape')
})

test('memory settings and the app expose no browser video recording controls', async () => {
  for (let visit = 0; visit < 2; visit++) {
    await openSettings(app)
    await expect(page.getByTestId('settings-about')).toBeVisible()
    await expect(page.getByTestId('setting-work-map')).toHaveCount(0)
    await expect(page.getByTestId('task-recording-settings')).toHaveCount(0)
    await expect(page.getByTestId('setting-record-tasks')).toHaveCount(0)
    await expect(page.getByRole('complementary', { name: 'Browser recording' })).toHaveCount(0)
    expect(await page.evaluate(() => ['evidenceStatus' in window.engram, 'evidenceStop' in window.engram])).toEqual([false, false])
    expect(await page.evaluate(async () => 'recordTasks' in await window.engram.settingsGet())).toBe(false)
    await page.getByTestId('settings-view').getByRole('button', { name: 'Close settings', exact: true }).click()
    await expect(page.getByTestId('settings-view')).toHaveCount(0)
  }
})

test('both sign-in cards survive reopening settings and offer cancel and browser recovery', async () => {
  await app.evaluate(() => { (globalThis as Global).engineFixture.delayed = false })
  for (const id of ['claude', 'codex']) {
    await openSettings(app)
    await page.getByTestId(`brain-${id}-connect`).click()
    await expect(page.getByTestId(`brain-${id}-status`)).toContainText('Finish signing in')
    await page.keyboard.press('Escape')
    await openSettings(app)
    await expect(page.getByTestId(`brain-${id}-status`)).toContainText('Finish signing in')
    await page.getByRole('button', { name: 'Open browser' }).click()
    await page.getByTestId(`brain-${id}-cancel`).click()
    await expect(page.getByTestId(`brain-${id}-connect`)).toBeEnabled()
    await page.getByTestId(`brain-${id}-connect`).click()
    await app.evaluate(() => (globalThis as Global).engineFixture.finish?.())
    await expect(page.getByTestId(`brain-${id}-status`)).toContainText('Connected')
    await expect(page.getByTestId('model-picker')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('settings-view')).toHaveCount(0)
  }
  expect(await app.evaluate(() => (globalThis as Global).engineFixture.opened)).toBe(2)
})

test('the composer offers no model picker and new conversations stay on Claude', async () => {
  const room = await roomWindow(app)
  await expect(room.getByTestId('bots-input')).toBeVisible()
  await expect(room.getByTestId('model-picker')).toHaveCount(0)
  await expect(page.getByTestId('model-picker')).toHaveCount(0)
  expect(await page.evaluate(async () => (await window.engram.settingsGet()).defaultEngine)).toBe('claude')
  await openSettings(app)
  await windowPng(app, page)
  await page.waitForTimeout(400)
  await writeFile(join(TMP, 'engine-settings-light.png'), await windowPng(app, page))
  await page.keyboard.press('Escape')
})

test('the list shows no filing status and its health banner recovers alongside the connected settings card', async () => {
  await sendEngramEvent(app, { type: 'engines:detected' })
  await sendEngramEvent(app, { type: 'engines:changed', engines: [] })
  await expect(page.getByTestId('sweep-status')).toHaveCount(0)
  await expect(page.getByTestId('filing-retry')).toHaveCount(0)
  await app.evaluate(() => {
    const fixture = (globalThis as Global).engineFixture
    fixture.delayed = false; fixture.signed['codex'] = true
  })
  await sendEngramEvent(app, { type: 'engines:detected' })
  await sendEngramEvent(app, { type: 'engines:changed', engines: [] })
  await sendEngramEvent(app, { type: 'sweep:error', message: 'No engine available — connect an AI to start auto-organizing.' })
  await expect(page.getByTestId('list-window')).toBeVisible()
  await expect(page.getByTestId('sweep-status')).toHaveCount(0)
  await expect(page.getByTestId('filing-retry')).toHaveCount(0)
  await app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send('engram:event', { type: 'engines:changed', engines: [{ id: 'codex', installed: true, loggedIn: true, healthy: true }] })
  })
  await expect(page.getByTestId('connect-banner')).toHaveCount(0)
  await expect(page.getByTestId('sweep-status')).toHaveCount(0)
  await expect(page.getByTestId('engine-status')).toHaveCount(0)
  await openSettings(app)
  await expect(page.getByTestId('brain-codex-status')).toHaveText('Connected')
  await page.keyboard.press('Escape')
  await app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send('engram:event', { type: 'engine:health', id: 'codex', healthy: false, reason: 'auth' })
  })
  await expect(page.getByTestId('sweep-status')).toHaveCount(0)
  await page.getByTestId('unhealthy-banner').getByRole('button', { name: 'Log in', exact: true }).click()
  await expect(page.getByTestId('settings-view').getByTestId('brain-codex-status')).toBeVisible()
  await expect(page.getByTestId('diagnostics-view')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send('engram:event', { type: 'engine:health', id: 'codex', healthy: true })
  })
  await expect(page.getByTestId('unhealthy-banner')).toHaveCount(0)
})

test('composer and AI defaults show no provider picker while the filing test stays available', async () => {
  await expect((await roomWindow(app)).getByTestId('model-picker')).toHaveCount(0)
  await expect(page.getByTestId('model-picker')).toHaveCount(0)
  await expect(page.getByTestId('engine-status')).toHaveCount(0)
  await openSettings(app)
  await expect(page.getByRole('region', { name: 'New conversation model', exact: true })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Filing model', exact: true })).toHaveCount(0)
  await expect(page.getByTestId('settings-view').getByTestId('model-picker')).toHaveCount(0)
  await expect(page.getByTestId('ai-check-filing')).toBeEnabled()
  await page.keyboard.press('Escape')
  expect(await page.evaluate(async () => (await window.engram.settingsGet()).defaultEngine)).toBe('claude')
})

test('no provider menu appears in wide or compact windows', async () => {
  const room = await roomWindow(app)
  for (const size of [{ width: 1280, height: 880 }, { width: 620, height: 480 }]) {
    await room.setViewportSize(size)
    await expect(room.getByTestId('bots-input')).toBeVisible()
    await expect(room.getByTestId('model-picker')).toHaveCount(0)
    await expect(room.getByTestId('model-picker-menu')).toHaveCount(0)
    await expect(room.getByTestId('engine-status')).toHaveCount(0)
    await expect(page.getByTestId('engine-status')).toHaveCount(0)
  }
  await room.setViewportSize({ width: 1280, height: 880 })
})

test('a disconnected Claude account shows in AI settings without changing accounts or engine', async () => {
  await app.evaluate(() => { (globalThis as Global).engineFixture.signed.claude = false })
  await openSettings(app)
  await expect(page.getByTestId('brain-claude-connect')).toBeEnabled()
  expect(await page.evaluate(async () => (await window.engram.settingsGet()).defaultEngine)).toBe('claude')
  expect(await app.evaluate(() => { const state = (globalThis as Global).engineFixture; return { signed: state.signed, login: state.login } })).toEqual({ signed: { claude: false, codex: true }, login: [{ id: 'codex', phase: 'connected', canOpen: false }] })
  await page.keyboard.press('Escape')
})

test('conversation footer controls align inside narrow composers without a model picker', async () => {
  const room = await createBotFromPlus(app, 'Composer alignment')
  await room.emulateMedia({ reducedMotion: 'reduce' })
  const input = room.getByTestId('bots-input')
  for (const width of [1280, 620, 380]) {
    await room.setViewportSize({ width, height: 880 })
    await expect(input).toBeVisible()
    const composer = room.locator('.chat-write').filter({ has: input })
    await expect(composer.getByTestId('model-picker')).toHaveCount(0)
    await expect(composer.getByTestId('bots-memory-toggle')).toHaveCount(0)
    const add = composer.getByRole('button', { name: 'Add to conversation', exact: true })
    await expect(add).toHaveAttribute('title', /\S/)
    await expect(add).not.toHaveAttribute('popovertarget')
    if (width === 1280) {
      for (const id of ['bots-title-pill', 'bot-info-pane', 'bots-memory']) await expect(room.getByTestId(id)).toHaveCount(0)
    }
    const geometry = await composer.evaluate(node => {
      const footer = node.querySelector('.chat-write-footer')!.getBoundingClientRect()
      const tools = node.querySelector('.chat-write-tools')!
      const buttons = [...node.querySelectorAll('.chat-write-footer button')].map(button => button.getBoundingClientRect())
      const icons = [...node.querySelectorAll('.chat-write-footer button > svg')].map(icon => icon.getBoundingClientRect())
      const children = [...tools.children].filter(child => child.tagName !== 'INPUT').map(child => child.getBoundingClientRect())
      const centers = icons.map(box => box.top + box.height / 2)
      return {
        height: node.getBoundingClientRect().height,
        inputBottom: node.querySelector('textarea')!.getBoundingClientRect().bottom,
        footerTop: footer.top,
        buttons: buttons.map(box => box.height), icons: icons.map(box => [box.width, box.height]),
        iconButtons: [...tools.querySelectorAll(':scope > button')].map(button => button.getBoundingClientRect().width),
        centerSpread: Math.max(...centers) - Math.min(...centers),
        gaps: children.slice(1).map((box, index) => box.left - children[index]!.right),
        contained: footer.left >= 0 && footer.right <= innerWidth && buttons.every(box => box.left >= footer.left && box.right <= footer.right),
        toolsOverflow: tools.scrollWidth - tools.clientWidth,
      }
    })
    const diagnostic = JSON.stringify({ width, ...geometry })
    expect(geometry.height, diagnostic).toBeLessThanOrEqual(88)
    expect(geometry.footerTop, diagnostic).toBeGreaterThanOrEqual(geometry.inputBottom - 1)
    expect(geometry.buttons, diagnostic).toEqual(geometry.buttons.map(() => 32))
    expect(geometry.iconButtons, diagnostic).toEqual(geometry.iconButtons.map(() => 32))
    expect(geometry.icons.every(([w, h]) => w === h && w! >= 16 && w! <= 20), diagnostic).toBe(true)
    expect(geometry.centerSpread, diagnostic).toBeLessThanOrEqual(0.5)
    expect(geometry.gaps.slice(0, -1), diagnostic).toEqual(geometry.gaps.slice(0, -1).map(() => 4))
    if (geometry.gaps.length) expect(geometry.gaps.at(-1), diagnostic).toBeGreaterThanOrEqual(4)
    expect(geometry.contained, diagnostic).toBe(true)
    expect(geometry.toolsOverflow, diagnostic).toBeLessThanOrEqual(1)
    if (width === 620) {
      await windowPng(app, room)
      await room.waitForTimeout(400)
      await writeFile(join(TMP, 'composer-controls-620.png'), await windowPng(app, room))
    }
  }
  await room.setViewportSize({ width: 1280, height: 880 })
  await room.emulateMedia({ reducedMotion: 'no-preference' })
})

test('stored conversation and filing selections read back on Claude without effort and the bot composer has no picker', async () => {
  await app.evaluate(() => { (globalThis as Global).engineFixture.signed = { claude: true, codex: true } })
  const ids = await page.evaluate(async () => {
    const a = await window.engram.botCreate({ name: 'Independent A' })
    const b = await window.engram.botCreate({ name: 'Independent B' })
    await Promise.all([
      window.engram.aiSelectionSet('bot-' + a.id, { engine: 'claude', model: 'claude-fast' }),
      window.engram.aiSelectionSet('bot-' + b.id, { engine: 'codex', model: 'codex-deep' }),
      window.engram.aiSelectionSet('filing', { engine: 'codex', model: 'codex-fast', effort: 'low' }),
    ])
    return [a.id, b.id]
  })
  const room = await roomWindow(app, ids[0])
  await expect(room.getByTestId('bots-input')).toBeVisible()
  await expect(room.locator('.bots-write').getByTestId('model-picker')).toHaveCount(0)
  await expect(room.getByTestId('effort-picker')).toHaveCount(0)
  await room.reload()
  await expect(room.getByTestId('bots-input')).toBeVisible()
  const choices = await page.evaluate(() => window.engram.settingsGet().then(settings => settings.aiSelections))
  expect(choices?.['bot-' + ids[0]]).toEqual({ engine: 'claude', model: 'claude-fast' })
  expect(choices?.['bot-' + ids[1]]).toEqual({ engine: 'claude', model: 'codex-deep' })
  expect(choices?.filing).toEqual({ engine: 'claude', model: 'codex-fast' })
  await page.evaluate(async () => {
    const settings = await window.engram.settingsGet()
    await window.engram.settingsSet({ ...settings, defaultEngine: 'claude', claudeModel: 'claude-fast' })
  })
  expect(await page.evaluate(() => window.engram.settingsGet().then(settings => settings.aiSelections))).toEqual(choices)
})

test('the composer shows no model menu after reload while the catalog request is stalled', async () => {
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('models:list')
    const replies = (globalThis as Global).engineFixture.modelReplies = [] as Array<() => void>
    ipcMain.handle('models:list', () => new Promise<void>(resolve => { replies.push(resolve) }))
  })
  const room = await roomWindow(app)
  await room.reload()
  await expect(room.getByTestId('bots-input')).toBeEditable()
  await expect(room.getByTestId('model-picker')).toHaveCount(0)
  await expect(room.getByTestId('model-picker-menu')).toHaveCount(0)
})

test('Claude keeps its brand color on the sign-in card in both themes', async () => {
  await openSettings(app)
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme }, theme)
    const icon = page.locator('.engine-identity > .provider-icon[data-provider="claude"]')
    await expect(icon).toBeVisible()
    await expect(icon).toHaveCSS('color', await page.evaluate(() => {
      const probe = document.createElement('i')
      probe.style.color = 'var(--vendor-warm)'
      document.body.append(probe)
      const color = getComputedStyle(probe).color
      probe.remove()
      return color
    }))
    await page.screenshot({ path: join(TMP, `claude-sign-in-${theme}.png`) })
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light' })
  await page.keyboard.press('Escape')
})

test('a newer update replaces stale restart actions in the banner and settings', async () => {
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    let state = { state: 'ready', version: '9.0.1', selfInstalls: true, percent: 100 }
    for (const name of ['update:check', 'update:state', 'update:install']) ipcMain.removeHandler(name)
    ipcMain.handle('update:check', () => state)
    ipcMain.handle('update:state', () => state)
    ipcMain.handle('update:install', () => {
      state = { state: 'downloading', version: '9.0.2', selfInstalls: true, percent: 12 }
      for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', { type: 'update:changed', update: state })
      return { started: false, reason: 'downloading' }
    })
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', { type: 'update:changed', update: state })
  })
  const banner = page.getByTestId('update-banner')
  await expect(banner).toContainText('9.0.1')
  await banner.getByRole('button', { name: 'Restart now' }).click()
  await expect(banner).toContainText('9.0.2')
  await expect(banner.getByRole('button')).toBeDisabled()
  await expect(banner.getByText('Restart now')).toHaveCount(0)
  await openSettings(app)
  await expect(page.getByTestId('settings-update')).toContainText('9.0.2')
  await expect(page.getByTestId('settings-update').getByRole('progressbar')).toHaveAttribute('value', '12')
  await app.evaluate(({ BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', { type: 'update:changed', update: { state: 'ready', version: '9.0.2', selfInstalls: true } })
  })
  await expect(page.getByTestId('settings-update').getByRole('button', { name: 'Restart now' })).toBeEnabled()
  await page.keyboard.press('Escape')
  await expect(banner.getByRole('button', { name: 'Restart now' })).toBeEnabled()
})
