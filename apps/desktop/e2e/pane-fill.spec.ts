import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { initVault } from 'core'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestApp, expandPreview, expectChatClear, expectTiled, sendEngramEvent, windowPng } from './navigation.js'
import { listWindow, roomWindow, shownRoom } from './room-window.mjs'

const TMP = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const SITE = 'https://almanac.example.com/'
const WIDTHS = [620, 760, 979, 980, 1040, 1400]
const HEIGHTS = [540, 900]
let app: ElectronApplication
let list: Page
let bot: string
let lane: string

type Moved = { what: string; names: string[]; durations: number[]; chat: number[] }

test.beforeAll(async () => {
  await mkdir(TMP, { recursive: true })
  const vault = await mkdtemp(join(TMP, 'e2e-pane-fill-vault-')), userData = await mkdtemp(join(TMP, 'e2e-pane-fill-userdata-'))
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'en', theme: 'light' }))
  await initVault(vault, { git: false })
  app = await electron.launch({
    args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'],
    env: { ...process.env, ENGRAM_VAULT: vault, ENGRAM_USERDATA: userData, ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'none', ENGRAM_HIDDEN: '1', ENGRAM_BROWSER_EXTERNAL: '1' },
  })
  list = await listWindow(app)
  await expect(list.getByTestId('list-window')).toBeVisible()
  bot = await list.evaluate(async () => (await window.engram.botCreate({ name: 'Harbour clerk', purpose: 'Keeps the tide tables' })).id)
  lane = `bot-${bot}`
  await app.evaluate(({ ipcMain }) => {
    const held = globalThis as { asked?: number[][] }
    held.asked = []
    ipcMain.removeHandler('agent:resize')
    ipcMain.handle('agent:resize', (_e, _lane: string, width: number, height: number) => { held.asked!.push([width, height]) })
  })
  await list.getByTestId(`list-row-${bot}`).locator('.list-row-main').click()
  await shownRoom(list, bot)
  await app.evaluate(({ BrowserWindow, ipcMain, nativeImage }, lane) => {
    const size = { width: 640, height: 400 }
    const frames = [{ id: `${lane}:window:ledger`, lane, title: 'Ledger', at: 1, captureState: 'ready', current: false, data: nativeImage.createFromBuffer(Buffer.alloc(size.width * size.height * 4, 0x60), size).toDataURL() }]
    ipcMain.removeHandler('desktop:previews')
    ipcMain.handle('desktop:previews', () => frames)
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', { type: 'desktop:preview', frames })
  }, lane)
})

test.afterAll(async () => { await closeTestApp(app) })

async function pageWork(shown: Page) {
  const size = { width: 1280, height: 720 }
  const data = await app.evaluate(({ nativeImage }, size) => nativeImage.createFromBuffer(Buffer.alloc(size.width * size.height * 4, 0x80), size).toPNG().toString('base64'), size)
  for (const event of [{ type: 'agent:live', on: true, url: SITE, lane }, { type: 'agent:frame', lane, url: SITE, page: 'one', data, ...size }]) await sendEngramEvent(app, event)
  for (const line of ['excel_write: sheet', 'open_page: page']) await sendEngramEvent(app, { type: 'bot:step', channel: lane, line })
  await expandPreview(shown)
}

const roomy = (shown: Page) => shown.locator('.bots-main').evaluate((main) => {
  const box = main.getBoundingClientRect()
  return box.width >= 980 && box.height >= 560
})

async function openPage(shown: Page) {
  await shown.locator(`.work-tab[data-frame^="${lane}:web:"]`).click()
  await shown.getByTestId('work-panel-bigger').click()
  await expect(shown.getByTestId('web-pane')).toBeVisible()
  await expect(shown.getByTestId('work-panel').or(shown.getByTestId('work-chip'))).toHaveCount(0)
}

async function putAway(shown: Page) {
  const pane = shown.getByTestId('web-pane')
  if (await pane.getAttribute('data-mode') === 'side') await shown.getByTestId('web-pane-fold').click()
  else {
    await shown.getByTestId('web-pane-back').click()
    await expect(shown.getByTestId('work-panel')).toHaveCount(0)
  }
  await expect(pane).toHaveCount(0)
  await expectChatClear(shown)
}

async function everyWidth(shown: Page, height: number) {
  const pane = shown.getByTestId('web-pane')
  for (const width of WIDTHS) {
    await shown.setViewportSize({ width, height })
    await expectTiled(shown)
    await pageWork(shown)
    await expectTiled(shown)
    await openPage(shown)
    const beside = await roomy(shown)
    await expect(pane).toHaveAttribute('data-mode', beside ? 'side' : 'full')
    await expectTiled(shown)
    if (beside) {
      await shown.getByTestId('web-pane-expand').click()
      await expect(pane).toHaveAttribute('data-mode', 'full')
      await expectTiled(shown)
      await expect(shown.locator('.web-pane-tools button')).toHaveText(['Show the chat beside the page'])
      await shown.getByTestId('web-pane-back').click()
      await expect(pane).toHaveAttribute('data-mode', 'side')
    } else await expect(shown.locator('.web-pane-tools button')).toHaveText(['Back to the chat'])
    await shown.setViewportSize(beside ? { width: 760, height } : { width: 1700, height: 900 })
    await expect(pane).toHaveAttribute('data-mode', beside ? 'full' : 'side')
    await expectTiled(shown)
    await shown.setViewportSize({ width, height })
    await expect(pane).toHaveAttribute('data-mode', beside ? 'side' : 'full')
    await expectTiled(shown)
    await putAway(shown)
    await expectTiled(shown)
  }
}

const watch = (shown: Page) => shown.evaluate(() => {
  const log: Moved[] = []
  ;(window as unknown as { paneLog: Moved[] }).paneLog = log
  const seen = new Set<string>()
  new MutationObserver(() => {
    for (const node of document.querySelectorAll<HTMLElement>('.web-pane[data-motion], .mirror-last[data-motion]')) {
      const what = node.dataset['motion']!
      if (seen.has(what)) continue
      seen.add(what)
      const all = node.getAnimations()
      const at = all.map(one => one.currentTime)
      const chat = [...new Set(Array.from({ length: 9 }, (_, step) => { for (const one of all) { one.pause(); one.currentTime = Number(one.effect!.getTiming().duration) * step / 8 } return Math.round(document.querySelector('.bots-chat')!.getBoundingClientRect().width) }))]
      all.forEach((one, index) => { one.currentTime = at[index]!; one.play() })
      log.push({ what, names: all.map(one => (one as CSSAnimation).animationName), durations: all.map(one => Number(one.effect!.getTiming().duration)), chat })
    }
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-motion', 'hidden'] })
})
const moved = (shown: Page) => shown.evaluate(() => (window as unknown as { paneLog: Moved[] }).paneLog)
const tabs = (active: 'one' | 'two', loading = false) => sendEngramEvent(app, { type: 'agent:tabs', lane, tabs: [{ id: 'one', url: SITE, title: 'Tide tables', active: active === 'one', loading }, { id: 'two', url: 'https://ferries.example.com/', title: 'Ferry times', active: active === 'two', loading }] })

for (const height of HEIGHTS) test(`in the main window beside the list, ${height}px high, the room body is tiled by its visible parts at every width, with the page closed, as a card, beside the chat and in place of it, and across the width where the two layouts meet`, async () => {
  test.setTimeout(300_000)
  await everyWidth(list, height)
})

test('at the default main window size the opened page takes the whole room body, the page is asked to lay out for that stage, and one control leads back to the chat', async () => {
  await list.setViewportSize({ width: 1040, height: 700 })
  await pageWork(list)
  await app.evaluate(() => { (globalThis as { asked?: number[][] }).asked = [] })
  await openPage(list)
  const pane = list.getByTestId('web-pane')
  await expect(pane).toHaveAttribute('data-mode', 'full')
  await expectTiled(list)
  const sizes = await list.locator('.bots-main').evaluate((main) => {
    const stage = main.querySelector('.web-pane-stage')!.getBoundingClientRect()
    return { room: main.getBoundingClientRect().height, wide: main.getBoundingClientRect().width, pane: main.querySelector('.web-pane')!.getBoundingClientRect().height, stage: [stage.width, stage.height] }
  })
  expect(sizes.wide).toBe(740)
  expect(Math.abs(sizes.pane - sizes.room)).toBeLessThanOrEqual(1)
  await expect.poll(async () => {
    const asked = (await app.evaluate(() => (globalThis as { asked?: number[][] }).asked!)).at(-1)
    return asked ? Math.max(Math.abs(asked[0]! - sizes.stage[0]!), Math.abs(asked[1]! - sizes.stage[1]!)) : Infinity
  }).toBeLessThanOrEqual(8)
  await writeFile(join(TMP, 'pane-fill-1040.png'), await windowPng(app, list))
  await tabs('one', true)
  await expect(list.getByTestId('web-pane-loading')).toBeVisible()
  await expect(list.getByTestId('web-pane-loading')).toHaveCSS('height', '2px')
  await expect(list.locator('.web-pane-stage')).toHaveAttribute('data-loading', 'true')
  await expect(list.locator('.mirror-screen')).toHaveCSS('opacity', '0.6')
  await writeFile(join(TMP, 'pane-fill-loading.png'), await windowPng(app, list))
  await tabs('one')
  await expect(list.getByTestId('web-pane-loading')).toHaveCount(0)
  await expect(list.locator('.mirror-screen')).toHaveCSS('opacity', '1')
  await sendEngramEvent(app, { type: 'agent:tabs', lane, tabs: [] })
  await putAway(list)
})

test('opening, changing tab and closing each play one token-length animation, the chat comes back at the place it was left with the composer focused, and reduced motion plays none', async () => {
  await list.setViewportSize({ width: 1040, height: 700 })
  const slow = await list.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--motion-slow')))
  const thread = list.locator('.bots-thread')
  await thread.evaluate((node) => {
    const filler = document.createElement('div')
    filler.style.cssText = 'height: 2400px; flex: none'
    node.prepend(filler)
    node.scrollTop = 700
  })
  await expect.poll(() => thread.evaluate(node => node.scrollTop)).toBe(700)
  for (const reduced of [false, true]) {
    await list.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' })
    await pageWork(list)
    await tabs('one')
    await watch(list)
    await openPage(list)
    await expect(list.getByTestId('web-pane')).toHaveAttribute('data-mode', 'full')
    await expect(list.locator('.web-pane canvas[data-painted]').first()).toBeVisible()
    await expect(list.getByTestId('web-pane-waiting')).toBeHidden()
    await tabs('two')
    await expect(list.locator('.browser-tab[aria-selected="true"]')).toHaveText('Ferry times')
    const left = list.locator('.mirror-last')
    await expect(left).toBeVisible()
    await list.evaluate(() => new Promise(resolve => setTimeout(resolve, 2 * parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--motion-slow')))))
    await expect(left).toBeVisible()
    expect(await left.evaluate((node: HTMLCanvasElement) => ({ motion: node.dataset['motion'], moving: node.getAnimations().length, opacity: getComputedStyle(node).opacity, wide: node.width }))).toEqual({ moving: 0, opacity: '1', wide: 1280 })
    expect((await moved(list)).map(one => one.what)).toEqual(['enter'])
    await sendEngramEvent(app, { type: 'agent:frame', lane, url: 'https://ferries.example.com/', page: 'two', data: await app.evaluate(({ nativeImage }) => nativeImage.createFromBuffer(Buffer.alloc(1000 * 600 * 4, 0x80), { width: 1000, height: 600 }).toPNG().toString('base64')), width: 1000, height: 600 })
    await expect(left).toBeHidden()
    expect(await list.locator('.mirror-screen canvas[data-painted]').evaluate((node: HTMLCanvasElement) => node.width)).toBe(1000)
    await list.getByTestId('web-pane-back').click()
    await expect(list.getByTestId('web-pane')).toHaveCount(0)
    await expect(list.getByTestId('bots-input')).toBeFocused()
    expect(await thread.evaluate(node => node.scrollTop)).toBe(700)
    const log = await moved(list)
    expect(log.map(one => one.what)).toEqual(['enter', 'tab', 'exit'])
    if (reduced) expect(log.flatMap(one => one.names)).toEqual([])
    else expect(log).toMatchObject([{ what: 'enter', names: ['enter-side'], durations: [slow] }, { what: 'tab', names: ['fade-out'], durations: [slow] }, { what: 'exit', names: ['exit-side'], durations: [slow], chat: [740] }])
    await expect(list.getByTestId('work-panel')).toHaveCount(0)
    await expectChatClear(list)
    await sendEngramEvent(app, { type: 'agent:tabs', lane, tabs: [] })
  }
  await list.emulateMedia({ reducedMotion: 'no-preference' })
  await list.setViewportSize({ width: 1700, height: 900 })
  await pageWork(list)
  await watch(list)
  const card = (await list.locator('.bots-chat').boundingBox())!.width
  await openPage(list)
  await expect(list.getByTestId('web-pane')).toHaveAttribute('data-mode', 'side')
  await expectTiled(list)
  const beside = (await list.locator('.bots-chat').boundingBox())!.width
  expect(beside).toBeLessThan(card)
  await writeFile(join(TMP, 'pane-fill-beside.png'), await windowPng(app, list))
  await list.getByTestId('web-pane-fold').click()
  await expect(list.getByTestId('web-pane')).toHaveCount(0)
  await expectTiled(list)
  expect((await list.locator('.bots-chat').boundingBox())!.width).toBe(card)
  expect(await moved(list)).toEqual([{ what: 'enter', names: ['enter-side'], durations: [slow], chat: [Math.round(beside)] }, { what: 'exit', names: ['exit-side'], durations: [slow], chat: [Math.round(card)] }])
  await thread.evaluate(node => node.firstElementChild!.remove())
})

test('the work panel put away slides out over a chat that already has its room, still showing the page it held, and under reduced motion it is gone at once', async () => {
  await list.setViewportSize({ width: 1700, height: 900 })
  const slow = await list.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--motion-slow'))), panel = list.getByTestId('work-panel')
  for (const reduced of [false, true]) {
    await list.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' })
    await pageWork(list)
    await expect(panel).toHaveAttribute('data-mode', 'docked')
    await list.locator(`.work-tab[data-frame^="${lane}:web:"]`).click()
    await expect(panel.locator('canvas[data-painted]')).toBeVisible()
    await list.evaluate(() => {
      const log: unknown[] = []
      ;(window as unknown as { panelLog: unknown[] }).panelLog = log
      const main = document.querySelector('.bots-main')!
      new MutationObserver(() => {
        const copy = main.querySelector<HTMLElement>(':scope > .work-panel[data-motion="exit"]'), page = copy?.querySelector('canvas')
        if (!copy || log.length) return
        const width = (node: Element) => Math.round(node.getBoundingClientRect().width)
        log.push({ names: copy.getAnimations().map(one => (one as CSSAnimation).animationName), durations: copy.getAnimations().map(one => Number(one.effect!.getTiming().duration)), painted: page!.getContext('2d')!.getImageData(page!.width / 2, page!.height / 2, 1, 1).data[3]! > 0, filled: width(main.querySelector('.bots-chat')!) === width(main), hidden: copy.inert })
      }).observe(main, { childList: true })
    })
    await list.getByTestId('work-panel-close').click()
    await expect(panel).toHaveCount(0)
    await expect(list.getByTestId('work-chip')).toBeVisible()
    await expect(list.locator('.work-panel')).toHaveCount(0)
    expect(await list.evaluate(() => (window as unknown as { panelLog: unknown[] }).panelLog)).toEqual(reduced ? [] : [{ names: ['exit-side'], durations: [slow], painted: true, filled: true, hidden: true }])
    await list.getByTestId('work-chip').click()
    await expect(panel).toBeVisible()
    expect(await list.evaluate(async () => {
      const press = async (id: string) => {
        document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!.click()
        await new Promise(done => setTimeout(done))
        return [...document.querySelectorAll<HTMLElement>('.work-panel')].map(one => one.inert)
      }
      return [await press('work-panel-close'), await press('work-chip')]
    }), 'opened again while it is still leaving, the panel is drawn once').toEqual([reduced ? [] : [true], [false]])
  }
  await list.emulateMedia({ reducedMotion: 'no-preference' })
})

for (const height of HEIGHTS) test(`in a room's own window, ${height}px high, the room body is tiled the same way at every width`, async () => {
  test.setTimeout(300_000)
  await everyWidth(await roomWindow(app, bot), height)
})
