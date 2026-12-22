import { expect, test, _electron as electron, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { appendBotTurn, initVault, type Bot } from 'core'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, openSettings, threadAtFoot, windowSize, windowPng } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'

const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const SHOTS = fileURLToPath(new URL('../../../tmp/visual/rd-tone-tokens-chrome/', import.meta.url))
const TOKENS = ['--bg-window', '--bg-raised', '--fill-card', '--fill-control', '--text', '--text-2', '--accent', '--accent-text', '--on-accent', '--ring'] as const
type Tone = Record<typeof TOKENS[number], string>

async function tone(page: Page): Promise<Tone> {
  return page.evaluate(tokens => Object.fromEntries(tokens.map(token => {
    const probe = document.body.appendChild(document.createElement('i'))
    probe.style.color = `var(${token})`
    const color = getComputedStyle(probe).color
    probe.remove()
    return [token, color]
  })), [...TOKENS]) as Promise<Tone>
}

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

async function expectTokenRing(page: Page, field: Locator): Promise<void> {
  await field.focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await expect(field).toBeFocused()
  const shown = await field.evaluate(node => {
    const style = getComputedStyle(node)
    const probe = document.body.appendChild(document.createElement('i'))
    probe.style.color = 'var(--ring)'
    const ring = getComputedStyle(probe).color
    probe.remove()
    let around = node.parentElement
    while (around && /rgba\(.*,\s*0\)|transparent/.test(getComputedStyle(around).backgroundColor)) around = around.parentElement
    const rgb = (color: string) => (color.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map(Number)
    const lum = (color: string) => {
      const [r = 0, g = 0, b = 0] = rgb(color).map(value => value / 255).map(value => value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const [hi, lo] = [lum(ring), lum(getComputedStyle(around ?? document.body).backgroundColor)].sort((a, b) => b - a)
    return { visible: node.matches(':focus-visible'), ring, outline: { style: style.outlineStyle, width: style.outlineWidth, color: style.outlineColor }, shadow: style.boxShadow, contrast: (hi! + 0.05) / (lo! + 0.05) }
  })
  expect(shown.visible).toBe(true)
  expect(shown.outline).toEqual({ style: 'solid', width: '2px', color: shown.ring })
  expect(shown.shadow, 'one focus ring, no halo').toBe('none')
  expect(shown.contrast, `ring ${shown.ring} contrast`).toBeGreaterThanOrEqual(3)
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

    const root = await styleOf(list, 'html', [...TOKENS])
    for (const token of TOKENS) expect(root[token], `${token} is defined`).not.toBe('')
    const tokens = await tone(list)
    expect(new Set([tokens['--bg-window'], tokens['--text'], tokens['--accent']]).size, 'ground, text and accent are three colours').toBe(3)
    expect(isBlue(tokens['--accent']), `accent ${tokens['--accent']}`).toBe(false)
    const bubbleRadius = (await styleOf(list, 'html', ['--radius-bubble']))['--radius-bubble']!.trim()
    expect(bubbleRadius).toMatch(/^\d+px$/)
    await windowPng(app, list.getByTestId('list-window'), join(SHOTS, 'list-light.png'))

    const page = await roomWindow(app, bots[0]!.id)
    await windowSize(app, page, 1280, 800)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(page.locator('.bots-thread')).toContainText('Three things stood out')
    expect((await styleOf(page, '.room-window', ['background-color']))['background-color']).toBe(tokens['--bg-window'])
    expect((await styleOf(page, '.bots-thread .bubble-msg.user', ['background-color', 'color', 'border-radius']))).toEqual({ 'background-color': tokens['--accent'], color: tokens['--on-accent'], 'border-radius': bubbleRadius })
    expect((await styleOf(page, '.bots-thread .bubble-msg.assistant', ['background-color', 'color', 'border-radius']))).toEqual({ 'background-color': tokens['--fill-card'], color: tokens['--text'], 'border-radius': bubbleRadius })
    const link = await styleOf(page, '.bots-thread .bubble-msg.assistant a', ['color', 'text-decoration-line'])
    expect(link.color, 'answer link uses the accent text colour').toBe(tokens['--accent-text'])
    expect(link['text-decoration-line']).toBe('none')
    await page.locator('.bots-thread .bubble-msg.assistant a').first().hover()
    await expect.poll(async () => (await styleOf(page, '.bots-thread .bubble-msg.assistant a', ['text-decoration-line']))['text-decoration-line']).toBe('underline')
    const site = await page.locator('.bots-thread .bubble-msg.assistant').first().evaluate(bubble => {
      const anchor = Object.assign(document.createElement('a'), { className: 'answer-site', href: 'https://example.com/agents', textContent: 'Source' })
      bubble.append(anchor)
      const style = getComputedStyle(anchor), result = { color: style.color, line: style.textDecorationLine }
      anchor.remove()
      return result
    })
    expect(site.line, 'answer-site is a chip, not an underlined link').toBe('none')
    expect(site.color, 'answer-site text').toBe(tokens['--text-2'])
    expect((await styleOf(page, '.bots-thread .bubble-msg.assistant', ['background-color'], '::selection'))['background-color']).toBe(tokens['--accent'])

    const write = page.locator('.bots-write')
    await write.locator('textarea').fill('draft for the send button')
    const send = await styleOf(page, '.bots-write .chat-send-btn', ['background-color', 'color', 'border-radius'])
    expect(send).toEqual({ 'background-color': tokens['--accent'], color: tokens['--on-accent'], 'border-radius': '50%' })
    expect((await styleOf(page, '.bots-write .chat-send-btn svg', ['color']))['color']).toBe(tokens['--on-accent'])
    await expect(write.locator('.model-picker-btn')).toHaveCount(0)
    for (const width of [1280, 900]) {
      await page.setViewportSize({ width, height: 800 })
      await expect(write.locator('.chat-send-btn')).toBeInViewport()
    }
    await page.setViewportSize({ width: 1280, height: 800 })

    await expect(page.getByTestId('bot-info-pane')).toHaveCount(0)

    const rings: string[] = []
    for (let step = 0; step < 12; step++) {
      await page.keyboard.press('Tab')
      const ring = await focusedRing(page)
      expect(isBlue(ring.outline), `focus ${ring.tag} ${ring.outline}`).toBe(false)
      rings.push(ring.outline)
    }
    expect(rings).toContain(tokens['--ring'])

    await windowPng(app, page.locator('.bots-thread'), join(SHOTS, 'chat-light.png'))
    await windowPng(app, write, join(SHOTS, 'input-light.png'))

    for (const layout of ['mission-layout-2', 'mission-layout-4']) await expect(page.getByTestId(layout)).toHaveCount(0)
    for (const bot of bots) {
      const one = await roomWindow(app, bot.id)
      await windowSize(app, one, 1280, 800)
      await expect(one.getByTestId('bots-input')).toBeVisible()
      await threadAtFoot(one.getByTestId('bots-thread'))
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
      const ground = tokens['--bg-window'].match(/\d+/g)!.map(Number)
      expect(seen.map((value, index) => Math.abs(value - ground[index]!)).every(delta => delta <= 2), `${bot.name} empty pixel ${seen} on ${ground}`).toBe(true)
    }

    await openSettings(app)
    await list.waitForTimeout(300)
    await windowPng(app, list, join(SHOTS, 'settings-light.png'))
    await list.getByTestId('key-connection-codex-open').click()
    const url = list.getByTestId('key-connection-codex-url')
    await expect(url).toBeVisible()
    await expectTokenRing(list, url)
    await url.blur()
    await list.keyboard.press('Escape')
    await expect(list.getByTestId('settings-view')).toHaveCount(0)

    await list.getByTestId('list-plus').click()
    const menu = list.getByTestId('list-plus-menu')
    await expect(menu).toBeVisible()
    await expect(list.getByTestId('create-bot-dialog')).toHaveCount(0)
    await expect(menu.getByRole('button', { name: /upload|photo/i })).toHaveCount(0)
    await expect(list.getByTestId('list-new-bot')).toBeFocused()
    await list.keyboard.press('ArrowDown')
    await expect(list.getByTestId('list-new-group')).toBeFocused()
    expect((await styleOf(list, '[data-testid="list-new-group"]', ['background-color', 'color']))).toEqual({ 'background-color': tokens['--fill-control'], color: tokens['--text'] })
    await windowPng(app, menu, join(SHOTS, 'menu-light.png'))
  } finally {
    await closeTestApp(app)
    for (const dir of [vault, data]) await rm(dir, { recursive: true, force: true })
  }
})
