import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { changeRooms, newRoom } from 'core'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { peerWorld } from './peer-world.js'
import { listWindow, roomWindow, shownRoom } from './room-window.mjs'
import { sendEngramEvent, windowPng, windowSize } from './navigation.js'

const SHOTS = fileURLToPath(new URL('../../../tmp/factory/sessions/parity/shots/impl/', import.meta.url))
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'

let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close(); app = undefined })

interface Box { x: number; y: number; width: number; height: number }

async function buttonArea(app: ElectronApplication, page: Page): Promise<Box> {
  if (process.platform === 'darwin') {
    const at = await app.evaluate(({ BrowserWindow }, url) => BrowserWindow.getAllWindows().find(one => one.webContents.getURL() === url)!.getWindowButtonPosition(), page.url())
    return { x: 0, y: 0, width: at!.x + 60, height: at!.y + 16 }
  }
  const free = await page.evaluate(() => {
    const overlay = (navigator as Navigator & { windowControlsOverlay?: { visible: boolean; getTitlebarAreaRect(): DOMRect } }).windowControlsOverlay
    if (!overlay?.visible) return null
    const rect = overlay.getTitlebarAreaRect()
    return { right: rect.x + rect.width, height: rect.height, width: innerWidth }
  })
  expect(free, 'the window draws its own title bar, so the overlay rectangle is readable').not.toBeNull()
  return { x: free!.right, y: 0, width: free!.width - free!.right, height: free!.height }
}

const heads = (page: Page): Promise<(Box & { id: string })[]> => page.locator('.list-head button, .list-head .list-search, .room-head button, .room-head .room-chip, .room-head .bot-name, [data-testid="work-chip"]').evaluateAll(nodes => nodes.filter(node => node.getClientRects().length).map(node => {
  const box = node.getBoundingClientRect()
  return { id: node.getAttribute('data-testid') ?? node.className, x: box.x, y: box.y, width: box.width, height: box.height }
}))
const overlaps = (a: Box, b: Box): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

test('search with + to its right is the top row of the list, my face and name sit at its foot left of settings and open my profile, the lead row carries the star, and Cmd or Ctrl+K, +1 to 9 and Alt+arrows reach search and rooms', async () => {
  const world = await peerWorld('e2e-list-top', ['미르', '가람'], {})
  app = await world.launch()
  const page = await listWindow(app)
  await windowSize(app, page, 1040, 720)
  const me = page.getByTestId('list-me')
  await expect(page.locator('.list-head').getByTestId('list-search')).toBeVisible()
  await expect(page.locator('.list-head').getByTestId('list-plus')).toBeVisible()
  await expect(page.locator('.list-foot button')).toHaveCount(2)
  await expect(page.locator('.list-foot').getByTestId('list-me')).toBeVisible()
  const [search, plus, face, gear, rowsBox] = await Promise.all([page.locator('.list-head .list-search').boundingBox(), page.getByTestId('list-plus').boundingBox(), me.boundingBox(), page.getByTestId('list-settings').boundingBox(), page.locator('.list-panel').boundingBox()])
  expect(Math.abs((search!.y + search!.height / 2) - (plus!.y + plus!.height / 2))).toBeLessThanOrEqual(1)
  expect(search!.height).toBe(plus!.height)
  expect(search!.x + search!.width).toBeLessThan(plus!.x)
  expect(search!.y + search!.height).toBeLessThanOrEqual(rowsBox!.y)
  expect(face!.y).toBeGreaterThanOrEqual(rowsBox!.y)
  expect(Math.abs((face!.y + face!.height / 2) - (gear!.y + gear!.height / 2))).toBeLessThanOrEqual(1)
  expect(face!.x + face!.width).toBeLessThan(gear!.x)
  const rows = await page.locator('.list-row').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-testid')!.slice('list-row-'.length)))
  expect(rows.slice(1)).toEqual([world.bots['미르']!.id, world.bots['가람']!.id])
  await expect(page.getByTestId('list-primary')).toHaveCount(1)
  await expect(page.getByTestId(`list-row-${rows[0]}`).getByTestId('list-primary')).toHaveAttribute('aria-label', '대표 봇')
  await me.click()
  await expect(page.getByTestId('my-sheet')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('my-sheet')).toHaveCount(0)
  await mkdir(SHOTS, { recursive: true })
  await writeFile(`${SHOTS}B6-1-list-top.png`, await windowPng(app, page))

  await page.keyboard.press(`${MOD}+K`)
  await expect(page.getByTestId('list-search')).toBeFocused()
  await page.keyboard.press('Escape')
  const shown = () => page.locator('.list-row-main[aria-current]').evaluate(node => node.closest('.list-row')!.getAttribute('data-testid'))
  await page.keyboard.press(`${MOD}+3`)
  await shownRoom(page, world.bots['가람']!.id)
  await expect.poll(shown).toBe(`list-row-${world.bots['가람']!.id}`)
  await page.keyboard.press('Alt+ArrowUp')
  await expect.poll(shown).toBe(`list-row-${world.bots['미르']!.id}`)
  await page.keyboard.press('Alt+ArrowUp')
  await expect.poll(shown).toBe(`list-row-${rows[0]}`)
  await page.keyboard.press('Alt+ArrowDown')
  await expect.poll(shown).toBe(`list-row-${world.bots['미르']!.id}`)
  await page.keyboard.press(`${MOD}+9`)
  await expect.poll(shown).toBe(`list-row-${world.bots['미르']!.id}`)
})

test('no control in the head rows sits under the window buttons, wide, at the narrowest wide width, or with the list alone', async () => {
  const world = await peerWorld('e2e-list-inset', ['미르'], {})
  app = await world.launch()
  const page = await listWindow(app)
  for (const [width, shot] of [[1040, 'B6-2-win-head-wide'], [560, ''], [480, 'B6-3-win-head-narrow']] as const) {
    await windowSize(app, page, width, 640)
    await expect(page.getByTestId('main-room')).toHaveCount(width < 560 ? 0 : 1)
    if (width >= 560) await expect(page.locator('.room-head .avatar')).toBeVisible()
    const area = await buttonArea(app, page), shown = await heads(page)
    expect(shown.map(one => one.id)).toContain('list-plus')
    if (width >= 560) expect(shown.length).toBeGreaterThan(2)
    expect(shown.filter(one => overlaps(one, area)).map(one => one.id), `${width}px`).toEqual([])
    if (process.platform !== 'darwin') expect(area.height, `${width}px`).toBe(await page.locator('.list-tools').evaluate(node => node.getBoundingClientRect().height))
    if (width === 1040) expect(await page.getByTestId('room-head').evaluate(head => {
      const box = head.getBoundingClientRect(), title = head.querySelector('.room-chip')!.getBoundingClientRect()
      return Math.abs(title.x + title.width / 2 - box.x - box.width / 2)
    })).toBeLessThanOrEqual(1)
    if (shot) await writeFile(`${SHOTS}${shot}.png`, await windowPng(app, page))
  }
})

const LONG = '아주 긴 이름을 가진 분기 보고서 담당 봇'

async function captionLayout(page: Page): Promise<void> {
  if (process.platform === 'darwin') await page.evaluate(() => { delete document.documentElement.dataset['platform'] })
}

async function headFaults(page: Page): Promise<string[]> {
  return page.getByTestId('room-head').evaluate(head => {
    const overlay = (navigator as Navigator & { windowControlsOverlay?: { visible: boolean; getTitlebarAreaRect(): DOMRect } }).windowControlsOverlay
    const caption = overlay?.visible ? overlay.getTitlebarAreaRect().right : innerWidth - 140
    const room = head.getBoundingClientRect(), chip = head.querySelector('.work-chip')?.getBoundingClientRect(), faults: string[] = []
    const title = head.querySelector('.room-chip, .bot-name, .bot-name-edit')!.getBoundingClientRect()
    if (title.width < 60) faults.push(`title only ${title.width} wide`)
    if (chip && chip.width < 38) faults.push(`screen button only ${chip.width} wide`)
    for (const node of head.querySelectorAll('.room-chip, .bot-name, .bot-name-edit, .bot-name-field, .member-face, .work-chip')) {
      const box = node.getBoundingClientRect()
      if (box.left < room.left) faults.push(`${node.className} leaves the room by ${room.left - box.left}`)
      if (box.right > caption) faults.push(`${node.className} is ${box.right - caption} under the window buttons`)
      if (chip && !node.matches('.work-chip') && box.right > chip.left) faults.push(`${node.className} is ${box.right - chip.left} under the screen button`)
    }
    const off = title.x + title.width / 2 - room.x - room.width / 2
    if (!chip && (room.width - title.width) / 2 >= room.right - caption + 16 && Math.abs(off) > 1) faults.push(`title off centre by ${off}`)
    return faults
  })
}

test('the room title, the member faces and the screen button stay clear of the window buttons and of each other at every width, list width and window', async () => {
  test.setTimeout(240_000)
  const world = await peerWorld('e2e-head-clear', [LONG, '새 봇', '가람', '나린', '다솜', '라온'], {})
  const ids = Object.values(world.bots).map(bot => bot.id)
  const made = await changeRooms(world.paths, (rooms, bots) => { const room = newRoom(ids, bots); rooms.push(room); return room.id })
  if (!made.ok) throw new Error(made.reason)
  const cases = [[LONG, 'long name'], ['새 봇', 'name field'], ['가람', 'short name']].map(([name, label]) => ({ id: world.bots[name!]!.id, label })).concat({ id: made.value, label: 'group' })
  app = await world.launch(undefined, { ENGRAM_ENGINE: 'none' })
  const page = await listWindow(app)
  await captionLayout(page)
  const faults: string[] = []
  const data = await app.evaluate(({ nativeImage }) => nativeImage.createFromBuffer(Buffer.alloc(64 * 40 * 4, 0x80), { width: 64, height: 40 }).toDataURL())
  const show = (id: string) => sendEngramEvent(app!, { type: 'desktop:preview', frames: [{ id: `bot-${id}:window:Sheets`, lane: `bot-${id}`, title: 'Sheets', at: Date.now(), captureState: 'ready', current: false, data }] })
  const check = async (at: Page, label: string) => { faults.push(...(await headFaults(at)).map(fault => `${label}: ${fault}`)) }
  for (const { id, label } of cases) {
    await windowSize(app, page, 1040, 640)
    await page.getByTestId(`list-row-${id}`).locator('.list-row-main').click()
    const pane = await shownRoom(page, id)
    for (const chip of [false, true]) {
      if (chip) await show(id)
      await expect(pane.getByTestId('work-chip'), label).toHaveCount(chip ? 1 : 0)
      for (const key of ['Home', 'End']) {
        await windowSize(app, page, 1040, 640)
        await page.locator('.main-shell > .pane-grip').press(key)
        for (const width of [1040, 860, 700, 600, 560]) {
          await windowSize(app, page, width, 640)
          await check(page, `${label}, list ${key}, ${width}${chip ? ' screen' : ''}`)
        }
      }
    }
    const own = await roomWindow(app, id)
    await captionLayout(own)
    for (const chip of [false, true]) {
      if (chip) await show(id)
      await expect(own.getByTestId('work-chip'), label).toHaveCount(chip ? 1 : 0)
      for (const width of [720, 420, 340]) {
        await windowSize(app, own, width, 640)
        await check(own, `${label}, own window, ${width}${chip ? ' screen' : ''}`)
      }
    }
    await own.close()
  }
  expect(faults).toEqual([])
})
