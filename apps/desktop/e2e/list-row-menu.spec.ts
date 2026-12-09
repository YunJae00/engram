import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp } from './navigation.js'
import { listWindow, shownRoom } from './room-window.mjs'
import { seedVisualVault } from './visual/seed.js'

const TMP = join(fileURLToPath(new URL('../../../', import.meta.url)), 'tmp')
const LONG = 'A very long bot name that cannot fit inside the list window row at all'
const apps: ElectronApplication[] = []
const dirs: string[] = []

type Prepare = (cache: string) => Promise<void>
async function launch(theme: 'light' | 'dark', prepare?: Prepare): Promise<{ app: ElectronApplication; page: Page; cache: string }> {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'e2e-list-row-menu-')), profile = await mkdtemp(join(TMP, 'e2e-list-row-menu-profile-'))
  dirs.push(vault, profile)
  await seedVisualVault(vault)
  const cache = join(vault, 'workspace', '.engram')
  await prepare?.(cache)
  await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme, uiLanguage: 'en' }))
  const app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile,
    ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
  } })
  apps.push(app)
  const page = await listWindow(app)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(page.getByTestId('list-row-vis-budget')).toBeVisible()
  return { app, page, cache }
}

const menus = (page: Page) => page.locator('[role="menu"], .sidebar-organize-menu, .sidebar-menu, [role="dialog"][aria-label^="Options for"]')
const row = (page: Page, id: string) => page.getByTestId(`list-row-${id}`).locator('button')
const bot = (page: Page, id: string) => page.evaluate(async one => (await window.engram.botsList()).find(item => item.id === one), id)

test.afterEach(async () => {
  while (apps.length) await closeTestApp(apps.pop())
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

test.describe('list rows without an options menu', () => {
  test('right-click opens only the profile sheet, F2 opens nothing, the row is not draggable, and the profile shows the room in the same window', async () => {
    const { app, page } = await launch('light')
    await expect(page.getByTestId('list-row-vis-budget')).not.toHaveAttribute('draggable')
    await expect(row(page, 'vis-budget')).not.toHaveAttribute('draggable')
    await row(page, 'vis-budget').focus()
    await page.keyboard.press('F2')
    await expect(menus(page)).toHaveCount(0)
    await expect(page.getByTestId('list-window').locator('input:not([data-testid=list-search])')).toHaveCount(0)
    await expect(row(page, 'vis-budget')).toBeFocused()
    await row(page, 'vis-budget').click({ button: 'right' })
    await expect(menus(page)).toHaveCount(0)
    const sheet = page.getByTestId('profile-sheet')
    await expect(sheet).toBeVisible()
    await expect(sheet).toContainText('Budget review')
    await expect(sheet.getByTestId('profile-role')).toHaveText('Checks the monthly numbers.')
    await expect(sheet.locator('input, textarea')).toHaveCount(0)
    await sheet.getByTestId('profile-chat').click()
    const room = await shownRoom(page, 'vis-budget')
    await expect(sheet).toHaveCount(0)
    expect(app.windows()).toHaveLength(1)
    await expect(room.getByTestId('bots-thread')).toContainText('January spending is within the plan')
    for (const id of ['bots-title-pill', 'bot-info-pane', 'avatar-picker']) await expect(room.getByTestId(id)).toHaveCount(0)
  })

  test('a long bot name stays inside its row and ellipsizes, and old sidebar sections draw nothing, in light and dark', async () => {
    for (const theme of ['light', 'dark'] as const) {
      const layout = JSON.stringify({
        chat: { folders: [{ id: 'vis-folder-home', name: 'Home' }, { id: 'vis-folder-long', name: LONG }], items: [{ id: 'vis-chat', folder: 'vis-folder-home' }] },
        routine: { folders: [], items: [] },
      })
      const { page, cache } = await launch(theme, async cache => {
        await writeFile(join(cache, 'sidebar-layout.json'), layout)
        const file = join(cache, 'bots.json'), stored = JSON.parse(await readFile(file, 'utf8')) as { bots: { id: string; name: string }[] }
        stored.bots.find(one => one.id === 'vis-budget')!.name = LONG
        await writeFile(file, `${JSON.stringify(stored, null, 2)}\n`)
      })
      await expect(page.getByTestId('list-section-mine')).toHaveCount(1)
      await expect(page.locator('.list-section')).toHaveCount(1)
      await expect(page.getByText('Home', { exact: true })).toHaveCount(0)
      const geometry = await page.getByTestId('list-row-vis-budget').evaluate(box => {
        const rect = box.getBoundingClientRect(), list = box.closest<HTMLElement>('[data-testid="list-window"]')!
        const name = box.querySelector<HTMLElement>('.list-row-name')!
        return {
          inside: rect.left >= list.getBoundingClientRect().left && rect.right <= list.getBoundingClientRect().right && list.scrollWidth <= list.clientWidth,
          clipped: name.scrollWidth > name.clientWidth, overflow: getComputedStyle(name).textOverflow,
        }
      })
      expect(geometry).toEqual({ inside: true, clipped: true, overflow: 'ellipsis' })
      await page.locator('.list-section-head').click({ button: 'right' })
      await expect(menus(page)).toHaveCount(0)
      expect(await readFile(join(cache, 'sidebar-layout.json'), 'utf8')).toBe(layout)
      await closeTestApp(apps.pop())
    }
  })

  test('hide and show still round-trip through bots:update, and the row stays listed either way', async () => {
    const { page } = await launch('light')
    const listed = () => page.getByTestId('list-section-mine').locator('.list-row').count()
    const before = await listed()
    await page.evaluate(() => window.engram.botUpdate('vis-budget', { hidden: true }))
    await expect.poll(async () => (await bot(page, 'vis-budget'))?.hidden).toBe(true)
    await expect(page.getByTestId('list-row-vis-budget')).toBeVisible()
    expect(await listed()).toBe(before)
    await page.evaluate(() => window.engram.botUpdate('vis-budget', { hidden: undefined }))
    await expect.poll(async () => { const one = await bot(page, 'vis-budget'); return one && Object.hasOwn(one, 'hidden') }).toBe(false)
    await expect(page.getByTestId('list-row-vis-budget')).toBeVisible()
    expect(await listed()).toBe(before)
  })
})
