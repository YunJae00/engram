import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { openSettings, windowPng } from './navigation.js'
import { listWindow } from './room-window.mjs'
import { initVault } from 'core'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
let app: ElectronApplication
let page: Page
let env: Record<string, string>
async function screenshot(file: string) {
  await page.evaluate(() => { for (const animation of document.getAnimations()) if (animation.effect?.getTiming().iterations !== Infinity) animation.finish() })
  await windowPng(app, page)
  await page.waitForTimeout(400)
  await writeFile(join(TMP, file), await windowPng(app, page))
}
const start = async () => {
  app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env })
  page = await listWindow(app)
  await expect(page.getByTestId('list-window')).toBeVisible()
}
test.beforeEach(async () => {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'appearance-vault-'))
  await initVault(vault, { git: false })
  const userData = await mkdtemp(join(TMP, 'appearance-userdata-'))
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'en' }))
  env = { ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: userData, ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_DEVELOPER_FIXTURE: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1' }
  await start()
})
test.afterEach(async () => { await app?.close() })

test('update checks show progress, recover from failure and allow retry', async () => {
  await app.evaluate(({ ipcMain }) => {
    let attempts = 0
    ipcMain.removeHandler('update:check')
    ipcMain.handle('update:check', async () => {
      if (++attempts === 1) await new Promise((_resolve, reject) => {
        ;(globalThis as typeof globalThis & { failUpdate: () => void }).failUpdate = () => reject(new Error('Isolated update fixture failure'))
      })
      return { state: 'current', selfInstalls: false }
    })
  })
  await openSettings(app)
  const check = page.getByTestId('settings-update-check')
  await expect(check).toBeDisabled()
  await expect(check.locator('.spin')).toBeVisible()
  await expect(page.getByTestId('settings-update')).toHaveAttribute('aria-busy', 'true')
  await app.evaluate(() => (globalThis as typeof globalThis & { failUpdate: () => void }).failUpdate())
  await expect(page.getByTestId('settings-update')).toContainText('Could not check for updates. Try again.')
  await expect(check).toBeEnabled()
  await check.click()
  await expect(check).toBeEnabled()
  await expect(page.getByTestId('settings-update')).toHaveAttribute('aria-busy', 'false')
  await expect(page.getByTestId('settings-update')).not.toContainText('Could not check')
})

test('appearance saves immediately, survives restart and follows the system only when chosen', async () => {
  await openSettings(app)
  await page.getByRole('radio', { name: 'Dark', exact: true }).check()
  await expect.poll(() => page.evaluate(() => window.engram.settingsGet().then(settings => settings.theme))).toBe('dark')
  await expect(page.getByTestId('setting-autostart')).toHaveCount(0)
  expect(await page.evaluate(() => window.engram.settingsGet().then(settings => settings.autoStart))).toBe(true)
  await page.getByRole('button', { name: 'Close settings', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  expect(await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('dark')
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe('dark')
  await app.close()
  await start()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await openSettings(app)
  await expect(page.getByRole('radio', { name: 'Dark', exact: true })).toBeChecked()
  await page.getByRole('radio', { name: 'Light', exact: true }).check()
  await page.getByRole('button', { name: 'Close settings', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  expect(await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('light')
  await openSettings(app)
  await page.getByRole('radio', { name: 'System', exact: true }).check()
  await page.getByRole('button', { name: 'Close settings', exact: true }).click()
  await expect.poll(() => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('system')
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await page.setViewportSize({ width: 620, height: 720 })
  await openSettings(app)
  await expect(page.getByTestId('settings-feedback')).toHaveCount(0)
  await expect(page.getByTestId('settings-theme')).toBeVisible()
  expect(await page.getByTestId('settings-view').evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
})

test('a theme save that fails shows a toast, preserves the saved choice and allows retry', async () => {
  await app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
    const save = handlers.get('settings:set')!
    let attempts = 0
    ipcMain.removeHandler('settings:set')
    ipcMain.handle('settings:set', async (...args) => {
      if (++attempts === 1) await new Promise((_resolve, reject) => {
        ;(globalThis as typeof globalThis & { failSettings: () => void }).failSettings = () => reject(new Error('Isolated save fixture failure'))
      })
      return save(...args)
    })
  })
  const before = await page.evaluate(() => window.engram.settingsGet().then(settings => settings.theme))
  await openSettings(app)
  const settings = page.getByTestId('settings-view')
  await page.getByRole('radio', { name: 'Dark', exact: true }).click()
  await expect(page.getByRole('radio', { name: 'Dark', exact: true })).toBeChecked()
  await expect(settings.locator('.dialog-actions')).toHaveCount(0)
  await expect(settings.getByRole('button', { name: 'Done', exact: true })).toHaveCount(0)
  await expect.poll(() => app.evaluate(() => typeof (globalThis as typeof globalThis & { failSettings?: () => void }).failSettings)).toBe('function')
  await app.evaluate(() => (globalThis as typeof globalThis & { failSettings: () => void }).failSettings())
  await expect(page.locator('.toast', { hasText: 'Isolated save fixture failure' })).toBeVisible()
  expect(await page.evaluate(() => window.engram.settingsGet().then(value => value.theme))).toBe(before)
  await expect(page.getByRole('radio', { name: 'Dark', exact: true })).not.toBeChecked()
  await page.getByRole('radio', { name: 'Dark', exact: true }).click()
  await expect(page.getByRole('radio', { name: 'Dark', exact: true })).toBeChecked()
  await expect.poll(() => page.evaluate(() => window.engram.settingsGet().then(value => value.theme))).toBe('dark')
})

test('a window paints the saved theme first and never another one on the way', async () => {
  await page.evaluate(() => window.engram.settingsSet({ theme: 'dark' }))
  await app.close()
  await start()
  await page.addInitScript(() => {
    const seen: string[] = []
    Object.assign(window, { seenThemes: seen })
    new MutationObserver(records => { for (const record of records) if (record.attributeName === 'data-theme') seen.push(document.documentElement.dataset['theme']!) }).observe(document, { attributes: true, subtree: true, attributeFilter: ['data-theme'] })
  })
  await page.reload()
  await expect(page.getByTestId('list-window')).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.engram.settingsGet().then(value => value.theme))).toBe('dark')
  expect([...new Set(await page.evaluate(() => (window as unknown as { seenThemes: string[] }).seenThemes))]).toEqual(['dark'])
})

test('native window activation marks the list window focused without recoloring controls', async () => {
  const accents: string[] = []
  for (const active of [true, false, true]) {
    await app.evaluate(({ BrowserWindow }, [url, value]) => { BrowserWindow.getAllWindows().find(one => one.webContents.getURL() === url)!.emit(value ? 'focus' : 'blur') }, [page.url(), active] as const)
    await expect(page.locator('html')).toHaveAttribute('data-window-focused', String(active))
    const accent = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim())
    expect(accent).not.toBe('')
    accents.push(accent)
  }
  expect(new Set(accents).size).toBe(1)
})

test('the list has no mode switch or app menu, and narrow settings keep reset reachable with no advanced tools', async () => {
  await page.setViewportSize({ width: 1280, height: 900 })
  for (const id of ['engram-menu-button', 'engram-menu', 'activity-bots', 'activity-developers', 'app-sidebar', 'app-sidebar-close', 'topbar', 'workspace-github-backup']) await expect(page.getByTestId(id)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Bots mode', exact: true })).toHaveCount(0)
  await screenshot('compact-list.png')
  await openSettings(app)
  const settings = page.getByTestId('settings-view')
  await screenshot('compact-settings-general.png')
  for (const id of ['setting-desk-journal', 'audit-open', 'settings-github-backup', 'settings-developers']) await expect(settings.getByTestId(id)).toHaveCount(0)
  await expect(settings.getByText('Learning from your AI CLI sessions')).toHaveCount(0)
  await expect(settings.getByRole('heading', { name: 'Advanced', exact: true })).toHaveCount(0)
  await expect(settings.getByRole('checkbox', { name: 'Provider hooks & project settings', includeHidden: true })).toHaveCount(0)
  await expect(settings.getByRole('heading', { name: 'Saved edit decisions' })).toHaveCount(0)
  await page.evaluate(async () => window.engram.settingsSet({ ...await window.engram.settingsGet(), theme: 'dark' }))
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.setViewportSize({ width: 600, height: 800 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  expect(await settings.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  await settings.getByTestId('settings-reset').scrollIntoViewIfNeeded()
  await expect(settings.getByTestId('settings-reset')).toBeInViewport()
  await screenshot('compact-settings-narrow-dark.png')
  expect(await settings.evaluate(node => getComputedStyle(node).animationName)).toBe('none')
})

test('compact settings are one page of five groups with no advanced tools at 600 pixels', async () => {
  await page.setViewportSize({ width: 600, height: 800 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await openSettings(app)
  const settings = page.getByTestId('settings-view')
  for (const theme of ['light', 'dark'] as const) {
    await page.getByRole('radio', { name: theme === 'light' ? 'Light' : 'Dark', exact: true }).check()
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    expect(await settings.locator('.settings-panel > *').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-testid') ?? node.className))).toEqual(['settings-theme', 'settings-shortcut', 'settings-ai', 'settings-start-fresh', 'settings-about'])
    await expect(settings.locator('[data-testid^="settings-nav-"]')).toHaveCount(0)
    await expect(settings.getByTestId('ai-check-filing')).toBeVisible()
    await screenshot(`minimal-settings-general-${theme}-600.png`)
    for (const id of ['setting-autostart', 'setting-desk-journal', 'setting-work-map', 'setting-work-files', 'setting-work-apps', 'audit-open', 'computer-settings', 'help-panel', 'settings-export-logs', 'settings-github-backup', 'settings-developers', 'external-client-claude', 'task-recording-settings']) await expect(settings.getByTestId(id)).toHaveCount(0)
    await expect(settings.getByText(/Pages and files are never opened/)).toHaveCount(0)
    await expect(settings.getByRole('switch', { name: /Share Openus tools/ })).toHaveCount(0)
    await expect(settings.getByText(/can run commands without Openus approval/)).toHaveCount(0)
    expect(await settings.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
    const about = settings.getByTestId('settings-about')
    await expect(about).toContainText('Version')
    await expect(about.getByTestId('settings-version')).toBeVisible()
    await expect(about.getByTestId('settings-update-check')).toBeVisible()
    await expect(settings.getByTestId('settings-reset')).toBeVisible()
    await expect(about).not.toContainText('Routines')
    await expect(about).not.toContainText('Make it yours')
    await expect(settings.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0)
    await expect(settings.locator('.dialog-actions')).toHaveCount(0)
    await expect(settings.getByRole('button', { name: 'Done', exact: true })).toHaveCount(0)
    await screenshot(`minimal-settings-help-${theme}-600.png`)
  }
  await settings.getByRole('button', { name: 'Close settings', exact: true }).click()
  await expect(settings).toHaveCount(0)
})
