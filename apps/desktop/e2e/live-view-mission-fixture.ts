import { expect, test, chromium, type ElectronApplication, type Page } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expandPreview, windowPng } from './navigation.js'
import { roomWindow } from './room-window.mjs'

export async function checkMissionLiveView(app: ElectronApplication, list: Page, siteUrl: string, browserPort: number, output: string): Promise<void> {
  const bots = await list.evaluate(async () => {
    const first = (await window.engram.botsList()).find((bot) => bot.name === 'Watching')!
    const second = await window.engram.botCreate({ name: 'Parallel watch', purpose: '' })
    const third = await window.engram.botCreate({ name: 'Third watch', purpose: '' })
    const fourth = await window.engram.botCreate({ name: 'Fourth watch', purpose: '' })
    return [first, second, third, fourth]
  })
  await list.evaluate(async ({ url, ids }) => {
    await Promise.all(ids.map((id, index) => window.engram.agentGo(`${url}typed?q=${index + 2}`, `bot-${id}`)))
  }, { url: siteUrl, ids: bots.slice(1).map((bot) => bot.id) })
  await expect(list.locator('[data-testid^="mission-"], .mini-chat, [data-testid=web-pane]')).toHaveCount(0)
  const open = async (index: number, url: string) => {
    await list.getByTestId(`list-row-${bots[index]!.id}`).locator('button').click()
    const room = await roomWindow(app, bots[index]!.id)
    await expect(room.getByTestId('bots-thread')).toHaveAttribute('data-room', bots[index]!.id)
    await expect(room.getByTestId('bot-empty')).toContainText(bots[index]!.name)
    await expect(room.getByTestId('bots-input')).toBeEditable()
    if (!await room.getByTestId('web-pane').count()) { await expandPreview(room); await room.getByTestId('work-panel-bigger').click() }
    await expect(room.getByTestId('live-address')).toHaveValue(url)
    await expect(room.getByTestId('web-pane').locator('canvas[data-painted]')).toBeVisible({ timeout: 20000 })
    await expect(room.locator('[data-testid^="mission-"], .mini-chat')).toHaveCount(0)
    return room
  }
  for (const index of [1, 2, 3]) await open(index, `${siteUrl}typed?q=${index + 1}`)
  await writeFile(join(output, 'single-live.png'), await windowPng(app, await open(0, `${siteUrl}clicked`)))
  const second = await open(1, `${siteUrl}typed?q=2`)
  await second.reload()
  await expect(second.getByTestId('room-view')).toBeVisible({ timeout: 60000 })
  await open(1, `${siteUrl}typed?q=2`)
  const page = await open(3, `${siteUrl}typed?q=4`)
  await page.setViewportSize({ width: 1680, height: 950 })
  await page.evaluate(({ url, id }) => window.engram.agentGo(`${url}scroll`, `bot-${id}`), { url: siteUrl, id: bots[3]!.id })
  await expect(page.getByTestId('live-address')).toHaveValue(`${siteUrl}scroll`)
  await expect(page.getByTestId('web-pane')).toHaveAttribute('data-mode', 'side')
  await expect(page.getByTestId('web-pane')).not.toHaveAttribute('data-motion')
  await page.getByTestId('web-pane').evaluate(async (node) => { await Promise.all(node.getAnimations().map((animation) => animation.finished)) })
  await page.evaluate(async (lane) => {
    const rect = document.querySelector('.web-pane-stage')!.getBoundingClientRect()
    const width = Math.round(rect.width / 8) * 8, height = Math.round(rect.height / 8) * 8
    for (let resize = 0; resize < 8; resize++) {
      await Promise.all([window.engram.agentResize(lane, width - 64, height), window.engram.agentRefresh()])
      await Promise.all([window.engram.agentResize(lane, width, height), window.engram.agentRefresh()])
    }
  }, `bot-${bots[3]!.id}`)
  const sharpWidth = await page.locator('.web-pane-stage').evaluate((node) => Math.max(360, Math.min(1920, Math.round(node.getBoundingClientRect().width / 8) * 8)) * 2)
  try {
    await expect.poll(() => page.getByTestId('web-pane').locator('canvas[data-painted]').evaluate((node) => {
      const canvas = node as HTMLCanvasElement
      const pixel = canvas.getContext('2d')!.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data
      return { format: canvas.dataset.format, width: canvas.width, pixel: Array.from(pixel) }
    }), { timeout: 20000 }).toEqual({ format: 'png', width: sharpWidth, pixel: [240, 40, 40, 255] })
    expect((await page.evaluate(() => window.engram.agentState())).lane).toBe(`bot-${bots[3]!.id}`)
    await page.evaluate((id) => window.engram.agentInput({ kind: 'mouse', type: 'wheel', x: 0.5, y: 0.5, deltaY: 4000, deltaX: 0 }, `bot-${id}`), bots[3]!.id)
    await expect.poll(() => page.getByTestId('web-pane').locator('canvas[data-painted]').evaluate((node, width) => {
      const canvas = node as HTMLCanvasElement
      const pixel = canvas.getContext('2d')!.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data
      return canvas.dataset.format === 'png' && canvas.width === width && pixel[2]! > 180 && pixel[0]! < 60
    }, sharpWidth), { timeout: 20000 }).toBe(true)
  } catch (error) {
    console.log('input lane', JSON.stringify(await page.evaluate(() => window.engram.agentState())))
    const profile = await app.evaluate(({ app }) => app.getPath('userData'))
    console.log('input main log', await readFile(join(profile, 'logs/engram-main.log'), 'utf8').catch(() => 'unavailable'))
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${browserPort}`)
    try {
      const actual = browser.contexts()[0]!.pages().find((entry) => entry.url() === `${siteUrl}scroll`)!
      const cdp = await actual.context().newCDPSession(actual)
      console.log('capture diagnostics', JSON.stringify({ viewport: actual.viewportSize(), metrics: await cdp.send('Page.getLayoutMetrics'), document: await actual.evaluate(() => ({ width: innerWidth, height: innerHeight, y: scrollY, scale: devicePixelRatio, wheels: (window as unknown as { wheels?: number[][] }).wheels, html: document.body.innerHTML })) }))
      const mirror = await page.getByTestId('web-pane').locator('canvas[data-painted]').evaluate((node) => (node as HTMLCanvasElement).toDataURL().split(',')[1]!)
      await test.info().attach('mirrored-page', { body: Buffer.from(mirror, 'base64'), contentType: 'image/png' })
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true })
      await test.info().attach('direct-page', { body: Buffer.from(shot.data, 'base64'), contentType: 'image/png' })
      await cdp.detach()
    } finally { await browser.close() }
    throw error
  }
}
