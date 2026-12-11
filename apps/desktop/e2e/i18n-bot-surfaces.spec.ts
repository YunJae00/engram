import { expect, test, _electron as electron, type Page } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, windowSize } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'
import { seedVisualVault } from './visual/seed.js'

const TMP = join(fileURLToPath(new URL('../../../', import.meta.url)), 'tmp')
const THEMES = ['light', 'dark'] as const
interface Overflow { key: string; ellipsized: boolean }
interface Measured { pane: number; menuInside: boolean; overflow: Overflow[] }

const overflowUnder = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-testid="room-view"] *, [data-testid="list-window"] *')]
  .filter(el => el.checkVisibility({ checkVisibilityCSS: true }) && el.scrollWidth > el.clientWidth)
  .map(el => {
    const cs = getComputedStyle(el)
    return { key: `${el.tagName}.${[...el.classList].sort().join('.')}`, ellipsized: cs.textOverflow === 'ellipsis' && cs.overflowX !== 'visible' }
  }))

async function measure(theme: typeof THEMES[number], lang: 'en' | 'ko'): Promise<Measured> {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'i18n-bot-vault-')), profile = await mkdtemp(join(TMP, 'i18n-bot-profile-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { chatId } = await seedVisualVault(vault)
    await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme, uiLanguage: lang }))
    app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: {
      ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile,
      ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
    } })
    const list = await listWindow(app)
    await list.emulateMedia({ reducedMotion: 'reduce' })
    await expect(list.getByTestId('list-window')).toBeVisible()
    await expect(list.getByTestId('list-settings')).toHaveAttribute('aria-label', lang === 'en' ? 'Settings' : '설정')
    const page = await roomWindow(app, chatId)
    await windowSize(app, page, 1280, 800)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const view = page.getByTestId('room-view')
    await expect(view.locator('.bubble-msg.user').first()).toBeVisible()
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    const overflow: Overflow[] = []

    await expect(view.getByTestId('model-picker')).toHaveCount(0)

    await expect(page.getByTestId('bots-title-pill')).toHaveCount(0)
    const pane = page.getByTestId('bot-info-pane')
    await expect(pane).toHaveCount(0)
    await expect(view.getByRole('tab')).toHaveCount(0)
    await expect(view.getByRole('tablist')).toHaveCount(0)
    await expect(view.getByTestId('bots-input')).toHaveAttribute('placeholder', lang === 'en' ? 'Pick one, or type your own answer' : '고르거나 직접 적어도 돼요')
    overflow.push(...await overflowUnder(page))
    const paneCount = await pane.count()
    await view.getByTestId('bots-input').focus()
    await page.keyboard.press('Escape')
    await expect(view.getByTestId('bots-input')).toBeVisible()

    await list.getByTestId('list-plus').click()
    const menu = list.getByTestId('list-plus-menu')
    await expect(menu).toBeVisible()
    await expect(list.getByTestId('create-bot-dialog')).toHaveCount(0)
    overflow.push(...await overflowUnder(list))
    const menuInside = await menu.evaluate(node => { const box = node.getBoundingClientRect(); return box.left >= 0 && box.right <= innerWidth && [...node.querySelectorAll('button')].every(button => button.scrollWidth <= button.clientWidth) })
    return { pane: paneCount, menuInside, overflow }
  } finally {
    await closeTestApp(app)
    for (const dir of [vault, profile]) await rm(dir, { recursive: true, force: true })
  }
}

test('Korean bot surfaces keep the layout: no info pane, the + menu fits, no new overflow', async () => {
  test.setTimeout(300_000)
  for (const theme of THEMES) {
    const en = await measure(theme, 'en')
    const ko = await measure(theme, 'ko')
    expect(ko.pane, `${theme} info pane count ${ko.pane}`).toBe(0)
    expect(ko.menuInside, `${theme} + menu fits the list window`).toBe(true)
    const enKeys = new Set(en.overflow.map(one => one.key))
    const fresh = ko.overflow.filter(one => !one.ellipsized && !enKeys.has(one.key))
    expect(fresh, `${theme} new Korean overflow`).toEqual([])
  }
})
