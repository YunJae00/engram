import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { createBot, loadBots, readBotTranscript, vaultPaths } from 'core'
import { closeTestApp, openSettings, windowPng, windowSize } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'
import { visibleRows } from './peer-world.js'
import { access, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
const REPO_TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const MAIN_ENTRY = fileURLToPath(new URL('../out/main/index.js', import.meta.url))
const PREVIEW = join(REPO_TMP, 'onboarding-preview')
const SHOTS = join(REPO_TMP, 'factory/sessions/parity/shots/impl')
const HELLO = 'Hi Yunjae, I am Openus. I can look things up, sort your files and make documents for you.'
let app: ElectronApplication
let page: Page
let vaultRoot: string
let mockDir: string
async function screenshot(name: string) {
  for (const wait of [400, 450]) { await windowPng(app, page); await page.waitForTimeout(wait) }
  await writeFile(join(PREVIEW, name), await windowPng(app, page))
}
test.beforeEach(async () => {
  await mkdir(REPO_TMP, { recursive: true })
  await mkdir(PREVIEW, { recursive: true })
  const userData = await mkdtemp(join(REPO_TMP, 'e2e-home-'))
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'en' }))
  mockDir = join(userData, 'mock')
  await mkdir(mockDir); await writeFile(join(mockDir, 'default.txt'), HELLO)
  vaultRoot = join(await mkdtemp(join(REPO_TMP, 'e2e-onboard-')), 'Openus')
  const env = { ...process.env, ENGRAM_VAULT: '', ENGRAM_USERDATA: userData, ENGRAM_ONBOARD_ROOT: vaultRoot, ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_BROWSER_EXTERNAL: '0' }
  app = await electron.launch({ timeout: 90000, args: [MAIN_ENTRY, '--no-sandbox'], env })
  page = await listWindow(app, 90000)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  page.on('pageerror', (err) => console.error('[renderer pageerror]', err))
})

test.afterEach(async () => { await closeTestApp(app) })

test('a fresh start asks for verified AI, then a name, and lands on the list', async () => {
  await expect(page.getByTestId('onboarding')).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await expect(page.getByTestId('onboard-step-1')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Connect your AI', exact: true })).toBeVisible()
  for (const id of ['vault-root-input', 'onboard-next', 'onboard-skip-ai', 'onboard-sources', 'onboard-prefs-next', 'onboard-bot-name']) await expect(page.getByTestId(id)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Browse for workspace folder', exact: true })).toHaveCount(0)
  await expect(page.getByTestId('onboard-ai-next')).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Install Claude runtime' })).toBeVisible()
  await expect(page.getByText('Official runtime download. Anthropic’s terms apply.')).toBeVisible()
  await app.evaluate(({ ipcMain, BrowserWindow }, dir) => {
    process.env['ENGRAM_ENGINE'] = 'mock'; process.env['ENGRAM_MOCK_DIR'] = dir
    ipcMain.removeHandler('engines:states'); ipcMain.handle('engines:states', () => [{ id: 'claude', installed: true, loggedIn: true }])
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', { type: 'engines:detected' })
  }, mockDir)
  await expect(page.getByTestId('onboard-brain-claude')).toHaveText('Signed in')
  await expect(page.getByTestId('onboard-choice')).toHaveCount(0)
  await expect(page.getByTestId('onboard-ai-next')).toBeEnabled()
  await page.getByTestId('onboard-ai-next').click()
  await expect(page.getByTestId('onboard-step-2')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'What should we call you?', exact: true })).toBeVisible()
  await expect(page.getByTestId('onboard-name')).toBeFocused()
  await expect(page.getByTestId('onboard-finish')).toBeDisabled()
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(page.getByTestId('onboard-step-1')).toBeVisible()
  await page.getByTestId('onboard-ai-next').click()
  await page.getByTestId('onboard-name').fill('  Yunjae  ')
  await page.getByTestId('onboard-finish').click()
  await expect(page.getByTestId('list-window')).toBeVisible({ timeout: 60000 })
  await expect(page.getByTestId('list-me')).toHaveAttribute('title', 'Yunjae')
  expect(await page.evaluate(() => window.engram.settingsGet().then(settings => settings.personName))).toBe('Yunjae')
  expect(await page.evaluate(() => window.engram.settingsGet().then(settings => [settings.workMap, settings.workFiles, settings.workApps]))).toEqual([false, false, false])
  expect(await page.evaluate(() => window.engram.settingsGet().then(settings => [settings.defaultEngine, settings.aiSelections?.filing]))).toMatchObject(['claude', { engine: 'claude', model: '' }])
  await access(join(vaultRoot, 'workspace', 'AGENTS.md'))
  const [first] = await loadBots(vaultPaths(vaultRoot))
  expect(first).toMatchObject({ primary: true })
  await expect.poll(async () => (await readBotTranscript(vaultPaths(vaultRoot), first!.id, 10)).map(row => [row.role, row.text]), { timeout: 30000 }).toEqual([['assistant', HELLO]])
  await expect(page.getByTestId(`list-row-${first!.id}`).locator('.list-row-main')).toHaveAttribute('aria-current', 'true')
  await expect.poll(() => visibleRows(page.getByTestId('bots-thread'))).toEqual([`봇:${HELLO}`])
  await mkdir(SHOTS, { recursive: true })
  await writeFile(join(SHOTS, 'B7-1-first-screen.png'), await windowPng(app, page))
  const lead = await roomWindow(app)
  await expect.poll(() => visibleRows(lead.getByTestId('bots-thread'))).toEqual([`봇:${HELLO}`])
  await expect(lead.locator('[data-testid="bots-thread"] [data-testid="bot-empty"]')).toHaveCount(0)
  await app.evaluate(() => { process.env['ENGRAM_ENGINE'] = 'none' })
  const fresh = await createBot(vaultPaths(vaultRoot), { name: 'New bot' })
  const titled = await page.evaluate(async id => {
    await window.engram.chatSend({ message: 'Review the project plan', history: [], engineId: 'claude', botId: id, channel: `bot-${id}` })
    return (await window.engram.botsList()).find(row => row.id === id)?.name
  }, fresh.id)
  expect(titled).toBe('Review the project plan')
})

test('compact setup keeps both steps readable in narrow light and dark windows', async () => {
  test.setTimeout(120000)
  await expect(page.getByTestId('onboarding')).toBeVisible()
  await windowSize(app, page, 600, 800)
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    ipcMain.removeHandler('engines:states'); ipcMain.handle('engines:states', () => [
      { id: 'claude', installed: true, loggedIn: true },
    ])
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', { type: 'engines:detected' })
  })
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => { document.documentElement.dataset.theme = value }, theme)
    await expect(page.getByRole('heading', { name: 'Connect your AI', exact: true })).toBeVisible()
    await expect(page.locator('.onboard-sub')).toHaveCount(0)
    await expect(page.getByTestId('onboard-brain-claude')).toHaveText('Signed in')
    await expect(page.getByText('Signed in', { exact: true })).toHaveCount(1)
    await expect(page.getByTestId('onboard-choice')).toHaveCount(0)
    await expect(page.getByTestId('onboard-ai-next')).toBeInViewport()
    await screenshot(`compact-connect-${theme}.png`)
    await page.getByTestId('onboard-ai-next').click()
    await expect(page.getByRole('heading', { name: 'What should we call you?', exact: true })).toBeVisible()
    expect((await page.getByTestId('onboard-name').boundingBox())!.width).toBeGreaterThan(200)
    await expect(page.getByTestId('onboard-finish')).toBeInViewport()
    expect(await page.locator('.onboard-card').evaluate(card => ({ overflowX: card.scrollWidth > card.clientWidth, overflowY: card.scrollHeight > card.clientHeight }))).toEqual({ overflowX: false, overflowY: false })
    await screenshot(`compact-name-${theme}.png`)
    await windowSize(app, page, 600, 600)
    await expect(page.getByTestId('onboard-finish')).toBeInViewport()
    await expect(page.getByRole('heading', { name: 'What should we call you?', exact: true })).toBeInViewport()
    expect(await page.locator('.onboard-card').evaluate(card => card.scrollWidth <= card.clientWidth && card.scrollHeight <= card.clientHeight)).toBe(true)
    expect(await page.getByTestId('onboard-step-2').evaluate(content => {
      const body = content.getBoundingClientRect(), card = content.closest('.onboard-card')!.getBoundingClientRect()
      return body.right < card.right - 20 && body.left > card.left + 20
    })).toBe(true)
    await screenshot(`compact-scroll-${theme}.png`)
    await windowSize(app, page, 600, 800)
    await page.getByRole('button', { name: 'Back', exact: true }).click()
  }
})

test('signed-in metadata cannot finish setup when the AI request fails', async () => {
  await expect(page.getByTestId('onboarding')).toBeVisible()
  await writeFile(join(mockDir, 'default.txt'), '')
  await app.evaluate(({ ipcMain, BrowserWindow }, dir) => {
    process.env['ENGRAM_ENGINE'] = 'mock'; process.env['ENGRAM_MOCK_DIR'] = dir
    ipcMain.removeHandler('engines:states'); ipcMain.handle('engines:states', () => [{ id: 'claude', installed: true, loggedIn: true }])
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', { type: 'engines:detected' })
  }, mockDir)
  await expect(page.getByTestId('onboard-brain-claude')).toHaveText('Signed in')
  await page.getByTestId('onboard-ai-next').click()
  await page.getByTestId('onboard-name').fill('Yunjae')
  await page.getByTestId('onboard-finish').click()
  await expect(page.getByRole('alert')).toContainText('did not answer the connection check')
  await expect(page.getByTestId('onboard-brain-claude')).toHaveText('Check failed')
  await expect(page.getByTestId('onboard-step-1')).toBeVisible()
  await expect(access(vaultRoot)).rejects.toThrow()
  expect(await page.evaluate(() => window.engram.settingsGet().then(settings => settings.personName ?? ''))).toBe('')
  await writeFile(join(mockDir, 'default.txt'), 'OK')
  await page.getByTestId('onboard-ai-next').click()
  await expect(page.getByTestId('onboard-name')).toHaveValue('Yunjae')
  await page.getByTestId('onboard-finish').click()
  await expect(page.getByTestId('list-window')).toBeVisible({ timeout: 60000 })
  await expect(page.getByTestId('list-me')).toHaveAttribute('title', 'Yunjae')
})

test('setup continues as soon as Claude is signed in, with no model step', async () => {
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    ipcMain.removeHandler('engines:states'); ipcMain.handle('engines:states', () => [{ id: 'claude', installed: true, loggedIn: true }])
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', { type: 'engines:detected' })
  })
  await expect(page.getByTestId('onboard-brain-claude')).toHaveText('Signed in')
  await expect(page.getByTestId('onboard-choice')).toHaveCount(0)
  await expect(page.getByTestId('onboard-model')).toHaveCount(0)
  await expect(page.getByTestId('onboard-connect-codex')).toBeDisabled()
  await expect(page.getByTestId('onboard-ai-next')).toBeEnabled()
})

test('with only ChatGPT signed in, setup finishes and chat is set to run on ChatGPT', async () => {
  await app.evaluate(({ ipcMain, BrowserWindow }, dir) => {
    process.env['ENGRAM_ENGINE'] = 'mock'; process.env['ENGRAM_MOCK_DIR'] = dir
    ipcMain.removeHandler('engines:states'); ipcMain.handle('engines:states', () => [{ id: 'claude', installed: true, loggedIn: false }, { id: 'codex', installed: true, loggedIn: true }])
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', { type: 'engines:detected' })
  }, mockDir)
  await expect(page.getByTestId('onboard-brain-codex')).toHaveText('Signed in')
  await expect(page.getByTestId('onboard-connect-claude')).toBeEnabled()
  await expect(page.getByTestId('onboard-ai-next')).toBeEnabled()
  expect(await page.locator('.onboard-card').evaluate(card => card.scrollHeight <= card.clientHeight)).toBe(true)
  await mkdir(SHOTS, { recursive: true })
  await writeFile(join(SHOTS, 'B10-3-chatgpt-only.png'), await windowPng(app, page))
  await page.getByTestId('onboard-ai-next').click()
  await page.getByTestId('onboard-name').fill('Dain')
  await page.getByTestId('onboard-finish').click()
  await expect(page.getByTestId('list-window')).toBeVisible({ timeout: 60000 })
  const settings = await page.evaluate(() => window.engram.settingsGet())
  expect([settings.defaultEngine, settings.aiSelections?.['filing']?.engine]).toEqual(['codex', 'codex'])
})

test('first-run login states, then a room with no direct browser entry', async () => {
  test.setTimeout(240000)
  await expect(page.getByTestId('onboarding')).toBeVisible()
  await expect(page.getByTestId('onboard-step-1')).toBeVisible()
  await app.evaluate(({ ipcMain, BrowserWindow }, dir) => {
    process.env['ENGRAM_ENGINE'] = 'mock'; process.env['ENGRAM_MOCK_DIR'] = dir
    const states = [{ id: 'claude', installed: true, loggedIn: false }, { id: 'codex', installed: true, loggedIn: false }]
    let attempt = 0, cancel: (() => void) | undefined
    for (const channel of ['engines:states', 'engines:connect', 'engines:cancelLogin']) ipcMain.removeHandler(channel)
    ipcMain.handle('engines:states', () => states)
    ipcMain.handle('engines:cancelLogin', () => cancel?.())
    ipcMain.handle('engines:connect', async (_event, id: string) => {
      if (++attempt === 1) return { ok: false, message: 'Sign-in did not finish. Please try again.' }
      if (attempt === 2) {
        for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', { type: 'engines:login', login: { id, phase: 'browser', canOpen: true } })
        return new Promise(resolve => { cancel = () => resolve({ ok: false, message: 'Sign-in cancelled.' }) })
      }
      states.find(state => state.id === id)!.loggedIn = true
      return { ok: true }
    })
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', { type: 'engines:detected' })
  }, mockDir)
  await expect(page.getByTestId('onboard-connect-claude')).toBeVisible()
  await expect(page.getByTestId('onboard-connect-codex')).toBeEnabled()
  await screenshot('01-connect-ai.png')
  await page.getByTestId('onboard-connect-claude').click()
  await expect(page.getByRole('alert')).toContainText('Sign-in did not finish')
  await page.getByTestId('onboard-connect-claude').click()
  await expect(page.getByRole('button', { name: 'Open browser', exact: true })).toBeVisible()
  await expect(page.getByTestId('onboard-ai-next')).toBeDisabled()
  await screenshot('02-sign-in-waiting.png')
  await page.getByRole('button', { name: 'Cancel sign-in' }).click()
  await expect(page.getByTestId('onboard-connect-claude')).toBeEnabled()
  await page.getByTestId('onboard-connect-claude').click()
  await expect(page.getByTestId('onboard-brain-claude')).toHaveText('Signed in')
  await expect(page.getByTestId('onboard-choice')).toHaveCount(0)
  await screenshot('03-connected.png')
  await page.getByTestId('onboard-ai-next').click()
  await page.getByTestId('onboard-name').fill('Yunjae')
  await screenshot('04-name.png')
  await page.getByTestId('onboard-name').press('Enter')
  await expect(page.getByTestId('list-window')).toBeVisible({ timeout: 60_000 })
  expect(await page.evaluate(() => window.engram.settingsGet().then(settings => [settings.defaultEngine, settings.aiSelections?.filing?.engine]))).toEqual(['claude', 'claude'])
  await access(join(vaultRoot, 'workspace', 'AGENTS.md'))
  await access(join(vaultRoot, 'private'))

  await expect.poll(() => page.evaluate(() => window.engram.enginesDetected())).toBe(true)
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    const engines = ['claude', 'codex'].map(id => ({ id, installed: true, loggedIn: true, healthy: true }))
    ipcMain.removeHandler('engines:list'); ipcMain.handle('engines:list', () => engines)
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', { type: 'engines:changed', engines })
  })
  await expect(page.getByTestId('unhealthy-banner')).toHaveCount(0)
  for (const id of ['sweep-status', 'filing-retry']) await expect(page.getByTestId(id)).toHaveCount(0)
  await screenshot('05-first-screen.png')
  await openSettings(app)
  await expect(page.getByTestId('ai-check-filing')).toBeVisible()
  await expect(page.getByTestId('settings-view').getByTestId('model-picker')).toHaveCount(0)
  expect(await page.evaluate(() => window.engram.settingsGet().then(settings => ({ filing: settings.aiSelections?.filing?.engine, chat: settings.defaultEngine })))).toEqual({ filing: 'claude', chat: 'claude' })
  await page.getByTestId('settings-view').getByRole('button', { name: 'Close settings', exact: true }).click()

  const conversationsBefore = await page.evaluate(() => window.engram.botsList().then(bots => bots.length))
  const room = await roomWindow(app)
  await room.setViewportSize({ width: 1100, height: 825 })
  await expect.poll(() => visibleRows(room.getByTestId('bots-thread'))).toEqual([`봇:${HELLO}`])
  await expect(room.getByTestId('bots-input-add')).toHaveAttribute('aria-label', 'Add to conversation')
  await room.getByTestId('bots-input-add').click()
  expect(await room.getByTestId('composer-menu').getByRole('menuitem').evaluateAll(items => items.map(item => (item as HTMLElement).dataset['testid']))).toEqual(['composer-add-file', 'composer-add-photo'])
  await room.getByTestId('composer-menu').press('Escape')
  await expect(room.getByTestId('composer-menu')).toHaveCount(0)
  for (const id of ['welcome-web', 'welcome-input', 'chat-add-menu', 'web-pane', 'preview-card', 'live-address']) await expect(room.getByTestId(id)).toHaveCount(0)
  await expect(room.getByRole('navigation', { name: 'Website shortcuts' })).toHaveCount(0)
  await expect(room.getByRole('button', { name: 'New tab', exact: true })).toHaveCount(0)
  await expect(room.getByTestId('room-view').getByRole('tab')).toHaveCount(0)
  await room.getByTestId('bots-input').fill('Open example.com for me')
  await room.getByTestId('bots-input').press('Enter')
  await expect(room.locator('[data-testid="room-view"] .bubble-msg.user')).toHaveText(['Open example.com for me'])
  expect(await page.evaluate(() => window.engram.botsList().then(bots => bots.length))).toBe(conversationsBefore)
  await expect(room.getByTestId('bots-input')).toBeVisible()
  await expect(room.getByTestId('room-view').getByRole('tab')).toHaveCount(0)
  await room.reload()
  await expect(room.getByTestId('room-view')).toBeVisible()
  await expect(room.getByRole('navigation', { name: 'Website shortcuts' })).toHaveCount(0)
})

type Fixture = { state: { id: string; installed: boolean; loggedIn: boolean; conclusive?: boolean }; calls: unknown[]; connects: number; held: ((loggedIn: boolean | null) => void)[]; hold: boolean; finish?: () => void }
test('a CLI login finished outside the app shows on focus and on Connect', async () => {
  await app.evaluate(({ ipcMain }) => {
    const { fx } = Object.assign(globalThis, { fx: { state: { id: 'claude', installed: true, loggedIn: false }, calls: [], connects: 0, held: [], hold: false } as Fixture })
    for (const channel of ['engines:states', 'engines:connect']) ipcMain.removeHandler(channel)
    ipcMain.handle('engines:states', (_event, ids) => {
      fx.calls.push(ids)
      return !fx.hold ? [{ ...fx.state }] : new Promise((resolve, reject) => fx.held.push(loggedIn => loggedIn === null ? reject(new Error('stale')) : resolve([{ ...fx.state, loggedIn }])))
    })
    ipcMain.handle('engines:connect', () => { fx.connects++; return new Promise(resolve => { fx.finish = () => { fx.state.loggedIn = true; resolve({ ok: true }) } }) })
  })
  const fx = <T,>(run: (fixture: Fixture) => T) => app.evaluate((_electron, source) => new Function('fx', `return (${source})(fx)`)((globalThis as typeof globalThis & { fx: Fixture }).fx), run.toString()) as Promise<T>
  const focus = () => page.evaluate(() => window.dispatchEvent(new Event('focus')))
  const claude = page.getByTestId('onboard-brain-claude')
  await focus()
  await expect(page.getByTestId('onboard-connect-claude')).toBeVisible()
  await expect(page.getByTestId('onboard-step-1')).toContainText('Not connected')
  await fx(f => { f.state.loggedIn = true }); await focus()
  await expect(claude).toHaveText('Signed in')
  expect(await fx(f => [f.calls.at(-1), f.connects])).toEqual([[], 0])
  await page.getByTestId('onboard-ai-next').click(); await focus()
  await page.getByRole('button', { name: 'Back', exact: true }).click(); await expect(claude).toHaveText('Signed in')
  await fx(f => { f.hold = true }); await focus(); await focus(); await focus()
  await expect.poll(() => fx(f => f.held.length)).toBe(3)
  await fx(f => { f.held[2]!(true); f.held[0]!(false); f.held[1]!(null) })
  await expect(claude).toHaveText('Signed in'); await expect(page.getByRole('alert')).toHaveCount(0)
  await fx(f => { f.hold = false; f.state.conclusive = false }); await focus()
  await expect(page.getByRole('button', { name: 'Retry check', exact: true })).toBeVisible()
  await fx(f => { f.state.conclusive = true }); await focus(); await expect(claude).toHaveText('Signed in')
  await fx(f => { f.state.loggedIn = false }); await focus(); await expect(page.getByTestId('onboard-connect-claude')).toBeVisible()
  await fx(f => { f.state.loggedIn = true }); await page.getByTestId('onboard-connect-claude').click()
  await expect(claude).toHaveText('Signed in'); expect(await fx(f => f.connects)).toBe(0)
  await fx(f => { f.state.loggedIn = false }); await focus()
  await page.getByTestId('onboard-connect-claude').click()
  await expect.poll(() => fx(f => f.connects)).toBe(1)
  const calls = await fx(f => f.calls.length); await focus()
  await expect(page.getByRole('status').filter({ hasText: 'Opening sign-in' })).toBeVisible()
  expect(await fx(f => f.calls.length)).toBe(calls)
  await fx(f => f.finish!())
  await expect(claude).toHaveText('Signed in'); await expect.poll(() => fx(f => f.calls.length)).toBe(calls + 1)
})
