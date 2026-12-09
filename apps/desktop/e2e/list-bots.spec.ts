import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp } from './navigation.js'
import { listWindow, roomWindow, shownRoom } from './room-window.mjs'
import { seedVisualVault } from './visual/seed.js'

const TMP = join(fileURLToPath(new URL('../../../', import.meta.url)), 'tmp')
const SEEDED = ['vis-primary', 'vis-chat', 'vis-budget', 'vis-hidden', 'vis-new', 'vis-routine', 'vis-paused']
let app: ElectronApplication | undefined
let page: Page
const dirs: string[] = []

test.describe.serial('list bots', () => {
  test.beforeAll(async () => {
    await mkdir(TMP, { recursive: true })
    const vault = await mkdtemp(join(TMP, 'e2e-list-bots-')), profile = await mkdtemp(join(TMP, 'e2e-list-bots-profile-'))
    dirs.push(vault, profile)
    await seedVisualVault(vault)
    await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme: 'light', uiLanguage: 'en' }))
    app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: {
      ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile,
      ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
    } })
    page = await listWindow(app)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(page.getByTestId('list-window')).toBeVisible()
  })

  test.afterAll(async () => {
    await closeTestApp(app)
    for (const dir of dirs) await rm(dir, { recursive: true, force: true })
  })

  test('the lead comes first and every old bot is listed once under My bots, hidden ones too', async () => {
    const mine = page.getByTestId('list-section-mine')
    await expect(mine.locator('.list-section-head')).toHaveText('My bots')
    await expect(mine.locator('.list-row')).toHaveCount(SEEDED.length)
    await expect(mine.locator('.list-row').first()).toHaveAttribute('data-testid', 'list-row-vis-primary')
    for (const id of SEEDED) await expect(mine.getByTestId(`list-row-${id}`)).toHaveCount(1)
    await expect(mine.getByTestId('list-row-vis-primary')).toContainText('Sun')
    await expect(mine.getByTestId('list-row-vis-primary')).toContainText('Three things: the garden plan')
  })

  test('a row shows its time and last line, a right-click opens its profile, and a click shows its room in the same window', async () => {
    const row = page.getByTestId('list-row-vis-budget')
    await expect(row.locator('.list-row-time')).not.toHaveText('')
    await expect(row.locator('.list-row-line')).toHaveText('January spending is within the plan; groceries ran slightly over.')
    await row.locator('button').click({ button: 'right' })
    await expect(page.getByTestId('profile-sheet')).toBeVisible()
    await expect(page.getByTestId('profile-sheet')).toContainText('Budget review')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('profile-sheet')).toHaveCount(0)
    await row.locator('button').click()
    const room = await shownRoom(page, 'vis-budget')
    await expect(row.locator('button')).toHaveAttribute('aria-current', 'true')
    expect(app!.windows()).toHaveLength(1)
    await expect(room.getByTestId('bots-thread')).toHaveAttribute('data-room', 'vis-budget')
    await expect(room.getByTestId('bots-thread')).toContainText('January spending is within the plan')
    await expect(room.getByTestId('room-head')).toContainText('Budget review')
  })

  test('the hidden bot opens its room window like any other', async () => {
    const room = await roomWindow(app!, 'vis-hidden')
    await expect(room.getByTestId('room-head')).toContainText('Old archive')
    await expect(room.getByTestId('bots-input')).toBeVisible()
  })
})
