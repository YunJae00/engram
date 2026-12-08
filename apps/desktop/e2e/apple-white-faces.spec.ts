import { expect, test, _electron as electron, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { appendBotTurn, createBot, initVault } from 'core'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, windowSize } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'

const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const M = 'APPLE-WHITE'

const bg = (page: Page, selector: string) => page.locator(selector).first().evaluate(node => getComputedStyle(node).backgroundColor)
const canvasBehind = (page: Page, selector: string) => page.locator(selector).first().evaluate(node => {
  for (let at: Element | null = node; at; at = at.parentElement) {
    const color = getComputedStyle(at).backgroundColor
    if (color !== 'rgba(0, 0, 0, 0)' && color !== 'transparent') return color
  }
  return getComputedStyle(document.body).backgroundColor
})
const face = async (where: string, locator: Locator, size: number) => {
  await expect(locator, `${M} ${where} face is visible`).toBeVisible()
  const box = (await locator.boundingBox())!
  expect(Math.abs(box.width - size), `${M} ${where} face width ${box.width} should be ${size}`).toBeLessThanOrEqual(1)
  expect(Math.abs(box.height - size), `${M} ${where} face height ${box.height} should be ${size}`).toBeLessThanOrEqual(1)
}

test('apple white chrome and larger faces', async () => {
  test.setTimeout(180_000)
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'apple-white-'))
  const userData = await mkdtemp(join(TMP, 'apple-white-user-'))
  let app: ElectronApplication | undefined
  try {
    const paths = await initVault(vault, { git: false })
    await writeFile(join(userData, 'settings.json'), JSON.stringify({ theme: 'light', uiLanguage: 'en' }))
    const start = Date.now() - 3_600_000
    const chat = await createBot(paths, { name: 'Chat' }, new Date(start))
    await appendBotTurn(paths, chat.id, { role: 'user', text: 'Summarize the news', at: new Date(start + 60_000).toISOString() })
    await appendBotTurn(paths, chat.id, { role: 'assistant', text: 'Here are three items.', at: new Date(start + 120_000).toISOString() })
    const empty = await createBot(paths, { name: 'Empty' }, new Date(start + 1000))
    await createBot(paths, { name: 'Third' }, new Date(start + 2000))
    app = await electron.launch({
      args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
      env: { ...process.env, ENGRAM_VAULT: paths.root, ENGRAM_USERDATA: userData, ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1' },
    })
    const list = await listWindow(app)
    await list.emulateMedia({ reducedMotion: 'reduce' })
    await expect(list.getByTestId('list-window')).toBeVisible()
    await expect(list.locator('html')).toHaveAttribute('data-theme', 'light')
    expect(await list.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--list-bg').trim()), `${M} list rail token`).toBe('#f5f5f7')
    await face('list row', list.locator(`[data-testid="list-row-${chat.id}"] .face-bot > .bot-avatar`), 40)
    await face('my profile', list.locator('[data-testid="list-profile"] .face'), 64)

    const page = await roomWindow(app, chat.id)
    await windowSize(app, page, 1360, 860)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(page.locator('.bots-thread .bubble-msg.user')).toHaveCount(1)
    expect(await bg(page, '.room-window'), `${M} room window`).toBe('rgb(255, 255, 255)')
    expect(await canvasBehind(page, '.bots-thread'), `${M} content canvas behind the thread`).toBe('rgb(255, 255, 255)')
    expect(await bg(page, '.bots-write .chat-write'), `${M} composer surface`).toBe('rgb(255, 255, 255)')
    expect(await bg(page, '.bots-thread .bubble-msg.user'), `${M} user bubble`).toBe('rgb(10, 108, 220)')
    expect(await page.locator('.bots-thread .bubble-msg.user').first().evaluate(node => getComputedStyle(node).color), `${M} user bubble text`).toBe('rgb(255, 255, 255)')
    expect(await bg(page, '.bots-thread .bubble-msg.assistant'), `${M} answer bubble`).toBe('rgb(233, 233, 235)')
    expect(await page.locator('.bots-thread .bubble-msg.assistant').first().evaluate(node => getComputedStyle(node).color), `${M} body text`).toBe('rgb(28, 28, 30)')
    await face('room head', page.locator('[data-testid="room-head"] .bot-avatar'), 32)
    await expect(page.getByTestId('bots-title-pill'), `${M} no title pill`).toHaveCount(0)
    await expect(page.getByTestId('bot-info-pane'), `${M} no info pane`).toHaveCount(0)

    const blank = await roomWindow(app, empty.id)
    await windowSize(app, blank, 1360, 860)
    await face('empty state', blank.locator('[data-testid="bots-thread"] [data-testid="bot-empty"] .bot-avatar'), 80)

    await list.getByTestId('list-plus').click()
    const [made] = await Promise.all([
      app.waitForEvent('window', { predicate: win => win.url().includes('#room/') && ![chat.id, empty.id].some(id => win.url().endsWith(`#room/${encodeURIComponent(id)}`)) }),
      list.getByTestId('list-new-bot').click(),
    ])
    await expect(made.getByTestId('room-view')).toBeAttached()
    await expect(list.getByTestId('create-bot-dialog'), `${M} no create-bot-dialog`).toHaveCount(0)
    await expect(made.getByTestId('create-bot-dialog'), `${M} no create-bot-dialog in the room`).toHaveCount(0)
    await windowSize(app, made, 1360, 860)
    await face('new bot', made.locator('[data-testid="bot-empty"] .bot-avatar'), 80)
    expect(await made.getByTestId('room-view').evaluate(node => node.scrollWidth - node.clientWidth), `${M} new room has no horizontal overflow`).toBeLessThanOrEqual(0)
  } finally {
    await closeTestApp(app)
    await rm(vault, { recursive: true, force: true })
    await rm(userData, { recursive: true, force: true })
  }
})
