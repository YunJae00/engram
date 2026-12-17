import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { peerWorld } from './peer-world.js'
import { listWindow, shownRoom } from './room-window.mjs'
import { windowPng, windowSize } from './navigation.js'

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

const heads = (page: Page): Promise<(Box & { id: string })[]> => page.locator('.list-head button, .room-head button, .room-head .room-chip, .room-head .bot-name, [data-testid="work-chip"]').evaluateAll(nodes => nodes.filter(node => node.getClientRects().length).map(node => {
  const box = node.getBoundingClientRect()
  return { id: node.getAttribute('data-testid') ?? node.className, x: box.x, y: box.y, width: box.width, height: box.height }
}))
const overlaps = (a: Box, b: Box): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

test('my face and name sit at the top of the list and open my profile, the lead row carries the star, and Cmd or Ctrl+K, +1 to 9 and Alt+arrows reach search and rooms', async () => {
  const world = await peerWorld('e2e-list-top', ['미르', '가람'], {})
  app = await world.launch()
  const page = await listWindow(app)
  await windowSize(app, page, 1040, 720)
  const me = page.getByTestId('list-me')
  await expect(page.locator('.list-head').getByTestId('list-me')).toBeVisible()
  await expect(page.locator('.list-foot button')).toHaveCount(1)
  await expect(page.locator('.list-foot').getByTestId('list-settings')).toBeVisible()
  const [face, search] = [await me.boundingBox(), await page.getByTestId('list-search').boundingBox()]
  expect(face!.y + face!.height).toBeLessThanOrEqual(search!.y)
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
    if (shot) await writeFile(`${SHOTS}${shot}.png`, await windowPng(app, page))
  }
})
