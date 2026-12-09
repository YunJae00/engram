import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { closeTestApp, sendEngramEvent, windowPng } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'
import { appendBotTurn, initVault, type Bot } from 'core'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
let app: ElectronApplication
let list: Page
let bots: Bot[]

test.beforeAll(async () => {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'e2e-split-view-vault-'))
  const paths = await initVault(vault, { git: false })
  const at = new Date().toISOString()
  app = await electron.launch({
    args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
    env: {
      ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: await mkdtemp(join(TMP, 'e2e-split-view-userdata-')),
      ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1',
    },
  })
  list = await listWindow(app, 60_000)
  await expect(list.getByTestId('list-window')).toBeVisible({ timeout: 60_000 })
  bots = await list.evaluate(async () => [await window.engram.botCreate({ name: 'test', purpose: '' }), await window.engram.botCreate({ name: '새 코멧', purpose: '' })]) as Bot[]
  for (const bot of bots) {
    for (let turn = 1; turn <= 3; turn++) {
      await appendBotTurn(paths, bot.id, { role: 'user', text: `${bot.name} question ${turn}`, at })
      await appendBotTurn(paths, bot.id, { role: 'assistant', text: `${bot.name} answer ${turn}: a short reply that reads like a normal chat turn.`, at })
    }
  }
})

test.afterAll(async () => { await closeTestApp(app) })

async function emit(events: Record<string, unknown>[]): Promise<void> {
  for (const event of events) await sendEngramEvent(app, event)
}

async function shot(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(400)
  await test.info().attach(name, { body: await windowPng(app, page), contentType: 'image/png' })
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await Promise.all(document.getAnimations().filter((animation) => Number.isFinite(animation.effect?.getComputedTiming().endTime)).map((animation) => animation.finished.catch(() => undefined)))
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
}

type Geometry = { cover: { w: number; h: number }; dark: string[]; card: { inside: boolean; overlaps: boolean } | null }

function geometry(page: Page): Promise<Geometry> {
  return page.locator('[data-testid="room-view"] .bots-chat').evaluate((chat) => {
    const body = chat.getBoundingClientRect()
    const thread = chat.querySelector('[data-testid=bots-thread]')!.getBoundingClientRect()
    const write = chat.querySelector('.bots-write')!.getBoundingClientRect()
    const top = Math.min(thread.top, write.top), bottom = Math.max(thread.bottom, write.bottom)
    const left = Math.min(thread.left, write.left), right = Math.max(thread.right, write.right)
    const probe = document.createElement('div')
    probe.style.background = 'var(--canvas-bg)'
    chat.append(probe)
    const canvasBg = getComputedStyle(probe).backgroundColor
    probe.remove()
    const dark: string[] = []
    for (const node of chat.querySelectorAll<HTMLElement>('*')) {
      const box = node.getBoundingClientRect()
      if (box.width * box.height <= body.width * body.height * 0.25) continue
      const style = getComputedStyle(node)
      if (style.visibility !== 'visible' || style.display === 'none' || Number(style.opacity) === 0) continue
      const rgba = style.backgroundColor.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0, 0]
      const opaque = (rgba[3] ?? 1) > 0.9
      const nearBlack = rgba[0]! + rgba[1]! + rgba[2]! < 60
      if (!opaque || (!nearBlack && style.backgroundColor !== canvasBg)) continue
      const painted = node.querySelector('canvas[data-painted], img, .bubble-msg, button, textarea')
      if (!painted) dark.push(`${node.className} ${Math.round(box.width)}x${Math.round(box.height)} ${style.backgroundColor}`)
    }
    const deck = chat.parentElement!.querySelector('[data-testid=work-panel]')?.getBoundingClientRect()
    const hits = (a: DOMRect, b: DOMRect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
    return {
      cover: { w: (right - left) / body.width, h: (bottom - top) / body.height },
      dark,
      card: deck ? {
        inside: deck.left >= body.right - 0.5 && deck.right <= innerWidth + 0.5 && deck.top >= 0 && deck.bottom <= innerHeight + 0.5,
        overlaps: [...chat.querySelectorAll('[data-testid=bots-thread] .bubble-msg')].map((node) => node.getBoundingClientRect())
          .filter((box) => box.bottom > thread.top && box.top < thread.bottom).some((box) => hits(deck, box)) || hits(deck, write),
      } : null,
    }
  })
}

async function expectFullChat(index: number, view: { width: number; height: number; theme?: string }, card?: () => Record<string, unknown>): Promise<Page> {
  const withCard = !!card
  const page = await roomWindow(app, bots[index]!.id)
  await page.setViewportSize({ width: view.width, height: view.height })
  if (view.theme) await page.evaluate((theme) => document.documentElement.setAttribute('data-theme', theme), view.theme)
  for (const id of ['app-sidebar', 'topbar', 'mission-control']) await expect(page.getByTestId(id)).toHaveCount(0)
  await expect(page.locator('.bots-chat')).toHaveCount(1)
  await expect(page.getByTestId('bots-input')).toHaveCount(1)
  await expect(page.getByTestId('bots-thread')).toHaveAttribute('data-room', bots[index]!.id)
  await expect(page.getByTestId('bots-thread').locator('.bubble-msg', { hasText: `${bots[index]!.name} answer 3` })).toBeVisible()
  await expect(page.getByTestId('bots-input')).toBeEditable()
  if (card) await emit([card()])
  if (withCard) await expect(page.getByTestId('preview-card').locator('canvas[data-painted], img').first()).toBeVisible({ timeout: 20_000 })
  else await expect(page.getByTestId('preview-card')).toHaveCount(0)
  await settle(page)
  const result = await geometry(page)
  const report = JSON.stringify(result)
  expect(result.cover.h, report).toBeGreaterThanOrEqual(0.85)
  expect(result.cover.w, report).toBeGreaterThanOrEqual(0.85)
  expect(result.dark, report).toEqual([])
  if (!withCard) { expect(result.card, report).toBeNull(); return page }
  expect(result.card, report).not.toBeNull()
  expect(result.card!.inside, report).toBe(true)
  expect(result.card!.overlaps, report).toBe(false)
  return page
}

test('two running chats each fill their own room window with conversation, not black space, and no split-view control exists', async () => {
  for (const count of [1, 2, 4]) await expect(list.getByTestId(`mission-layout-${count}`)).toHaveCount(0)
  await expect(list.getByTestId('mission-control')).toHaveCount(0)
  const lanes = bots.map((bot) => `bot-${bot.id}`)
  const size = { width: 640, height: 400 }
  const normal = { width: 1440, height: 900 }
  const frame = await app.evaluate(({ nativeImage }, size) => {
    const pixels = Buffer.alloc(size.width * size.height * 4)
    for (let i = 0; i < pixels.length; i += 4) pixels.set(i < pixels.length / 3 ? [72, 40, 24, 255] : [252, 250, 248, 255], i)
    return nativeImage.createFromBuffer(pixels, size).toDataURL()
  }, size)
  const appFrame = () => ({ type: 'desktop:preview', frames: [{ id: `${lanes[0]}:window:1`, lane: lanes[0], title: 'Split page', at: Date.now(), captureState: 'ready', current: true, data: frame }] })
  await emit(lanes.map((lane) => ({ type: 'bot:working', channel: lane, working: true })))

  for (const theme of ['dark', 'light']) {
    await expectFullChat(0, { ...normal, theme }, appFrame)
    await shot(await expectFullChat(1, { ...normal, theme }), `single-view-${theme}`)
  }

  const second = await expectFullChat(1, normal)
  await emit([appFrame()])
  await expect(second.getByTestId('preview-card')).toHaveCount(0)
  await expectFullChat(0, normal, appFrame)

  await expect(second.getByTestId('mission-browser-dialog')).toHaveCount(0)
  const wide = { width: 2600, height: 1400 }
  await expectFullChat(0, wide, appFrame)
  await shot(await expectFullChat(1, wide), 'single-view-wide')
  expect(app.windows().filter((win) => win.url().includes('#room/'))).toHaveLength(2)
})
