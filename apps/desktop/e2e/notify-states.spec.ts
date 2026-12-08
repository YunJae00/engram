import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { vaultPaths } from 'core'
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, sendEngramEvent } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'
import { seedVisualVault } from './visual/seed.js'

const TMP = join(fileURLToPath(new URL('../../../', import.meta.url)), 'tmp')
const dirs: string[] = []
const UNREAD = '[data-testid="list-unread"]'

async function launch(theme: 'light' | 'dark'): Promise<{ app: ElectronApplication; page: Page; vault: string }> {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'e2e-notify-states-')), profile = await mkdtemp(join(TMP, 'e2e-notify-states-profile-'))
  dirs.push(vault, profile)
  await seedVisualVault(vault)
  await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme, uiLanguage: 'en' }))
  const app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile,
    ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
  } })
  const page = await listWindow(app)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(page.getByTestId('list-window')).toBeVisible()
  await expect(page.getByTestId('list-row-vis-budget')).toBeVisible()
  return { app, page, vault }
}

const row = (page: Page, id: string) => page.getByTestId(`list-row-${id}`)

test.afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
})

test.describe.serial('notify states at launch', () => {
  let app: ElectronApplication | undefined
  let page: Page

  test.beforeAll(async () => { ({ app, page } = await launch('light')) })
  test.afterAll(async () => { await closeTestApp(app) })

  test('nothing is unread at launch', async () => {
    const list = page.getByTestId('list-window')
    await expect(list.locator(UNREAD)).toHaveCount(0)
    const labels = await list.locator('.list-row-main').evaluateAll(els => els.map(el => el.getAttribute('aria-label') ?? ''))
    expect(labels.length).toBeGreaterThan(0)
    expect(labels.every(label => !label.includes('unread'))).toBe(true)
  })

  test('a bot with notifications off is listed once with no badge and keeps them off', async () => {
    await expect(row(page, 'vis-paused')).toHaveCount(1)
    await expect(row(page, 'vis-paused').locator(UNREAD)).toHaveCount(0)
    expect((await page.evaluate(() => window.engram.botsList())).find(bot => bot.id === 'vis-paused')?.notify).toBe('off')
  })
})

test('unread after a new answer in another room, cleared when that room is looked at', async () => {
  test.setTimeout(240_000)
  for (const theme of ['light', 'dark'] as const) {
    const { app, page, vault } = await launch(theme)
    try {
      await roomWindow(app, 'vis-chat')
      const turn = { role: 'assistant', text: 'New numbers are in.', at: new Date().toISOString() }
      await appendFile(join(vaultPaths(vault).cache, 'bot-chats', 'vis-budget.jsonl'), `${JSON.stringify(turn)}\n`)
      await sendEngramEvent(app, { type: 'chat:done', channel: 'bot-vis-budget', text: 'New numbers are in.' })
      const badge = row(page, 'vis-budget').locator(UNREAD)
      await expect(badge).toHaveText('1', { timeout: 5000 })
      await expect(row(page, 'vis-budget').locator('.list-row-main')).toHaveAttribute('aria-label', 'Budget review, 1 unread')
      await expect(row(page, 'vis-budget').locator('.list-row-line')).toHaveText('New numbers are in.')
      const read = await badge.evaluate(el => {
        const probe = document.createElement('span')
        probe.style.background = 'var(--badge)'
        document.body.append(probe)
        const red = getComputedStyle(probe).backgroundColor
        probe.remove()
        return { background: getComputedStyle(el).backgroundColor, red, animations: el.getAnimations().length }
      })
      expect(read.background, theme).toBe(read.red)
      expect(read.animations, theme).toBe(0)
      await expect(row(page, 'vis-chat').locator(UNREAD)).toHaveCount(0)
      const budget = await roomWindow(app, 'vis-budget')
      await app.evaluate(({ BrowserWindow }, url) => { BrowserWindow.getAllWindows().find(one => one.webContents.getURL() === url)!.emit('focus') }, budget.url())
      await expect(badge).toHaveCount(0)
    } finally {
      await closeTestApp(app)
    }
  }
})
