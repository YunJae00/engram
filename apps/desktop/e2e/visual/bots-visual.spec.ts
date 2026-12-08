import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, sendEngramEvent, windowSize } from '../navigation.js'
import { listWindow, roomWindow } from '../room-window.mjs'
import { visualDir, writeReviewSheet } from './review-sheet.js'
import { CHAT_ID, seedVisualVault } from './seed.js'
import { galleryHtml } from './avatar-gallery.js'
import { contrastRatio, measureChat, measureState, serializeMetrics, type Rgba, type StateName } from './spec.js'

const REPO = fileURLToPath(new URL('../../../../', import.meta.url))
const TMP = join(REPO, 'tmp')
const OUT = visualDir(REPO)
const THEMES = ['light', 'dark'] as const
type Theme = typeof THEMES[number]

async function launch(theme: Theme): Promise<{ app: ElectronApplication; chatId: string; dirs: string[] }> {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'visual-vault-')), profile = await mkdtemp(join(TMP, 'visual-profile-'))
  const { chatId } = await seedVisualVault(vault)
  await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme }))
  const app = await electron.launch({ args: [fileURLToPath(new URL('../../out/main/index.js', import.meta.url)), '--no-sandbox'], env: {
    ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile,
    ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1',
  } })
  return { app, chatId, dirs: [vault, profile] }
}

async function prepare(app: ElectronApplication): Promise<Page> {
  const list = await listWindow(app)
  await list.emulateMedia({ reducedMotion: 'reduce' })
  await expect(list.getByTestId('list-window')).toBeVisible()
  return list
}

async function room(app: ElectronApplication, id: string): Promise<Page> {
  const page = await roomWindow(app, id)
  await windowSize(app, page, 1280, 800)
  if (!await page.evaluate(() => innerWidth === 1280 && innerHeight === 800)) await page.setViewportSize({ width: 1280, height: 800 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  return page
}

test.describe('visual', () => {
  test.skip(process.env['ENGRAM_VISUAL'] !== '1', 'Opt-in visual harness: set ENGRAM_VISUAL=1')
  test.afterAll(async () => { await writeReviewSheet(REPO) })

  test('chat', async () => {
    await mkdir(OUT, { recursive: true })
    for (const theme of THEMES) for (const ext of ['png', 'metrics.json']) await rm(join(OUT, `chat-${theme}.${ext}`), { force: true })
    for (const theme of THEMES) {
      const { app, chatId, dirs } = await launch(theme)
      try {
        await prepare(app)
        const page = await room(app, chatId)
        await expect(page.locator('[data-testid="room-view"] .bubble-msg.user').first()).toBeVisible()
        await sendEngramEvent(app, { type: 'chat:offer', channel: `bot-${chatId}`, offer: { kind: 'asked', question: 'Which vegetables should go in the patch?', options: ['Lettuce and radish', 'Beans and peas'] } })
        await expect(page.locator('[data-testid="room-view"] [data-testid="bots-choices"]')).toHaveCount(0)
        await page.evaluate(() => document.fonts.ready.then(() => undefined))
        const rows = await measureChat(page)
        await page.screenshot({ path: join(OUT, `chat-${theme}.png`), caret: 'hide', animations: 'disabled', scale: 'css' })
        await writeFile(join(OUT, `chat-${theme}.metrics.json`), serializeMetrics(rows))
      } finally {
        await closeTestApp(app)
        for (const dir of dirs) await rm(dir, { recursive: true, force: true })
      }
    }
  })

  const capture = async (state: StateName, show: (list: Page, theme: Theme, app: ElectronApplication) => Promise<Page>) => {
    await mkdir(OUT, { recursive: true })
    for (const theme of THEMES) for (const ext of ['png', 'metrics.json']) await rm(join(OUT, `${state}-${theme}.${ext}`), { force: true })
    for (const theme of THEMES) {
      const { app, dirs } = await launch(theme)
      try {
        const page = await show(await prepare(app), theme, app)
        await page.evaluate(() => document.fonts.ready.then(() => undefined))
        const rows = await measureState(page, state)
        await page.screenshot({ path: join(OUT, `${state}-${theme}.png`), caret: 'hide', animations: 'disabled', scale: 'css' })
        await writeFile(join(OUT, `${state}-${theme}.metrics.json`), serializeMetrics(rows))
      } finally {
        await closeTestApp(app)
        for (const dir of dirs) await rm(dir, { recursive: true, force: true })
      }
    }
  }

  test('list-states', async () => {
    await capture('list-states', async list => {
      await expect(list.locator('[data-testid="list-section-mine"] .list-row .bot-avatar').first()).toBeVisible()
      await expect(list.getByTestId('list-row-vis-chat')).toBeVisible()
      return list
    })
  })

  test('avatar-gallery', async () => {
    await capture('avatar-gallery', async (list, theme) => { await list.setContent(await galleryHtml(theme)); return list })
  })

  test('toast', async () => {
    await capture('toast', async (list, _theme, app) => {
      await sendEngramEvent(app, { type: 'task:notice', message: 'Visual toast' })
      const toast = list.locator('.toast')
      await expect(toast).toBeVisible()
      const box = await toast.boundingBox()
      if (box) await list.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      return list
    })
  })

  test('info-overview: the chat alone, with no info pane or title pill', async () => {
    await capture('info-overview', async (_list, _theme, app) => {
      const page = await room(app, CHAT_ID)
      await expect(page.locator('[data-testid="room-view"] .bubble-msg.user').first()).toBeVisible()
      await expect(page.getByTestId('bots-title-pill')).toHaveCount(0)
      await expect(page.getByTestId('bot-info-pane')).toHaveCount(0)
      await expect(page.getByTestId('room-view').locator('[role=tablist], [role=tab]')).toHaveCount(0)
      return page
    })
  })

  test('plus-menu', async () => {
    await capture('plus-menu', async list => {
      await list.getByTestId('list-plus').click()
      await expect(list.getByTestId('list-plus-menu').getByRole('menuitem')).toHaveCount(2)
      await expect(list.getByTestId('create-bot-dialog')).toHaveCount(0)
      return list
    })
  })

  test('profile-sheet', async () => {
    await capture('profile-sheet', async list => {
      await list.getByTestId(`list-row-${CHAT_ID}`).locator('button').click({ button: 'right' })
      await expect(list.getByTestId('profile-sheet')).toBeVisible()
      await expect(list.getByTestId('profile-chat')).toBeVisible()
      await expect(list.getByTestId('avatar-picker')).toHaveCount(0)
      return list
    })
  })

  test('info-routines: a bot with a paused routine has no routines tab, only its chat, and keeps its muted setting', async () => {
    await capture('info-routines', async (list, _theme, app) => {
      await expect(list.getByTestId('list-row-vis-paused')).toBeVisible()
      const page = await room(app, 'vis-paused')
      await expect(page.locator('[data-testid="room-view"] .bubble-msg.user').first()).toBeVisible()
      for (const id of ['bots-title-pill', 'bot-info-pane', 'bot-routines', 'bot-routine-vis-paused-task']) await expect(page.getByTestId(id)).toHaveCount(0)
      expect(await page.evaluate(async () => (await window.engram.botsList()).find(bot => bot.id === 'vis-paused')?.tasks?.map(task => task.id))).toEqual(['vis-paused-task'])
      expect(await page.evaluate(async () => (await window.engram.botsList()).find(bot => bot.id === 'vis-paused')?.notify)).toBe('off')
      return page
    })
  })

  test('empty-bot', async () => {
    await capture('empty-bot', async (list, _theme, app) => {
      await list.evaluate(() => window.engram.botUpdate('vis-new', { label: 'Helper' }))
      const page = await room(app, 'vis-new')
      const empty = page.locator('[data-testid="bots-thread"] [data-testid="bot-empty"]')
      await expect(empty).toBeVisible()
      await expect(empty.getByTestId('bot-empty-chip')).toHaveCount(0)
      await expect(empty.locator('button')).toHaveCount(0)
      await expect(page.locator('[data-testid="room-view"] [data-testid="bots-input"]')).toBeFocused()
      const avatar = (await empty.locator('.bot-avatar').first().boundingBox())!, thread = (await page.getByTestId('bots-thread').boundingBox())!
      expect(Math.abs(avatar.width - 80)).toBeLessThanOrEqual(1)
      expect(Math.abs(avatar.height - 80)).toBeLessThanOrEqual(1)
      expect(Math.abs(avatar.x + avatar.width / 2 - (thread.x + thread.width / 2))).toBeLessThanOrEqual(4)
      const font = (sel: string) => empty.locator(sel).evaluate(el => (s => [s.fontSize, s.fontWeight])(getComputedStyle(el)))
      await expect(empty.locator('.bot-empty-name')).toHaveText('New helper')
      expect(await font('.bot-empty-name')).toEqual(['18px', '600'])
      await expect(empty.locator('.bot-empty-label')).toHaveText('Helper')
      expect((await font('.bot-empty-label'))[0]).toBe('13px')
      return page
    })
    for (const theme of THEMES) {
      const rows = JSON.parse(await readFile(join(OUT, `empty-bot-${theme}.metrics.json`), 'utf8')) as { row: number; status: string }[]
      expect(rows.find(r => r.row === 17)?.status).toBe('pass')
    }
  })

  test('settings-review', async () => {
    const contrast: { theme: Theme; text: number | null; headings: (number | null)[]; ring: number | null }[] = []
    await capture('settings-review', async (page, theme, app) => {
      const openAi = async () => {
        await page.getByTestId('list-settings').click()
        await expect(page.getByTestId('settings-about')).toBeVisible()
        await expect(page.getByTestId('review-rules')).toHaveCount(0)
        await expect(page.getByTestId('review-rule-row')).toHaveCount(0)
      }
      await openAi()
      expect(await page.evaluate(() => ['reviewRuleAdd' in window.engram, 'reviewRuleRemove' in window.engram])).toEqual([false, false])
      const rules = [
        { kind: 'ask-first', operation: 'submit', target: 'example.com' },
        { kind: 'allow', operation: 'submit', target: 'docs.example.org' },
      ]
      await writeFile(join(await app.evaluate(({ app }) => app.getPath('userData')), 'approvals.json'), JSON.stringify({ rules: [], reviewRules: rules }))
      await page.reload()
      await expect(page.getByTestId('list-window')).toBeVisible()
      await openAi()
      const input = page.getByTestId('settings-reset')
      await input.scrollIntoViewIfNeeded()
      await input.focus()
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.press('Tab')
      await expect(input).toBeFocused()
      const colors = await page.evaluate(() => {
        const layers = (el: Element | null) => { const out: string[] = []; for (; el; el = el.parentElement) out.push(getComputedStyle(el).backgroundColor); return out }
        const host = document.querySelector('[data-testid="settings-about"] .settings-item-title')!
        const heads = [...document.querySelectorAll('[data-testid="settings-view"] h3.settings-section-title')]
        const field = document.querySelector<HTMLElement>('[data-testid="settings-reset"]')!
        const cs = getComputedStyle(field)
        const ring = cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0 ? cs.outlineColor : cs.boxShadow.match(/rgba?\([^)]*\)/)?.[0] ?? ''
        return { text: [getComputedStyle(host).color, ...layers(host)], heads: heads.map(h => [getComputedStyle(h).color, ...layers(h)]), ring: [ring, ...layers(field.parentElement)] }
      })
      const rgba = (list: string[]) => page.evaluate(values => {
        const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
        ctx.canvas.width = 1
        ctx.canvas.height = 1
        ctx.globalCompositeOperation = 'copy'
        return values.map(value => {
          ctx.fillStyle = value
          ctx.fillRect(0, 0, 1, 1)
          const d = ctx.getImageData(0, 0, 1, 1).data
          return [d[0]!, d[1]!, d[2]!, d[3]! / 255] as [number, number, number, number]
        })
      }, list)
      const ratio = async ([fg, ...layers]: string[]) => { const [f, ...l] = await rgba([fg!, ...layers]); return contrastRatio(f as Rgba, l as Rgba[]) }
      contrast.push({ theme, text: await ratio(colors.text), headings: await Promise.all(colors.heads.map(ratio)), ring: colors.ring[0] ? await ratio(colors.ring) : null })
      return page
    })
    for (const theme of THEMES) {
      const rows = JSON.parse(await readFile(join(OUT, `settings-review-${theme}.metrics.json`), 'utf8')) as { row: number; status: string }[]
      expect(rows.find(r => r.row === 17)?.status).toBe('pass')
    }
    expect(contrast.map(c => c.theme)).toEqual([...THEMES])
    for (const c of contrast) {
      expect(c.text, `${c.theme} row text`).toBeGreaterThanOrEqual(4.5)
      expect(c.headings, `${c.theme} headings`).toHaveLength(4)
      for (const h of c.headings) expect(h, `${c.theme} heading`).toBeGreaterThanOrEqual(4.5)
      expect(c.ring, `${c.theme} focus ring`).toBeGreaterThanOrEqual(3)
    }
  })

  test('onboarding-name', async () => {
    await mkdir(OUT, { recursive: true })
    for (const theme of THEMES) {
      const profile = await mkdtemp(join(TMP, 'visual-onboard-profile-')), root = await mkdtemp(join(TMP, 'visual-onboard-root-'))
      await writeFile(join(profile, 'settings.json'), JSON.stringify({ theme }))
      await mkdir(join(profile, 'mock')); await writeFile(join(profile, 'mock', 'default.txt'), 'OK')
      const app = await electron.launch({ args: [fileURLToPath(new URL('../../out/main/index.js', import.meta.url)), '--no-sandbox'], env: {
        ...process.env, ENGRAM_VAULT: '', ENGRAM_USERDATA: profile, ENGRAM_ONBOARD_ROOT: join(root, 'Openus'),
        ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_BROWSER_EXTERNAL: '0',
      } })
      try {
        const page = await listWindow(app)
        await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' }); await page.reload()
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
        await expect(page.getByTestId('onboard-step-1')).toBeVisible()
        await app.evaluate(({ ipcMain, BrowserWindow }, dir) => {
          process.env['ENGRAM_ENGINE'] = 'mock'; process.env['ENGRAM_MOCK_DIR'] = dir
          ipcMain.removeHandler('engines:states'); ipcMain.handle('engines:states', () => [{ id: 'claude', installed: true, loggedIn: true }])
          for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', { type: 'engines:detected' })
        }, join(profile, 'mock'))
        await expect(page.getByTestId('onboard-brain-claude')).toBeVisible()
        await expect(page.getByTestId('onboard-choice')).toHaveCount(0)
        await page.getByTestId('onboard-ai-next').click()
        await expect(page.getByTestId('onboard-step-2')).toBeVisible()
        await page.getByTestId('onboard-name').fill('Yun')
        await page.evaluate(() => document.fonts.ready.then(() => undefined))
        const rows = await measureState(page, 'onboarding-name')
        expect(rows.find(r => r.row === 17)?.status, `${theme} row 17`).toBe('pass')
        await expect(page.locator('[data-testid="onboard-step-2"] .bot-avatar')).toHaveCount(0)
        const pairs = await page.evaluate(() => {
          const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
          ctx.canvas.width = 1; ctx.canvas.height = 1; ctx.globalCompositeOperation = 'copy'
          const rgba = (value: string) => { ctx.fillStyle = value; ctx.fillRect(0, 0, 1, 1); const d = ctx.getImageData(0, 0, 1, 1).data; return [d[0]!, d[1]!, d[2]!, d[3]! / 255] as [number, number, number, number] }
          const stack = (el: Element) => { const out = [rgba(getComputedStyle(el).color)]; for (let at: Element | null = el; at; at = at.parentElement) out.push(rgba(getComputedStyle(at).backgroundColor)); return out }
          return [stack(document.querySelector('[data-testid="onboard-step-2"] h1')!), stack(document.querySelector('[data-testid="onboard-name"]')!)]
        })
        for (const [fg, ...layers] of pairs) expect(contrastRatio(fg as Rgba, layers as Rgba[]), `${theme} text contrast`).toBeGreaterThanOrEqual(4.5)
        await page.screenshot({ path: join(OUT, `onboarding-name-${theme}.png`), caret: 'hide', animations: 'disabled', scale: 'css' })
        await writeFile(join(OUT, `onboarding-name-${theme}.metrics.json`), serializeMetrics(rows))
      } finally {
        await closeTestApp(app)
        for (const dir of [profile, root]) await rm(dir, { recursive: true, force: true })
      }
    }
  })
})
