import { expect, test, _electron as electron } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, windowSize } from './navigation.js'
import { listWindow } from './room-window.mjs'
import { seedVisualVault } from './visual/seed.js'

const TMP = join(fileURLToPath(new URL('../../../', import.meta.url)), 'tmp')
const THEMES = ['light', 'dark'] as const
const WORDS = {
  en: { mine: 'My bots', settings: 'Settings', search: 'Search', add: 'Add', people: 'Friends', chats: 'Chats' },
  ko: { mine: '내 봇', settings: '설정', search: '검색', add: '추가', people: '친구', chats: '채팅' },
}
interface Overflow { key: string; ellipsized: boolean; line: boolean }
interface Box { key: string; width: number; height: number }

async function measure(theme: typeof THEMES[number], lang: 'en' | 'ko'): Promise<{ overflow: Overflow[]; boxes: Box[] }> {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'i18n-list-vault-')), profile = await mkdtemp(join(TMP, 'i18n-list-profile-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    await seedVisualVault(vault)
    await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme, uiLanguage: lang }))
    app = await electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: {
      ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile,
      ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
    } })
    const page = await listWindow(app)
    await windowSize(app, page, 380, 720)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const words = WORDS[lang]
    await expect(page.getByTestId('list-section-mine').locator('.list-section-head')).toHaveText(words.mine)
    await expect(page.getByTestId('list-settings')).toHaveAttribute('aria-label', words.settings)
    await expect(page.getByTestId('list-search-open')).toHaveAttribute('aria-label', words.search)
    await expect(page.getByTestId('list-plus')).toHaveAttribute('aria-label', words.add)
    await expect(page.getByTestId('list-tab-people')).toHaveText(words.people)
    await expect(page.getByTestId('list-tab-chats')).toHaveText(words.chats)
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    return await page.evaluate(() => {
      const key = (el: Element) => `${el.tagName}.${[...el.classList].sort().join('.')}${el.getAttribute('data-testid') ? `#${el.getAttribute('data-testid')}` : ''}`
      const visible = [...document.querySelectorAll<HTMLElement>('[data-testid="list-window"] *')].filter(el => el.checkVisibility({ checkVisibilityCSS: true }))
      const overflow = visible.filter(el => el.scrollWidth > el.clientWidth).map(el => {
        const cs = getComputedStyle(el)
        return { key: key(el), ellipsized: cs.textOverflow === 'ellipsis' && cs.overflowX !== 'visible', line: !!el.closest('.list-row-name, .list-row-line') }
      })
      const boxes = [...document.querySelectorAll<HTMLElement>('.list-head, .list-tabs, .list-section-head, .list-foot, .list-row:first-child')].map(el => ({ key: key(el), width: Math.round(el.getBoundingClientRect().width), height: Math.round(el.getBoundingClientRect().height) }))
      return { overflow, boxes }
    })
  } finally {
    await closeTestApp(app)
    for (const dir of [vault, profile]) await rm(dir, { recursive: true, force: true })
  }
}

test('the Korean list keeps the English layout: same header, tab, section and row boxes, and only row names and lines ellipsize', async () => {
  test.setTimeout(240_000)
  for (const theme of THEMES) {
    const en = await measure(theme, 'en')
    const ko = await measure(theme, 'ko')
    expect(ko.boxes.map(one => one.key), `${theme} boxes`).toEqual(en.boxes.map(one => one.key))
    for (const box of en.boxes) {
      const korean = ko.boxes.find(one => one.key === box.key)!
      expect(Math.abs(korean.width - box.width), `${theme} ${box.key} width`).toBeLessThanOrEqual(1)
      expect(Math.abs(korean.height - box.height), `${theme} ${box.key} height`).toBeLessThanOrEqual(2)
    }
    const enKeys = new Set(en.overflow.map(one => one.key))
    const fresh = ko.overflow.filter(one => !(one.ellipsized && one.line) && !enKeys.has(one.key))
    expect(fresh, `${theme} new Korean list overflow`).toEqual([])
  }
})
