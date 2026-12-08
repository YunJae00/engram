import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, windowSize } from './navigation.js'
import { roomWindow } from './room-window.mjs'
import { seedVisualVault } from './visual/seed.js'

const TMP = join(fileURLToPath(new URL('../../../', import.meta.url)), 'tmp')
const apps: ElectronApplication[] = []
const dirs: string[] = []

async function launch(): Promise<ElectronApplication> {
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
  return app
}

async function openBot(app: ElectronApplication, botId: string): Promise<Page> {
  const page = await roomWindow(app, botId)
  await windowSize(app, page, 1280, 800)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(page.getByTestId('bots-thread')).toHaveAttribute('data-room', botId)
  for (const id of ['bots-title-pill', 'bot-info-pane', 'bot-routines']) await expect(page.getByTestId(id)).toHaveCount(0)
  await expect(page.locator('[data-testid^="bot-routine-"]')).toHaveCount(0)
  return page
}

const tasks = (page: Page, botId: string) => page.evaluate(async id => (await window.engram.botsList()).find(bot => bot.id === id)?.tasks ?? [], botId)

test.afterEach(async () => {
  while (apps.length) await closeTestApp(apps.pop())
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

test.describe('bot routines without an info pane', () => {
  test('no Routines tab; the seeded tasks keep their paused and unscheduled state', async () => {
    const app = await launch()
    const paused = await openBot(app, 'vis-paused')
    expect(await tasks(paused, 'vis-paused')).toMatchObject([{ id: 'vis-paused-task', name: 'Morning digest', paused: true }])
    const [task] = await tasks(await openBot(app, 'vis-routine'), 'vis-routine')
    expect(task).toMatchObject({ id: 'vis-task', name: 'Friday report' })
    expect(task?.schedule).toBeUndefined()
  })
})
