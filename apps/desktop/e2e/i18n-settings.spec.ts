import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, windowSize } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'
import { seedVisualVault } from './visual/seed.js'

const REPO = fileURLToPath(new URL('../../../', import.meta.url))
const TMP = join(REPO, 'tmp')
const DRAFT = 'Unsent draft that must survive the language switch'

type Overflow = { key: string; ellipsized: boolean }
type Layout = { widths: number[]; overflow: Overflow[] }

async function launch(): Promise<{ app: ElectronApplication; chatId: string; profile: string; dirs: string[] }> {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'i18n-settings-vault-')), profile = await mkdtemp(join(TMP, 'i18n-settings-profile-'))
  const { chatId } = await seedVisualVault(vault)
  await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme: 'light', uiLanguage: 'en' }))
  const app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile,
    ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
  } })
  return { app, chatId, profile, dirs: [vault, profile] }
}

async function prepare(app: ElectronApplication): Promise<Page> {
  const page = await listWindow(app)
  await windowSize(app, page, 1280, 800)
  if (!await page.evaluate(() => innerWidth === 1280 && innerHeight === 800)) await page.setViewportSize({ width: 1280, height: 800 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(page.getByTestId('list-window')).toBeVisible()
  return page
}

async function openChat(app: ElectronApplication, chatId: string): Promise<Page> {
  const room = await roomWindow(app, chatId)
  await expect(room.getByTestId('bots-input')).toBeVisible()
  return room
}

async function openSettings(page: Page): Promise<void> {
  await expect(async () => {
    if (!await page.getByTestId('settings-view').isVisible()) await page.getByTestId('list-settings').click({ timeout: 5000 })
    await expect(page.getByTestId('settings-view')).toBeVisible({ timeout: 5000 })
  }).toPass({ timeout: 60000 })
}

async function savedLanguage(profile: string): Promise<unknown> {
  try { return JSON.parse(await readFile(join(profile, 'settings.json'), 'utf8')).uiLanguage } catch { return undefined }
}

async function layout(page: Page): Promise<Layout> {
  await openSettings(page)
  const widths: number[] = [], overflow: Overflow[] = []
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  widths.push(await page.getByTestId('settings-view').evaluate(node => node.getBoundingClientRect().width))
  overflow.push(...await page.getByTestId('settings-view').evaluate(root => [...root.querySelectorAll<HTMLElement>('*')]
    .filter(el => el.checkVisibility({ checkVisibilityCSS: true }) && el.scrollWidth > el.clientWidth)
    .map(el => {
      const cs = getComputedStyle(el)
      return { key: `${el.tagName}.${[...el.classList].sort().join('.')}`, ellipsized: cs.textOverflow === 'ellipsis' && cs.overflowX !== 'visible' }
    })))
  return { widths, overflow }
}

async function pick(page: Page, language: 'system' | 'ko' | 'en'): Promise<void> {
  await openSettings(page)
  await page.evaluate(value => window.engram.settingsSet({ uiLanguage: value }), language)
}

test('a language change switches the list and the room live, keeps the room draft and the Korean layout', async () => {
  const { app, chatId, profile, dirs } = await launch()
  try {
    const page = await prepare(app)
    const room = await openChat(app, chatId)
    await room.getByTestId('bots-input').fill(DRAFT)
    for (const one of [page, room]) await one.evaluate(() => { (window as unknown as { __langMarker: number }).__langMarker = 1 })

    await pick(page, 'ko')
    await expect(page.getByTestId('list-settings')).toHaveAttribute('aria-label', '설정')
    await expect(room.getByTestId('bots-input-add')).toHaveAttribute('aria-label', '대화에 추가')
    await expect(page.getByTestId('settings-view'), 'settings stay open').toBeVisible()
    await expect(page.locator('[data-testid^="setting-ui-language-"]')).toHaveCount(0)
    await expect(page.getByTestId('settings-view').getByRole('button', { name: '설정 닫기', exact: true })).toBeVisible()
    for (const [id, text] of [['settings-theme', '모양'], ['settings-shortcut', '어디서나 말로 시키기'], ['ai-check-filing', '테스트'], ['settings-start-fresh', '처음부터 시작'], ['settings-about', '버전']] as const) await expect(page.getByTestId(id)).toContainText(text)
    for (const one of [page, room]) {
      expect(await one.evaluate(() => (window as unknown as { __langMarker?: number }).__langMarker)).toBe(1)
      expect(await one.evaluate(() => performance.getEntriesByType('navigation').length)).toBe(1)
    }
    await expect.poll(() => savedLanguage(profile)).toBe('ko')
    const ko = await layout(page)

    await pick(page, 'en')
    await expect(page.getByTestId('list-settings')).toHaveAttribute('aria-label', 'Settings')
    await expect(room.getByTestId('bots-input-add')).toHaveAttribute('aria-label', 'Add to conversation')
    await expect.poll(() => savedLanguage(profile)).toBe('en')
    const en = await layout(page)

    expect(ko.widths.length).toBe(1)
    expect(ko.widths.length).toBe(en.widths.length)
    ko.widths.forEach((width, index) => expect(Math.abs(width - en.widths[index]!), `section ${index} width`).toBeLessThanOrEqual(2))
    const enKeys = new Set(en.overflow.map(one => one.key))
    expect(ko.overflow.filter(one => !one.ellipsized && !enKeys.has(one.key)), 'new Korean settings overflow').toEqual([])

    if (await page.getByTestId('settings-view').isVisible()) await page.getByRole('button', { name: 'Close settings', exact: true }).click()
    await expect(page.getByTestId('settings-view')).toBeHidden()
    expect(await openChat(app, chatId)).toBe(room)
    await expect(room.getByTestId('bots-input')).toHaveValue(DRAFT)

    await pick(page, 'system')
    await expect.poll(() => savedLanguage(profile)).toBe('system')
    for (const one of [page, room]) expect(await one.evaluate(() => (window as unknown as { __langMarker?: number }).__langMarker)).toBe(1)
  } finally {
    await closeTestApp(app)
    for (const dir of dirs) await rm(dir, { recursive: true, force: true })
  }
})
