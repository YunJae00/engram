import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { appendBotTurn, createBot, initVault, resetBotsToV2 } from 'core'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, windowSize } from './navigation.js'
import { roomWindow } from './room-window.mjs'

const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
type Frame = { id: string; lane: string; title: string; at: number; captureState: 'ready'; current: false; data: string }
type Sample = { same: boolean; filled: boolean; covers: boolean; front: string }

async function frame(app: ElectronApplication, lane: string, id: string, width: number, height: number): Promise<Frame> {
  const data = await app.evaluate(({ nativeImage }, size) => nativeImage.createFromBuffer(Buffer.alloc(size.width * size.height * 4, 0x80), size).toDataURL(), { width, height })
  return { id: `${lane}:window:${id}`, lane, title: id, at: Date.now(), captureState: 'ready', current: false, data }
}

async function push(app: ElectronApplication, frames: Frame[]) {
  await app.evaluate(({ BrowserWindow, ipcMain }, frames) => {
    ipcMain.removeHandler('desktop:previews')
    ipcMain.handle('desktop:previews', (_event, lane: string) => frames.filter(frame => frame.lane === lane))
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', { type: 'desktop:preview', frames })
  }, frames)
}

const startSampler = (page: Page) => page.evaluate(() => {
  const tagged = document.querySelector('[data-testid=work-panel]')
  const samples: Sample[] = []
  const box = (node: Element | null) => node?.getBoundingClientRect()
  const sample = () => {
    const panel = document.querySelector('[data-testid=work-panel]'), stage = panel?.querySelector('.preview-card-stage')
    const img = stage?.querySelector('img'), composer = box(document.querySelector('.bots-write')), rect = box(panel ?? null)
    samples.push({
      same: panel === tagged,
      filled: !stage || !!(img?.complete && img.naturalWidth > 0) || !!stage.querySelector('canvas[data-painted], .preview-card-held'),
      covers: !!rect && !!composer && Math.min(rect.right, composer.right) - Math.max(rect.left, composer.left) > 1 && Math.min(rect.bottom, composer.bottom) - Math.max(rect.top, composer.top) > 1,
      front: panel?.querySelector('[role=tab][aria-selected=true]')?.getAttribute('data-frame') ?? '',
    })
    if ((window as unknown as { sampling?: boolean }).sampling) requestAnimationFrame(sample)
  }
  Object.assign(window, { sampling: true, samples })
  requestAnimationFrame(sample)
})

const stopSampler = async (page: Page): Promise<Sample[]> => {
  await page.waitForTimeout(700)
  await page.waitForFunction(() => (window as unknown as { samples: unknown[] }).samples.length > 10)
  return page.evaluate(() => { const state = window as unknown as { sampling: boolean; samples: Sample[] }; state.sampling = false; return state.samples })
}

const stageRatio = (page: Page) => page.evaluate(() => { const one = document.querySelector('.preview-card-stage')?.getBoundingClientRect(); return one ? one.width / one.height : 0 })
const settle = (page: Page) => page.evaluate(() => Promise.all(document.getAnimations().filter(one => one.effect?.getComputedTiming().iterations !== Infinity).map(one => one.finished.catch(() => undefined))))

function expectClear(samples: Sample[], step: string) {
  expect(samples.length, `${step}: frames were sampled`).toBeGreaterThan(10)
  expect(samples.filter(one => one.covers), `${step}: the panel never covers the composer`).toEqual([])
  expect(samples.filter(one => !one.filled), `${step}: the stage is never blank`).toEqual([])
  expect(samples.every(one => one.same), `${step}: the panel is the same element throughout`).toBe(true)
}

test('the work panel takes a new frame size, a second window and a tab change without a blank stage, a remount or covering the composer', async () => {
  test.setTimeout(180_000)
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'live-card-organic-'))
  const userData = await mkdtemp(join(TMP, 'live-card-organic-user-'))
  const paths = await initVault(vault, { git: false })
  await resetBotsToV2(paths)
  const bot = await createBot(paths, { name: 'Alpha', purpose: '' })
  for (let index = 0; index < 12; index++) await appendBotTurn(paths, bot.id, { role: index % 2 ? 'assistant' : 'user', text: `${index + 1}. A line of the conversation that stays readable.`, at: new Date(Date.now() - (12 - index) * 60_000).toISOString() })
  const app = await electron.launch({
    args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
    env: { ...process.env, ENGRAM_VAULT: paths.root, ENGRAM_USERDATA: userData, ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1' },
  })
  try {
    const page = await roomWindow(app, bot.id, 60_000)
    await windowSize(app, page, 1280, 800)
    await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([1280, 800])
    await expect(page.getByTestId('bots-thread')).toHaveAttribute('data-room', bot.id)
    const lane = `bot-${bot.id}`
    const app1 = `${lane}:window:app1`, app2 = `${lane}:window:app2`
    const chatWidth = () => page.evaluate(() => document.querySelector('.bots-chat')!.getBoundingClientRect().width)
    const bare = await chatWidth()

    const portrait = await frame(app, lane, 'app1', 600, 800)
    await push(app, [portrait])
    await expect(page.getByTestId('work-panel')).toBeVisible({ timeout: 20_000 })
    await expect.poll(() => stageRatio(page)).toBeCloseTo(0.75, 1)
    await settle(page)
    expect(bare - await chatWidth(), 'the chat column gives the panel its 360px').toBe(360)

    await startSampler(page)
    const landscape = { ...await frame(app, lane, 'app1', 800, 600), at: portrait.at }
    await push(app, [landscape])
    const resized = await stopSampler(page)
    expect(Math.abs(await stageRatio(page) / (4 / 3) - 1)).toBeLessThan(0.02)
    expectClear(resized, 'resize')

    await startSampler(page)
    const second = { ...await frame(app, lane, 'app2', 420, 760), at: portrait.at + 1000 }
    await push(app, [landscape, second])
    const added = await stopSampler(page)
    await expect(page.locator('[data-testid=work-panel] [role=tab]')).toHaveCount(2)
    expect(added.at(-1)!.front, 'the newer window comes to the front').toBe(app2)
    expectClear(added, 'second window')

    await startSampler(page)
    await page.locator(`[data-testid=work-panel] [role=tab][data-frame="${app1}"]`).click()
    const picked = await stopSampler(page)
    expect(picked.at(-1)!.front).toBe(app1)
    expect(Math.abs(await stageRatio(page) / (4 / 3) - 1)).toBeLessThan(0.02)
    expectClear(picked, 'tab change')

    await push(app, [])
    await expect(page.getByTestId('work-panel')).toHaveCount(0)
    await expect.poll(chatWidth).toBe(bare)
  } finally {
    await closeTestApp(app)
    await rm(vault, { recursive: true, force: true })
    await rm(userData, { recursive: true, force: true })
  }
})
