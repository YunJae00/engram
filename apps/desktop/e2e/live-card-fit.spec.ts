import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { appendBotTurn, createBot, initVault, resetBotsToV2, type Bot } from 'core'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, windowSize } from './navigation.js'
import { listWindow, roomWindow } from './room-window.mjs'

const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const LONG = 'The agent opened the report, compared the quarterly numbers with last year, and wrote down where the totals drift. It then checked each source link, noted which pages were behind a login, and listed what still needs a person to confirm before anything is sent. '
type Box = { left: number; top: number; right: number; bottom: number }
type Frame = { id: string; lane: string; title: string; at: number; captureState: 'ready'; current: false; data: string }

async function launch(name: string) {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, `live-card-fit-${name}-`))
  const userData = await mkdtemp(join(TMP, `live-card-fit-${name}-user-`))
  const paths = await initVault(vault, { git: false })
  await resetBotsToV2(paths)
  const bots: Bot[] = []
  for (const bot of ['Alpha', 'Bravo', 'Charlie', 'Delta']) bots.push(await createBot(paths, { name: bot, purpose: '' }))
  const start = Date.now() - 3_600_000
  for (const bot of bots) {
    for (let index = 0; index < 30; index++) {
      const role = index % 2 ? 'assistant' : 'user'
      const text = index % 4 < 2 ? `${index + 1}. ${LONG}${LONG}` : `${index + 1}. Short ${role} line.`
      await appendBotTurn(paths, bot.id, { role, text, at: new Date(start + index * 60_000).toISOString() })
    }
  }
  const app = await electron.launch({
    args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
    env: { ...process.env, ENGRAM_VAULT: paths.root, ENGRAM_USERDATA: userData, ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1' },
  })
  await listWindow(app, 60_000)
  const close = async () => {
    await closeTestApp(app)
    await rm(vault, { recursive: true, force: true })
    await rm(userData, { recursive: true, force: true })
  }
  return { app, bots, close }
}


async function frame(app: ElectronApplication, lane: string, width: number, height: number): Promise<Frame> {
  const data = await app.evaluate(({ nativeImage }, size) => nativeImage.createFromBuffer(Buffer.alloc(size.width * size.height * 4, 0x80), size).toDataURL(), { width, height })
  return { id: `${lane}:window:w${width}x${height}`, lane, title: `w${width}x${height}`, at: Date.now(), captureState: 'ready', current: false, data }
}

async function push(app: ElectronApplication, frames: Frame[]) {
  await app.evaluate(({ BrowserWindow, ipcMain }, frames) => {
    ipcMain.removeHandler('desktop:previews')
    ipcMain.handle('desktop:previews', (_event, lane: string) => frames.filter(frame => frame.lane === lane))
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', { type: 'desktop:preview', frames })
  }, frames)
}

async function show(app: ElectronApplication, bot: Bot, width: number): Promise<Page> {
  const page = await roomWindow(app, bot.id, 60_000)
  await windowSize(app, page, width, 800)
  await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([width, 800])
  for (const count of [1, 2, 4]) await expect(page.getByTestId(`mission-layout-${count}`)).toHaveCount(0)
  await expect(page.getByTestId('bots-thread')).toHaveAttribute('data-room', bot.id)
  await expect(page.locator('.bots-chat')).toHaveCount(1)
  return page
}

const settle = (page: Page) => page.evaluate(async () => {
  await Promise.all(document.getAnimations().filter(one => one.effect?.getComputedTiming().iterations !== Infinity).map(one => one.finished.catch(() => undefined)))
  await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
})

const scene = (page: Page) => page.evaluate(() => {
  const rect = (node: Element): Box => { const one = node.getBoundingClientRect(); return { left: one.left, top: one.top, right: one.right, bottom: one.bottom } }
  const visible = (node: Element) => { const box = node.getBoundingClientRect(); return getComputedStyle(node).visibility !== 'hidden' && box.width > 0 && box.height > 0 }
  const panel = document.querySelector('[data-testid=work-panel]')
  return {
    mode: panel?.getAttribute('data-mode') ?? null,
    panel: panel ? rect(panel) : null,
    chip: !!document.querySelector('[data-testid=work-chip]'),
    chat: rect(document.querySelector('.bots-chat')!),
    composer: rect(document.querySelector('.bots-write')!),
    bubbles: [...document.querySelectorAll('.bubble-msg')].filter(visible).map(node => ({ text: (node.textContent ?? '').trim().slice(0, 30), box: rect(node) })),
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }
})

const overlaps = (a: Box, b: Box) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1

test('the work panel docks beside the chat and never covers a bubble or the composer; below 980px it is a chip until opened', async () => {
  test.setTimeout(240_000)
  const { app, bots, close } = await launch('dock')
  try {
    const bot = bots[0]!
    await push(app, [await frame(app, `bot-${bot.id}`, 1280, 800)])
    for (const width of [1400, 1040, 980, 979, 720, 440]) {
      const page = await show(app, bot, width)
      const docked = width >= 980
      await expect(page.getByTestId(docked ? 'work-panel' : 'work-chip')).toBeVisible({ timeout: 20_000 })
      for (const at of ['top', 'middle', 'bottom'] as const) {
        await page.locator('.bots-thread').evaluate((node, at) => { node.scrollTop = at === 'top' ? 0 : at === 'middle' ? (node.scrollHeight - node.clientHeight) / 2 : node.scrollHeight }, at)
        await settle(page)
        const problems = async () => {
          const view = await scene(page), issues: string[] = [], marker = `WORK-PANEL ${width} ${at}`
          if (view.overflow > 0) issues.push(`${marker}: the window scrolls sideways by ${view.overflow}px`)
          if (!view.bubbles.length) issues.push(`${marker}: no bubble in view`)
          if (docked) {
            if (view.mode !== 'docked' || !view.panel) return [...issues, `${marker}: the panel is not docked (${view.mode})`]
            if (view.chip) issues.push(`${marker}: the chip shows beside the docked panel`)
            if (view.panel.left < view.chat.right - 1) issues.push(`${marker}: the panel starts at ${view.panel.left}, inside the chat column that ends at ${view.chat.right}`)
            if (overlaps(view.panel, view.composer)) issues.push(`${marker}: the panel covers the composer`)
            for (const bubble of view.bubbles) if (overlaps(bubble.box, view.panel)) issues.push(`${marker}: "${bubble.text}" ${JSON.stringify(bubble.box)} is under the panel ${JSON.stringify(view.panel)}`)
          } else {
            if (view.panel) issues.push(`${marker}: a panel shows before the chip is pressed`)
            if (!view.chip) issues.push(`${marker}: no chip`)
          }
          return issues
        }
        await expect.poll(problems, { message: `WORK-PANEL ${width} ${at}`, timeout: 5_000 }).toEqual([])
      }
      if (!docked) {
        await page.getByTestId('work-chip').click()
        await expect(page.getByTestId('work-panel')).toHaveAttribute('data-mode', 'sheet')
        await expect(page.getByTestId('work-chip')).toHaveCount(0)
        await expect.poll(async () => (await scene(page)).overflow).toBe(0)
        await page.getByTestId('work-panel-close').click()
        await expect(page.getByTestId('work-panel')).toHaveCount(0)
        await expect(page.getByTestId('work-chip')).toBeVisible()
        await page.getByTestId('work-chip').click()
        await page.getByTestId('work-panel-close').click()
      }
    }
  } finally {
    await close()
  }
})

test('each frame in the panel keeps its window aspect with no letterbox, docked and as a sheet', async () => {
  test.setTimeout(300_000)
  const { app, bots, close } = await launch('aspect')
  try {
    const bot = bots[0]!, lane = `bot-${bot.id}`
    const sizes: Array<[number, number]> = [[600, 800], [800, 600], [420, 760], [1280, 800]]
    const frames: Frame[] = []
    for (const [width, height] of sizes) frames.push(await frame(app, lane, width, height))
    await push(app, frames)
    const measure = (page: Page) => page.evaluate(() => {
      const panel = document.querySelector('[data-testid=work-panel]'), stage = panel?.querySelector('.preview-card-stage'), img = stage?.querySelector('img')
      if (!panel || !stage || !img) return undefined
      const rect = (node: Element) => { const one = node.getBoundingClientRect(); return { left: one.left, top: one.top, width: one.width, height: one.height } }
      return { natural: [img.naturalWidth, img.naturalHeight], panel: rect(panel), stage: rect(stage), img: rect(img), window: [innerWidth, innerHeight] }
    })
    const near = (x: { left: number; top: number; width: number; height: number }, y: typeof x) => Math.max(Math.abs(x.left - y.left), Math.abs(x.top - y.top), Math.abs(x.width - y.width), Math.abs(x.height - y.height)) <= 2
    for (const width of [1280, 720]) {
      const page = await show(app, bot, width)
      if (width < 980) await page.getByTestId('work-chip').click()
      await expect(page.getByTestId('work-panel')).toBeVisible({ timeout: 20_000 })
      await expect(page.locator('[data-testid=work-panel] [role=tab]')).toHaveCount(sizes.length)
      for (const [w, h] of sizes) {
        await page.locator(`[data-testid=work-panel] [role=tab][data-frame="${lane}:window:w${w}x${h}"]`).click()
        await expect.poll(async () => (await measure(page))?.natural, { timeout: 10_000 }).toEqual([w, h])
        await settle(page)
        const marker = `WORK-PANEL-ASPECT ${width} w${w}x${h}`
        const problems = async () => {
          const box = await measure(page)
          if (!box) return [`${marker}: frame missing`]
          const issues: string[] = []
          const ratio = box.stage.width / box.stage.height / (w / h)
          if (Math.abs(ratio - 1) > 0.02) issues.push(`${marker}: stage ${Math.round(box.stage.width)}x${Math.round(box.stage.height)} is off the frame ratio by ${Math.round((ratio - 1) * 100)}%`)
          if (!near(box.img, box.stage)) issues.push(`${marker}: image box ${JSON.stringify(box.img)} differs from stage ${JSON.stringify(box.stage)}`)
          if (box.stage.left < box.panel.left || box.stage.left + box.stage.width > box.panel.left + box.panel.width + 1) issues.push(`${marker}: the stage leaves the panel`)
          if (box.stage.height > box.window[1]! * 0.7 + 1) issues.push(`${marker}: stage ${Math.round(box.stage.height)}px is taller than 70% of the window`)
          return issues
        }
        await expect.poll(problems, { message: marker, timeout: 5_000 }).toEqual([])
      }
    }
  } finally {
    await close()
  }
})
