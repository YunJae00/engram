import { expect, test, _electron as electron, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp } from './navigation.js'
import { listWindow } from './room-window.mjs'
import { seedVisualVault } from './visual/seed.js'

const TMP = join(fileURLToPath(new URL('../../../', import.meta.url)), 'tmp')
let app: ElectronApplication | undefined
let page: Page
const dirs: string[] = []

function descent(name: Locator) {
  return name.evaluate(async node => {
    await document.fonts.ready
    const style = getComputedStyle(node), context = document.createElement('canvas').getContext('2d')!
    context.font = style.font
    const box = context.measureText(node.textContent ?? ''), ink = context.measureText('g')
    const contentHeight = box.fontBoundingBoxAscent + box.fontBoundingBoxDescent
    const lineHeight = style.lineHeight === 'normal' ? contentHeight : parseFloat(style.lineHeight)
    const bottom = parseFloat(style.paddingTop) + (lineHeight - contentHeight) / 2 + box.fontBoundingBoxAscent + ink.actualBoundingBoxDescent
    return { bottom, clientHeight: node.clientHeight, overflowX: style.overflowX, textOverflow: style.textOverflow, scrollWidth: node.scrollWidth, clientWidth: node.clientWidth }
  })
}

test.describe.serial('minimal list', () => {
  test.beforeAll(async () => {
    await mkdir(TMP, { recursive: true })
    const vault = await mkdtemp(join(TMP, 'e2e-list-minimal-')), profile = await mkdtemp(join(TMP, 'e2e-list-minimal-profile-'))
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

  test('the one section header is a plain title with no chevron, count or folder controls, even with old folders on disk', async () => {
    const heads = page.locator('.list-section-head')
    await expect(heads).toHaveCount(1)
    await expect(heads).toHaveText('My bots')
    await expect(heads.locator('svg, small, button')).toHaveCount(0)
    for (const old of ['Home', 'Money']) await expect(page.getByText(old, { exact: true })).toHaveCount(0)
    const body = page.locator('.list-body')
    await body.click({ button: 'right', position: { x: 20, y: (await body.boundingBox())!.height - 6 } })
    for (const gone of ['sidebar-new-folder', 'sidebar-space-new-folder', 'list-plus-menu']) await expect(page.getByTestId(gone)).toHaveCount(0)
    await expect(page.locator('[role="menu"], .sidebar-folder-create')).toHaveCount(0)
    await expect(body.locator('input:not([data-testid=list-search])')).toHaveCount(0)
    await expect(heads).toHaveCount(1)
  })

  test('a row name keeps its descenders and still ellipsizes when long', async () => {
    const name = page.getByTestId('list-row-vis-paused').locator('.list-row-name')
    await name.evaluate(node => { node.textContent = 'Pygmy jog' })
    const short = await descent(name)
    expect(short.bottom).toBeLessThanOrEqual(short.clientHeight + 0.5)
    await name.evaluate(node => { node.textContent = 'Pygmy jogging group '.repeat(3) })
    const long = await descent(name)
    expect(long.bottom).toBeLessThanOrEqual(long.clientHeight + 0.5)
    expect(long.textOverflow).toBe('ellipsis')
    expect(long.overflowX).toBe('hidden')
    expect(long.scrollWidth).toBeGreaterThan(long.clientWidth)
  })
})
