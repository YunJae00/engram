import { expect, test, _electron as electron, type Page } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, windowSize } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'
import { CHAT_ID, seedVisualVault } from './visual/seed.js'

const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const MAIN_ENTRY = fileURLToPath(new URL('../out/main/index.js', import.meta.url))
const MOCK_DIR = fileURLToPath(new URL('../../../fixtures/mock-responses', import.meta.url))
const BOT_NAME = 'Garden planner'
const VIEW = '[data-testid="room-view"]'
const BOX = `${VIEW} .bots-write .chat-write`

const rgb = (value: string) => (value.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map(Number)
const resolvedColor = (page: Page, value: string) => page.evaluate((value) => {
  const probe = document.createElement('span')
  probe.style.color = value
  document.body.append(probe)
  const color = getComputedStyle(probe).color
  probe.remove()
  return color
}, value)
const sendColor = (page: Page) => resolvedColor(page, 'var(--accent)')
const css = (page: Page, selector: string, prop: string) => page.locator(selector).first().evaluate((node, p) => getComputedStyle(node).getPropertyValue(p), prop)
const box = (page: Page, selector: string) => page.locator(selector).first().evaluate(node => node.getBoundingClientRect().toJSON() as DOMRect)

for (const theme of ['light', 'dark'] as const) {
  test(`bot composer box with its tool row, and one name chip in the header (${theme})`, async () => {
    await mkdir(TMP, { recursive: true })
    const vault = await mkdtemp(join(TMP, 'e2e-composer-title-vault-'))
    const profile = await mkdtemp(join(TMP, 'e2e-composer-title-profile-'))
    await seedVisualVault(vault)
    await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme }))
    const app = await electron.launch({ args: [MAIN_ENTRY, '--no-sandbox'], env: {
      ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile, ENGRAM_ENGINE: 'mock', ENGRAM_MOCK_DIR: MOCK_DIR,
      ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
    } })
    try {
      const page = await roomWindow(app, CHAT_ID)
      await windowSize(app, page, 1280, 800)
      await page.setViewportSize({ width: 1280, height: 800 })
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await expect.poll(() => page.evaluate(() => document.documentElement.dataset['theme'])).toBe(theme)
      await expect(page.locator(`${VIEW} .bubble-msg.user`).first()).toBeVisible()

      const input = page.getByTestId('bots-input')
      const send = page.locator(`${VIEW} .bots-write .chat-send-btn`)
      const write = page.locator(`${VIEW} .bots-write`)

      await input.fill('')
      await expect(send).toBeDisabled()
      await expect(send).toHaveCSS('opacity', '1')
      const grey = rgb(await css(page, `${VIEW} .bots-write .chat-send-btn`, 'background-color'))
      expect(Math.max(...grey) - Math.min(...grey)).toBeLessThanOrEqual(16)
      expect(await css(page, `${VIEW} .bots-write .chat-send-btn`, 'background-color')).not.toBe(await sendColor(page))

      await input.fill('hi')
      await expect(send).toBeEnabled()
      await expect(send).toHaveCSS('background-color', await sendColor(page))
      await expect(send).toHaveCSS('opacity', '1')
      await expect(send).toHaveCSS('color', await resolvedColor(page, 'var(--on-accent)'))
      expect(Math.abs((await box(page, `${VIEW} .bots-write .chat-send-btn`)).width - 32)).toBeLessThanOrEqual(1)

      await expect(page.locator(BOX)).toHaveCSS('border-top-left-radius', '22px')
      const resting = (await box(page, BOX)).height
      expect(Math.abs(resting - 84)).toBeLessThanOrEqual(2)
      const row = await page.locator(`${VIEW} .bots-write`).evaluate(node => { const [field, add, go] = ['textarea', '.chat-add-button', '.chat-send-btn'].map(one => node.querySelector(one)!.getBoundingClientRect()); return { below: add!.top >= field!.bottom && go!.top >= field!.bottom, level: Math.abs(add!.top - go!.top), apart: go!.left - add!.right } })
      expect(row.below).toBe(true)
      expect(row.level).toBeLessThanOrEqual(1)
      expect(row.apart).toBeGreaterThan(200)

      await input.fill('a\nb\nc')
      await expect.poll(async () => (await box(page, BOX)).height).toBe(resting + 48)
      await expect(page.locator(BOX)).toHaveCSS('border-top-left-radius', '22px')
      await input.fill('hi')
      await expect.poll(async () => (await box(page, BOX)).height).toBe(resting)

      await input.fill(Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n'))
      await expect.poll(async () => (await box(page, BOX)).height).toBeGreaterThan(200)
      expect((await box(page, BOX)).height).toBeLessThanOrEqual(260)
      expect(await input.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true)
      await input.fill('')
      await expect.poll(async () => (await box(page, BOX)).height).toBe(resting)

      await expect(write).toHaveCSS('margin-bottom', '16px')
      const add = await box(page, `${VIEW} .bots-write .chat-add-button`)
      expect(Math.abs(add.width - 32)).toBeLessThanOrEqual(1)
      expect(Math.abs(add.height - 32)).toBeLessThanOrEqual(1)
      await expect(page.locator(`${VIEW} .bots-write`)).toHaveCount(1)

      await expect(page.getByTestId('bots-title-pill')).toHaveCount(0)
      await expect(page.locator('.bots-title-pill-name')).toHaveCount(0)
      await expect(page.getByTestId('room-head').locator('.room-chip strong')).toHaveText(BOT_NAME)
      await expect(page.getByTestId('room-head').locator('.avatar')).toHaveCount(1)
      await expect(page.getByTestId('room-status')).toHaveCount(0)
      await expect(page.locator('.topbar .bots-head-name')).toHaveCount(0)

      await page.getByTestId('bots-thread').evaluate(node => { node.scrollTop = 0 })
      const first = await box(page, `${VIEW} [data-testid="bots-thread"] .bubble-msg`)
      expect(first.top).toBeGreaterThanOrEqual((await box(page, `${VIEW} [data-testid="bots-thread"]`)).top)

      const overlap = await page.getByTestId('bots-thread').evaluate((thread) => {
        for (let i = 0; i < 12; i++) {
          const tall = document.createElement('div')
          tall.className = 'bubble-msg assistant'
          tall.style.cssText = 'min-height: 700px; flex-shrink: 0;'
          tall.textContent = `filler ${i}`
          thread.append(tall)
        }
        const covered: boolean[] = []
        for (const top of [0, 350, thread.scrollHeight / 2, thread.scrollHeight]) {
          thread.scrollTop = top
          const clip = thread.getBoundingClientRect()
          covered.push(!document.elementFromPoint(clip.left + clip.width / 2, clip.top + clip.height / 2)?.closest('[data-testid="bots-thread"]'))
        }
        return { covered, scrolled: thread.scrollTop > 1000, mask: getComputedStyle(thread).maskImage }
      })
      expect(overlap.scrolled).toBe(true)
      expect(overlap.covered).toEqual([false, false, false, false])
      expect(overlap.mask).not.toMatch(/^linear-gradient\(rgba\(0, 0, 0, 0\)/)

      const fresh = await (await listWindow(app)).evaluate(() => window.engram.botCreate({ name: 'Empty room' }))
      const empty = await roomWindow(app, fresh.id)
      await expect(empty.getByTestId('bot-empty')).toBeVisible()
      await expect(empty.locator('[data-testid="welcome-input"], [data-testid="bot-welcome"]')).toHaveCount(0)
      expect(parseFloat(await css(empty, BOX, 'border-top-left-radius'))).toBeGreaterThanOrEqual(22)
      const emptySend = await box(empty, `${VIEW} .bots-write .chat-send-btn`)
      expect(Math.abs(emptySend.width - 32)).toBeLessThanOrEqual(1)
    } finally {
      await closeTestApp(app)
      for (const dir of [vault, profile]) await rm(dir, { recursive: true, force: true })
    }
  })
}
