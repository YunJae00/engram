import { expect, test, _electron as electron, type Page } from '@playwright/test'
import { appendBotTurn, createBot, createTask, initVault, resetBotsToV2, updateTask } from 'core'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, sendEngramEvent, windowSize } from './navigation.js'
import { roomWindow } from './room-window.mjs'

const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))

test('app screens are tabs in a panel docked beside each bot\'s own chat, leave the approval and the input clear, and close to a chip that reopens them', async () => {
  await mkdir(TMP, { recursive: true })
  const paths = await initVault(await mkdtemp(join(TMP, 'preview-layout-')), { git: false })
  await resetBotsToV2(paths)
  const bots = await Promise.all(['Preview one', 'Preview two'].map(name => createBot(paths, { name })))
  for (const bot of bots) {
    await appendBotTurn(paths, bot.id, { role: 'assistant', text: 'The local app read is ready for review.', at: new Date().toISOString() })
    const task = await createTask(paths, 'Review local app', bot.id)
    await updateTask(paths, task.id, value => {
      value.state = 'waiting'
      value.approvals.push({ id: `approval-${bot.id}`, words: 'Confirm local action', url: 'https://example.test/review', host: 'example.test', at: new Date().toISOString() })
    })
  }
  const app = await electron.launch({
    args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
    env: { ...process.env, ENGRAM_VAULT: paths.root, ENGRAM_USERDATA: await mkdtemp(join(TMP, 'preview-user-')), ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1' },
  })
  try {
    await roomWindow(app, bots[0]!.id)
    const size = { width: 1280, height: 720 }
    const data = await app.evaluate(({ nativeImage }, size) => nativeImage.createFromBuffer(Buffer.alloc(size.width * size.height * 4, 0x80), size).toDataURL(), size)
    const frames = bots.flatMap((bot, index) => ['Sheets', 'Slides'].slice(0, 2 - index).map((title, at) => ({ id: `bot-${bot.id}:window:${title}`, lane: `bot-${bot.id}`, title: `${title} ${index + 1}`, at: Date.now() + at, captureState: 'ready', current: false, data })))
    await app.evaluate(({ ipcMain }, frames) => {
      ipcMain.removeHandler('desktop:previews')
      ipcMain.handle('desktop:previews', (_event, lane: string) => frames.filter(frame => frame.lane === lane))
      ipcMain.removeHandler('native:enabled')
      ipcMain.handle('native:enabled', () => false)
    }, frames)
    const clear = (page: Page) => page.evaluate(() => {
      const rect = (node: Element) => node.getBoundingClientRect()
      const panel = rect(document.querySelector('[data-testid=work-panel]')!)
      const overlaps = (box: DOMRect) => Math.min(box.right, panel.right) - Math.max(box.left, panel.left) > 1 && Math.min(box.bottom, panel.bottom) - Math.max(box.top, panel.top) > 1
      const inside = panel.right <= innerWidth + 0.5 && panel.bottom <= innerHeight + 0.5 && panel.top >= 0
      return { inside, covered: [...document.querySelectorAll('.bots-chat textarea, .bots-chat .decision-card button, .bots-chat .bubble-msg')].filter(node => overlaps(rect(node))).map(node => node.className || node.tagName) }
    })
    const open = async (index: number) => {
      const page = await roomWindow(app, bots[index]!.id)
      await page.reload()
      await expect(page.getByTestId('room-view')).toBeVisible()
      await windowSize(app, page, 1440, 900)
      await expect(page.getByTestId('work-panel')).toHaveAttribute('data-mode', 'docked')
      await expect(page.locator('.bots-chat').getByTestId('task-approvals')).toBeVisible()
      return page
    }

    const first = await open(0), panel = first.getByTestId('work-panel')
    await expect(panel.getByRole('tab')).toHaveText(['Sheets 1', 'Slides 1'])
    await expect(panel.getByRole('tab', { selected: true })).toHaveText('Slides 1')
    await expect(panel.getByTestId('preview-card')).toHaveCount(1)
    await expect(panel.locator('.preview-card-caption')).toContainText('Slides 1')
    await expect.poll(() => clear(first)).toEqual({ inside: true, covered: [] })
    await panel.getByRole('tab', { name: 'Sheets 1' }).click()
    await expect(panel.getByRole('tab', { selected: true })).toHaveText('Sheets 1')
    await expect(panel.locator('.preview-card-caption')).toContainText('Sheets 1')
    await panel.getByRole('tab', { selected: true }).press('ArrowRight')
    await expect(panel.getByRole('tab', { selected: true })).toHaveText('Slides 1')

    await first.getByTestId('work-panel-close').click()
    await expect(panel).toHaveCount(0)
    await expect(first.getByTestId('work-chip')).toBeVisible()
    await expect.poll(() => first.evaluate(() => { const chat = document.querySelector('.bots-chat')!.getBoundingClientRect(); return Math.round(innerWidth - chat.right) })).toBe(0)
    await first.getByTestId('work-chip').click()
    await expect(panel).toBeVisible()
    await expect(first.getByTestId('work-chip')).toHaveCount(0)

    const second = await open(1)
    await expect(second.getByTestId('work-panel').getByRole('tab')).toHaveCount(0)
    await expect(second.getByTestId('work-panel').locator('.preview-card-caption')).toContainText('Sheets 2')
    await expect(second.getByTestId('work-panel')).not.toContainText('Slides 1')
    await expect.poll(() => clear(second)).toEqual({ inside: true, covered: [] })

    await windowSize(app, second, 720, 900)
    await expect(second.getByTestId('work-panel')).toHaveCount(0)
    await expect(second.getByTestId('work-chip')).toBeVisible()
    await expect(second.locator('.bots-chat textarea')).toBeVisible()
  } finally { await closeTestApp(app) }
})

test('a finished page in the work panel has one caption under its picture: the site, then how long ago', async () => {
  await mkdir(TMP, { recursive: true })
  const paths = await initVault(await mkdtemp(join(TMP, 'preview-caption-')), { git: false })
  await resetBotsToV2(paths)
  const bot = await createBot(paths, { name: 'Caption bot' })
  await appendBotTurn(paths, bot.id, { role: 'assistant', text: 'Ready.', at: new Date().toISOString() })
  const app = await electron.launch({
    args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
    env: { ...process.env, ENGRAM_VAULT: paths.root, ENGRAM_USERDATA: await mkdtemp(join(TMP, 'preview-caption-user-')), ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1' },
  })
  try {
    const page = await roomWindow(app, bot.id)
    await app.evaluate(({ ipcMain }) => { ipcMain.removeHandler('native:enabled'); ipcMain.handle('native:enabled', () => false) })
    await page.reload()
    await expect(page.getByTestId('room-view')).toBeVisible()
    await windowSize(app, page, 1440, 900)
    const size = { width: 1280, height: 720 }
    const data = await app.evaluate(({ nativeImage }, size) => nativeImage.createFromBuffer(Buffer.alloc(size.width * size.height * 4, 0xf0), size).toDataURL(), size)
    const lane = `bot-${bot.id}`
    const url = 'https://a-very-long-subdomain-name.en.wikipedia.org/wiki/Page'
    for (const event of [{ type: 'bot:working', channel: lane, working: true }, { type: 'bot:step', channel: lane, line: 'read_open_page: Page' },
      { type: 'agent:frame', lane, url, data: data.split(',')[1], ...size }]) await sendEngramEvent(app, event)
    const panel = page.getByTestId('work-panel'), card = panel.getByTestId('preview-card')
    await expect(card.locator('canvas')).toHaveAttribute('data-painted', '')
    await sendEngramEvent(app, { type: 'bot:working', channel: lane, working: false })
    const caption = card.locator('.preview-card-caption')
    await expect(caption).toHaveText(/^a-very-long-subdomain-name\.en\.wikipedia\.org · (just now|\d+s ago)$/)
    await expect(card.locator('figcaption')).toHaveCount(1)
    await expect(caption).toHaveCSS('text-overflow', 'ellipsis')
    await expect.poll(() => panel.evaluate(element => Math.round(element.getBoundingClientRect().width))).toBe(360)
    const boxes = await card.evaluate(element => {
      const [stage, text] = ['.preview-card-stage', '.preview-card-caption'].map(selector => element.querySelector(selector)!.getBoundingClientRect().toJSON() as DOMRect)
      return { stage: stage!, text: text! }
    })
    expect(boxes.text.top).toBeGreaterThanOrEqual(boxes.stage.bottom)
    expect(boxes.text.left).toBeGreaterThanOrEqual(boxes.stage.left)
    expect(boxes.text.right).toBeLessThanOrEqual(boxes.stage.right + 1)
    expect(Math.abs(boxes.stage.width / boxes.stage.height - 1280 / 720)).toBeLessThan(0.03)
  } finally { await closeTestApp(app) }
})
