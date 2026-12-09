import { expect, test, _electron as electron, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { appendBotTurn, createBot, initVault, resetBotsToV2 } from 'core'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, windowSize } from './navigation.js'
import { listWindow, roomWindow, shownRoom } from './room-window.mjs'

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
const token = (page: Page, name: string) => page.evaluate(value => {
  const probe = document.createElement('i')
  probe.style.color = `var(${value})`
  document.body.append(probe)
  const color = getComputedStyle(probe).color
  probe.remove()
  return color
}, name)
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
    await resetBotsToV2(paths)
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
    expect(await bg(list, '.list-window'), `${M} list rail token`).toBe(await token(list, '--bg-sidebar'))
    await face('list row', list.locator(`[data-testid="list-row-${chat.id}"] .avatar`), 40)
    await face('my profile', list.locator('[data-testid="list-profile"] .avatar'), 72)

    const page = await roomWindow(app, chat.id)
    await windowSize(app, page, 1360, 860)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(page.locator('.bots-thread .bubble-msg.user')).toHaveCount(1)
    expect(await bg(page, '.room-window'), `${M} room window`).toBe(await token(page, '--bg-window'))
    expect(await canvasBehind(page, '.bots-thread'), `${M} content canvas behind the thread`).toBe(await token(page, '--bg-window'))
    expect(await bg(page, '.bots-write .chat-write'), `${M} composer surface`).toBe(await token(page, '--bg-raised'))
    expect(await bg(page, '.bots-thread .bubble-msg.user'), `${M} user bubble`).toBe(await token(page, '--accent'))
    expect(await page.locator('.bots-thread .bubble-msg.user').first().evaluate(node => getComputedStyle(node).color), `${M} user bubble text`).toBe(await token(page, '--on-accent'))
    expect(await bg(page, '.bots-thread .bubble-msg.assistant'), `${M} answer bubble`).toBe(await token(page, '--fill-card'))
    expect(await page.locator('.bots-thread .bubble-msg.assistant').first().evaluate(node => getComputedStyle(node).color), `${M} body text`).toBe(await token(page, '--text'))
    await face('room head', page.locator('[data-testid="room-head"] .avatar'), 20)
    await expect(page.getByTestId('bots-title-pill'), `${M} no title pill`).toHaveCount(0)
    await expect(page.getByTestId('bot-info-pane'), `${M} no info pane`).toHaveCount(0)

    const blank = await roomWindow(app, empty.id)
    await windowSize(app, blank, 1360, 860)
    await face('empty state', blank.locator('[data-testid="bots-thread"] [data-testid="bot-empty"] .avatar'), 72)

    const known = await list.evaluate(async () => (await window.engram.botsList()).map(bot => bot.id))
    const windows = app.windows().length
    await list.getByTestId('list-plus').click()
    await list.getByTestId('list-new-bot').click()
    await expect.poll(() => list.evaluate(async () => (await window.engram.botsList()).length)).toBe(known.length + 1)
    const made = await shownRoom(list, await list.evaluate(async known => (await window.engram.botsList()).find(bot => !known.includes(bot.id))!.id, known))
    await expect(made.getByTestId('room-view')).toBeAttached()
    expect(app.windows().length, `${M} a new bot opens no window`).toBe(windows)
    await expect(list.getByTestId('create-bot-dialog'), `${M} no create-bot-dialog`).toHaveCount(0)
    await expect(made.getByTestId('create-bot-dialog'), `${M} no create-bot-dialog in the room`).toHaveCount(0)
    await windowSize(app, list, 1360, 860)
    await face('new bot', made.locator('[data-testid="bot-empty"] .avatar'), 72)
    expect(await made.getByTestId('room-view').evaluate(node => node.scrollWidth - node.clientWidth), `${M} new room has no horizontal overflow`).toBeLessThanOrEqual(0)
  } finally {
    await closeTestApp(app)
    await rm(vault, { recursive: true, force: true })
    await rm(userData, { recursive: true, force: true })
  }
})
