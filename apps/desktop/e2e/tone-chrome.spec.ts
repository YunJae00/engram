import { expect, test, _electron as electron, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { appendBotTurn, initVault, type Bot } from 'core'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, openSettings, windowSize } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'

const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const SHOTS = fileURLToPath(new URL('../../../tmp/visual/rd-tone-tokens-chrome/', import.meta.url))
const CANVAS = 'rgb(255, 255, 255)', TINT = 'rgb(10, 108, 220)', BUBBLE_IN = 'rgb(233, 233, 235)', INK = 'rgb(28, 28, 30)', CTA_FG = 'rgb(255, 255, 255)', RING = 'rgba(10, 108, 220, 0.5)'

const isBlue = (color: string) => {
  const [r = 0, g = 0, b = 0] = (color.match(/\d+(\.\d+)?/g) ?? []).map(Number)
  return b > r + 40 && b > g + 20
}

async function styleOf(page: Page, selector: string, props: string[], pseudo?: string): Promise<Record<string, string>> {
  return page.evaluate(([selector, props, pseudo]) => {
    const node = document.querySelector(selector as string)
    if (!node) throw new Error(`missing ${selector}`)
    const style = getComputedStyle(node, pseudo as string | undefined)
    return Object.fromEntries((props as string[]).map(prop => [prop, style.getPropertyValue(prop)]))
  }, [selector, props, pseudo] as const)
}

async function focusedRing(page: Page): Promise<{ outline: string; shadow: string; tag: string }> {
  return page.evaluate(() => {
    const node = document.activeElement as HTMLElement
    const style = getComputedStyle(node)
    return { outline: style.outlineColor, shadow: style.boxShadow, tag: `${node.tagName}.${node.className}` }
  })
}

async function expectInkRing(page: Page, field: Locator): Promise<void> {
  await field.focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await expect(field).toBeFocused()
  const ring = await field.evaluate(node => {
    const style = getComputedStyle(node)
    return { visible: node.matches(':focus-visible'), width: style.outlineWidth, color: style.outlineColor }
  })
  expect(ring.visible).toBe(true)
  expect(ring.width).toBe('2px')
  expect(ring.color).toBe(INK)
  await expect.poll(() => field.evaluate(node => getComputedStyle(node).boxShadow)).toContain('rgba(28, 28, 30, 0.2)')
}

async function pixel(app: ElectronApplication, page: Page, x: number, y: number): Promise<string> {
  const width = await page.evaluate(() => innerWidth)
  return app.evaluate(async ({ BrowserWindow }, [x, y, width, url]) => {
    const window = BrowserWindow.getAllWindows().find(one => one.webContents.getURL() === url)!
    const image = await window.webContents.capturePage()
    const size = image.getSize(), scale = size.width / width
    const bitmap = image.toBitmap(), at = (Math.round(y * scale) * size.width + Math.round(x * scale)) * 4
    return `rgb(${bitmap[at + 2]}, ${bitmap[at + 1]}, ${bitmap[at]})`
  }, [x, y, width, page.url()] as const)
}

test('messenger tokens and chrome on key screens', async () => {
  test.setTimeout(240_000)
  await mkdir(TMP, { recursive: true })
  await mkdir(SHOTS, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'tone-chrome-vault-')), data = await mkdtemp(join(TMP, 'tone-chrome-data-'))
  let app: ElectronApplication | undefined
  try {
    const paths = await initVault(vault, { git: false })
    await writeFile(join(data, 'settings.json'), JSON.stringify({ theme: 'light', uiLanguage: 'en' }))
    app = await electron.launch({
      args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
      env: { ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: data, ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1' },
    })
    const list = await listWindow(app, 60_000)
    await list.emulateMedia({ reducedMotion: 'reduce' })
    await expect(list.getByTestId('list-window')).toBeVisible({ timeout: 60_000 })
    await expect.poll(() => list.evaluate(() => window.engram.botsList().then(() => true).catch(() => false))).toBe(true)
    const bots = await list.evaluate(async () => Promise.all(['Research', 'Planner'].map(name => window.engram.botCreate({ name, purpose: '' })))) as Bot[]
    const at = new Date().toISOString()
    for (const bot of bots) {
      await appendBotTurn(paths, bot.id, { role: 'user', text: 'Summarize this week in agents', at })
      await appendBotTurn(paths, bot.id, { role: 'assistant', text: 'Three things stood out. See [the source](https://example.com/agents) for details.', at })
    }
    await expect(list.locator('html')).toHaveAttribute('data-theme', 'light')

    const root = await styleOf(list, 'html', ['--bg-canvas', '--bg-surface', '--ink', '--cta', '--cta-fg', '--focus-outer', '--list-bg', '--window-bg', '--bubble-in', '--tint'])
    expect(root).toEqual({ '--bg-canvas': '#FFFFFF', '--bg-surface': '#FFFFFF', '--ink': '#1C1C1E', '--cta': '#1C1C1E', '--cta-fg': '#FFFFFF', '--focus-outer': 'rgba(28,28,30,0.20)', '--list-bg': '#f5f5f7', '--window-bg': '#ffffff', '--bubble-in': '#e9e9eb', '--tint': '#0a6cdc' })
    await list.getByTestId('list-window').screenshot({ path: join(SHOTS, 'list-light.png') })

    const page = await roomWindow(app, bots[0]!.id)
    await windowSize(app, page, 1280, 800)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(page.locator('.bots-thread')).toContainText('Three things stood out')
    expect((await styleOf(page, '.room-window', ['background-color']))['background-color']).toBe(CANVAS)
    expect((await styleOf(page, '.bots-thread .bubble-msg.user', ['background-color', 'color', 'border-radius']))).toEqual({ 'background-color': TINT, color: CTA_FG, 'border-radius': '18px' })
    expect((await styleOf(page, '.bots-thread .bubble-msg.assistant', ['background-color', 'color', 'border-radius']))).toEqual({ 'background-color': BUBBLE_IN, color: INK, 'border-radius': '18px' })
    const link = await styleOf(page, '.bots-thread .bubble-msg.assistant a', ['color', 'text-decoration-line'])
    expect(link.color, 'answer link uses the tint').toBe(TINT)
    expect(link['text-decoration-line']).toBe('underline')
    const site = await page.locator('.bots-thread .bubble-msg.assistant').first().evaluate(bubble => {
      const anchor = Object.assign(document.createElement('a'), { className: 'answer-site', href: 'https://example.com/agents', textContent: 'Source' })
      bubble.append(anchor)
      const style = getComputedStyle(anchor), result = { color: style.color, line: style.textDecorationLine }
      anchor.remove()
      return result
    })
    expect(site.line, 'answer-site underline').toBe('underline')
    expect(isBlue(site.color), `answer-site ${site.color}`).toBe(true)
    expect((await styleOf(page, '.bots-thread .bubble-msg.assistant', ['background-color'], '::selection'))['background-color']).toBe(INK)

    const write = page.locator('.bots-write')
    await write.locator('textarea').fill('draft for the send button')
    const send = await styleOf(page, '.bots-write .chat-send-btn', ['background-color', 'color', 'border-radius'])
    expect(send).toEqual({ 'background-color': INK, color: CTA_FG, 'border-radius': '50%' })
    expect((await styleOf(page, '.bots-write .chat-send-btn svg', ['color']))['color']).toBe(CTA_FG)
    await expect(write.locator('.model-picker-btn')).toHaveCount(0)
    for (const width of [1280, 900]) {
      await page.setViewportSize({ width, height: 800 })
      await expect(write.locator('.chat-send-btn')).toBeInViewport()
    }
    await page.setViewportSize({ width: 1280, height: 800 })

    await expect(page.locator('.bot-info-panel [role="tab"], .bot-info-pane [role="tab"]')).toHaveCount(0)

    const rings: string[] = []
    for (let step = 0; step < 12; step++) {
      await page.keyboard.press('Tab')
      const ring = await focusedRing(page)
      expect(ring.outline === RING || ring.outline === INK || !isBlue(ring.outline), `focus ${ring.tag} ${ring.outline}`).toBe(true)
      rings.push(ring.outline)
    }
    expect(rings).toContain(RING)

    await page.locator('.bots-thread').screenshot({ path: join(SHOTS, 'chat-light.png') })
    await write.screenshot({ path: join(SHOTS, 'input-light.png') })

    for (const layout of ['mission-layout-2', 'mission-layout-4']) await expect(page.getByTestId(layout)).toHaveCount(0)
    for (const bot of bots) {
      const one = await roomWindow(app, bot.id)
      await windowSize(app, one, 1280, 800)
      await expect(one.getByTestId('bots-input')).toBeVisible()
      await one.waitForTimeout(400)
      const empty = await one.evaluate(() => {
        const thread = document.querySelector('.bots-thread')!.getBoundingClientRect()
        for (let y = thread.bottom - 6; y > thread.top + 4; y -= 8) {
          for (let x = thread.left + 6; x < thread.right - 6; x += 8) {
            const hit = document.elementFromPoint(x, y)
            if (hit?.classList.contains('bots-thread')) return [x, y]
          }
        }
        return null
      })
      expect(empty, `${bot.name} has an empty chat area`).not.toBeNull()
      const seen = (await pixel(app, one, empty![0]!, empty![1]!)).match(/\d+/g)!.map(Number)
      expect(seen.map((value, index) => Math.abs(value - [255, 255, 255][index]!)).every(delta => delta <= 2), `${bot.name} empty pixel ${seen}`).toBe(true)
    }

    await openSettings(app)
    await list.waitForTimeout(300)
    await list.screenshot({ path: join(SHOTS, 'settings-light.png') })
    await list.getByTestId('key-connection-codex-open').click()
    const url = list.getByTestId('key-connection-codex-url')
    await expect(url).toBeVisible()
    await expectInkRing(list, url)
    await url.blur()
    await list.keyboard.press('Escape')
    await expect(list.locator('.settings-overlay')).toHaveCount(0)

    await list.getByTestId('list-plus').click()
    const menu = list.getByTestId('list-plus-menu')
    await expect(menu).toBeVisible()
    await expect(list.getByTestId('create-bot-dialog')).toHaveCount(0)
    await expect(menu.getByRole('button', { name: /upload|photo/i })).toHaveCount(0)
    await list.keyboard.press('ArrowDown')
    await expect(list.getByTestId('list-new-bot')).toBeFocused()
    expect((await styleOf(list, '[data-testid="list-new-bot"]', ['background-color', 'color']))).toEqual({ 'background-color': TINT, color: CTA_FG })
    await menu.screenshot({ path: join(SHOTS, 'menu-light.png') })
  } finally {
    await closeTestApp(app)
    for (const dir of [vault, data]) await rm(dir, { recursive: true, force: true })
  }
})
