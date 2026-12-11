import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { vaultPaths } from 'core'
import { closeTestApp } from './navigation.js'
import { listWindow, shownRoom } from './room-window.mjs'
import { seedVisualVault } from './visual/seed.js'

const TMP = join(fileURLToPath(new URL('../../../', import.meta.url)), 'tmp')
let app: ElectronApplication
let page: Page
const dirs: string[] = []

const search = () => page.getByTestId('list-search')
const rows = () => page.getByTestId('list-section-mine').locator('.list-row')
async function find(query: string): Promise<void> {
  await search().fill(query)
}

test.describe.serial('list search', () => {
  test.beforeAll(async () => {
    await mkdir(TMP, { recursive: true })
    const vault = await mkdtemp(join(TMP, 'e2e-list-search-')), profile = await mkdtemp(join(TMP, 'e2e-list-search-profile-'))
    dirs.push(vault, profile)
    await seedVisualVault(vault)
    const file = join(vaultPaths(vault).cache, 'bots.json')
    const stored = JSON.parse(await readFile(file, 'utf8')) as { bots: { id: string; label?: string }[] }
    stored.bots.find(bot => bot.id === 'vis-budget')!.label = 'Zqledger'
    await writeFile(file, `${JSON.stringify(stored, null, 2)}\n`)
    await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme: 'light', uiLanguage: 'en' }))
    app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: {
      ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile,
      ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
    } })
    page = await listWindow(app)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await expect(page.getByTestId('list-window')).toBeVisible()
  })

  test.afterAll(async () => {
    await closeTestApp(app)
    for (const dir of dirs) await rm(dir, { recursive: true, force: true })
  })

  test('search filters rows by name and by last line, not by label, and a found row shows its room with one click', async () => {
    const listed = await rows().count()
    expect(await page.evaluate(async () => (await window.engram.botsList()).find(bot => bot.id === 'vis-budget')?.label)).toBe('Zqledger')
    await find('Zqledger')
    await expect(rows()).toHaveCount(0)
    await expect(page.getByText('No bots or chats found', { exact: true })).toBeVisible()
    await find('budget')
    await expect(rows()).toHaveCount(2)
    await expect(page.getByTestId('list-row-vis-budget')).toBeVisible()
    await expect(rows().filter({ hasText: 'the budget review' })).toHaveCount(1)
    await find('tulips along the fence')
    await expect(rows()).toHaveCount(0)
    await find('Waiting for your answer')
    await expect(page.getByTestId('list-row-vis-chat')).toBeVisible()
    await find('vegetables should go')
    await expect(rows()).toHaveCount(1)
    await expect(page.getByTestId('list-row-vis-chat').locator('.list-row-line')).toHaveText('Waiting for your answer')
    await page.getByTestId('list-row-vis-chat').locator('button').click()
    const room = await shownRoom(page, 'vis-chat')
    expect(app.windows()).toHaveLength(1)
    await expect(room.getByTestId('bots-thread')).toContainText('Add a small vegetable patch near the shed.')
    await expect(search()).toHaveValue('vegetables should go')
    await search().press('Escape')
    await expect(search()).toHaveValue('')
    await expect(rows()).toHaveCount(listed)
  })

  test('Esc during IME composition keeps the query; a plain Esc clears the field and leaves it', async () => {
    await find('Budget')
    await search().evaluate(input => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true }))
      const legacy = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      Object.defineProperty(legacy, 'keyCode', { value: 229 })
      input.dispatchEvent(legacy)
    })
    await expect(search()).toHaveValue('Budget')
    await expect(rows()).toHaveCount(2)
    await page.keyboard.press('Escape')
    await expect(search()).toHaveValue('')
    await expect(search()).not.toBeFocused()
    await expect(rows()).toHaveCount(7)
  })

  test('under reduced motion search still filters, and the list offers no routine library', async () => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await find('Weekly')
    await expect(rows()).toHaveCount(2)
    await expect(page.getByTestId('list-row-vis-routine')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-testid^="sidebar-routine"], [data-testid="routines-view"], .sidebar-library-title')).toHaveCount(0)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  })

  test('the list has no notifications bell; the footer keeps only my face and settings', async () => {
    await expect(page.getByTestId('notices-bell')).toHaveCount(0)
    const foot = page.locator('.list-foot')
    await expect(foot.locator('button')).toHaveCount(2)
    await expect(foot.getByTestId('list-me')).toBeVisible()
    await expect(foot.getByTestId('list-settings')).toBeVisible()
    await expect(foot.getByTestId('list-settings')).toHaveAttribute('aria-label', 'Settings')
  })
})
