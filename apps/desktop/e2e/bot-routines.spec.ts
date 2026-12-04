import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp } from './navigation.js'
import { seedVisualVault } from './visual/seed.js'

const TMP = join(fileURLToPath(new URL('../../../', import.meta.url)), 'tmp')
const apps: ElectronApplication[] = []
const dirs: string[] = []

async function launch(): Promise<Page> {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'e2e-bot-routines-')), profile = await mkdtemp(join(TMP, 'e2e-bot-routines-profile-'))
  dirs.push(vault, profile)
  await seedVisualVault(vault)
  await writeFile(join(profile, 'settings.json'), JSON.stringify({ uiLanguage: 'en' }))
  const app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile,
    ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
  } })
  apps.push(app)
  const page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800) })
  if (!await page.evaluate(() => innerWidth === 1280 && innerHeight === 800)) await page.setViewportSize({ width: 1280, height: 800 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(page.getByTestId('shell')).toBeVisible()
  await expect(page.getByTestId('sidebar-create')).toBeEnabled()
  return page
}

async function openBot(page: Page, botId: string): Promise<void> {
  await page.getByTestId(`bot-${botId}`).click()
  await expect(page.getByTestId('bots-view')).toBeVisible()
  await expect(page.getByTestId(`bot-${botId}`)).toHaveClass(/active/)
  for (const id of ['bots-title-pill', 'bot-info-pane', 'bot-routines']) await expect(page.getByTestId(id)).toHaveCount(0)
  await expect(page.locator('[data-testid^="bot-routine-"]')).toHaveCount(0)
}

const tasks = (page: Page, botId: string) => page.evaluate(async id => (await window.engram.botsList()).find(bot => bot.id === id)?.tasks ?? [], botId)

test.afterEach(async () => {
  while (apps.length) await closeTestApp(apps.pop())
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

test.describe('bot routines without an info pane', () => {
  test('no Routines tab; the seeded tasks keep their paused and unscheduled state', async () => {
    const page = await launch()
    await openBot(page, 'vis-paused')
    expect(await tasks(page, 'vis-paused')).toMatchObject([{ id: 'vis-paused-task', name: 'Morning digest', paused: true }])
    await openBot(page, 'vis-routine')
    const [task] = await tasks(page, 'vis-routine')
    expect(task).toMatchObject({ id: 'vis-task', name: 'Friday report' })
    expect(task?.schedule).toBeUndefined()
  })
})
