import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, sendEngramEvent, windowSize } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'
import { seedVisualVault } from './visual/seed.js'

const TMP = join(fileURLToPath(new URL('../../../', import.meta.url)), 'tmp')
const GONE = ['topbar', 'connect-banner', 'bots-title-pill', 'bot-info-pane', 'app-sidebar']

async function withApp(engine: string, settings: object, run: (list: Page, room: Page, app: ElectronApplication) => Promise<void>): Promise<void> {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'e2e-room-head-')), profile = await mkdtemp(join(TMP, 'e2e-room-head-profile-'))
  let app: ElectronApplication | undefined
  try {
    await seedVisualVault(vault)
    await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme: 'light', ...settings }))
    app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: {
      ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile,
      ENGRAM_ENGINE: engine, ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
    } })
    const list = await listWindow(app)
    await expect(list.getByTestId('list-window')).toBeVisible()
    const room = await roomWindow(app, 'vis-chat')
    await windowSize(app, room, 1280, 800)
    if (!await room.evaluate(() => innerWidth === 1280 && innerHeight === 800)) await room.setViewportSize({ width: 1280, height: 800 })
    await room.emulateMedia({ reducedMotion: 'reduce' })
    await run(list, room, app)
  } finally {
    await closeTestApp(app)
    for (const dir of [vault, profile]) await rm(dir, { recursive: true, force: true })
  }
}

test('the room head names the bot with no top bar or title slot, and the list carries notices and settings', async () => {
  await withApp('none', { uiLanguage: 'en' }, async (list, room, app) => {
    await expect(room.getByTestId('room-head')).toContainText('Garden planner')
    for (const id of GONE) await expect(room.getByTestId(id)).toHaveCount(0)
    await expect(room.locator('.bots-head-name, .conversation-title, .topbar-title')).toHaveCount(0)
    await room.setViewportSize({ width: 620, height: 800 })
    await expect(room.getByTestId('room-head')).toBeVisible()
    expect(await room.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await room.setViewportSize({ width: 1280, height: 800 })
    await sendEngramEvent(app, { type: 'task:notice', message: 'Filing finished' })
    await expect(list.locator('.toast')).toBeVisible()
    await expect(room.locator('[data-testid^="mission-layout-"]')).toHaveCount(0)
    await list.getByRole('button', { name: 'Settings', exact: true }).click()
    await expect(list.getByTestId('settings-view')).toBeVisible()
    await expect(room.getByTestId('settings-view')).toHaveCount(0)
  })
})

test('with an AI connected the room holds the head, the thread and a ready input and nothing else on top', async () => {
  await withApp('mock', { uiLanguage: 'en' }, async (_list, room) => {
    await expect(room.getByTestId('room-head')).toContainText('Garden planner')
    for (const id of GONE) await expect(room.getByTestId(id)).toHaveCount(0)
    await expect(room.locator('[data-testid^="mission-layout-"]')).toHaveCount(0)
    await expect(room.getByTestId('bots-thread')).toHaveAttribute('data-room', 'vis-chat')
    await expect(room.getByTestId('bots-input')).toBeEditable()
    await expect(room.locator('.bots-head-name, .conversation-title, .topbar-title')).toHaveCount(0)
  })
})

test('a filing AI that is not ready puts no banner over the list or the room, in Korean and English', async () => {
  const filing = { aiSelections: { filing: { engine: 'claude' } } }
  for (const [uiLanguage, settings] of [['ko', '설정'], ['en', 'Settings']] as const) {
    await withApp('none', { ...filing, uiLanguage }, async (list, room) => {
      await expect(list.getByRole('button', { name: settings, exact: true })).toBeVisible()
      for (const page of [list, room]) await expect(page.getByTestId('connect-banner')).toHaveCount(0)
    })
  }
})

test('the update banner shows in the list window strip and never in a room', async () => {
  await withApp('mock', { uiLanguage: 'en' }, async (list, room, app) => {
    await sendEngramEvent(app, { type: 'update:changed', update: { version: '9.9.9', state: 'available' } })
    const banner = list.locator('.notices [data-testid="update-banner"]')
    await expect(banner).toBeVisible()
    await expect(banner).toContainText('9.9.9')
    expect(await list.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await expect(room.getByTestId('update-banner')).toHaveCount(0)
  })
})
