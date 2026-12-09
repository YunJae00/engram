import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp } from './navigation.js'
import { listWindow, shownRoom } from './room-window.mjs'
import { seedVisualVault } from './visual/seed.js'
import { contrastRatio, type Rgba } from './visual/spec.js'

const TMP = join(fileURLToPath(new URL('../../../', import.meta.url)), 'tmp')

async function launch(theme: 'light' | 'dark'): Promise<{ app: ElectronApplication; dirs: string[] }> {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'list-keys-vault-')), profile = await mkdtemp(join(TMP, 'list-keys-profile-'))
  await seedVisualVault(vault)
  await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme, uiLanguage: 'en' }))
  const app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile,
    ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
  } })
  return { app, dirs: [vault, profile] }
}

const focusedRow = (page: Page) => page.evaluate(() => document.activeElement?.closest<HTMLElement>('.list-row')?.dataset['testid'] ?? null)

const rgba = (css: string): Rgba => {
  const [r = 0, g = 0, b = 0, a = 1] = (css.match(/[\d.]+/g) ?? []).map(Number)
  return [r, g, b, a]
}

async function ring(page: Page): Promise<{ width: string; style: string; ratio: number | null }> {
  const read = await page.evaluate(() => {
    const box = document.activeElement as HTMLElement
    const style = getComputedStyle(box), layers: string[] = []
    for (let el: Element | null = box; el; el = el.parentElement) {
      const bg = getComputedStyle(el).backgroundColor
      layers.push(bg)
      if (/^rgb\(/.test(bg)) break
    }
    return { width: style.outlineWidth, style: style.outlineStyle, color: style.outlineColor, layers }
  })
  return { width: read.width, style: read.style, ratio: contrastRatio(rgba(read.color), read.layers.map(rgba)) }
}

test('list rows: Tab walks the rows in order, a 2px focus ring at 3:1, F2 opens nothing, and Enter shows the room in the same window, in light and dark', async () => {
  test.setTimeout(180_000)
  for (const theme of ['light', 'dark'] as const) {
    const { app, dirs } = await launch(theme)
    try {
      const page = await listWindow(app)
      await page.emulateMedia({ reducedMotion: 'reduce' })
      const rows = page.getByTestId('list-section-mine').locator('.list-row')
      await expect(rows).toHaveCount(7)
      const order = await rows.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-testid')))

      await rows.first().locator('button').focus()
      expect(await focusedRow(page)).toBe(order[0])
      await page.keyboard.press('Tab')
      expect(await focusedRow(page), `${theme}: Tab reaches the next row`).toBe(order[1])
      await page.keyboard.press('Shift+Tab')
      expect(await focusedRow(page)).toBe(order[0])
      expect(await rows.first().locator('button').evaluate(node => node.matches(':focus-visible'))).toBe(true)

      const row = await ring(page)
      expect(row.width, `${theme}: row ring width`).toBe('2px')
      expect(row.style).toBe('solid')
      expect(row.ratio ?? 0, `${theme}: row ring contrast`).toBeGreaterThanOrEqual(3)

      const target = page.getByTestId('list-row-vis-new').locator('button')
      await target.focus()
      await page.keyboard.press('F2')
      await expect(page.locator('[role="menu"], [role="dialog"]')).toHaveCount(0)
      await expect(page.getByTestId('list-window').locator('input:not([data-testid=list-search])')).toHaveCount(0)
      expect(await focusedRow(page)).toBe('list-row-vis-new')
      await expect(page.getByTestId('list-row-vis-new')).toHaveText(/New helper/)
      await expect(page.getByTestId('list-row-vis-new')).not.toHaveAttribute('draggable')

      await target.click({ button: 'right' })
      await expect(page.getByTestId('profile-sheet')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('profile-sheet')).toHaveCount(0)

      await target.focus()
      await page.keyboard.press('Enter')
      const room = await shownRoom(page, 'vis-new')
      expect(app.windows()).toHaveLength(1)
      await expect(room.getByTestId('room-head')).toContainText('New helper')
    } finally {
      await closeTestApp(app)
      for (const dir of dirs) await rm(dir, { recursive: true, force: true })
    }
  }
})
