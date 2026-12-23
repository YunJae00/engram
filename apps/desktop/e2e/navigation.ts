import { expect, type ElectronApplication, type FileChooser, type Locator, type Page } from '@playwright/test'
import { createBot, vaultPaths, type Bot } from 'core'
import { spawnSync, type ChildProcess } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { listWindow, roomWindow } from './room-window.mjs'

export async function openSettings(app: ElectronApplication): Promise<Page> {
  const list = await listWindow(app)
  await list.getByTestId('list-settings').click()
  await expect(list.getByTestId('settings-view')).toBeVisible()
  return list
}

export function killAppTree(child: Pick<ChildProcess, 'pid' | 'kill'>): void {
  if (process.platform === 'win32' && child.pid !== undefined) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 10000, windowsHide: true })
  child.kill('SIGKILL')
}

export async function closeTestApp(app: ElectronApplication | undefined): Promise<void> {
  if (!app) return
  let timer: ReturnType<typeof setTimeout> | undefined
  const child = app.process()
  const closePipes = () => { child.stdin?.destroy(); child.stdout?.destroy(); child.stderr?.destroy() }
  if (child.exitCode !== null || child.signalCode !== null) closePipes()
  else child.once('exit', closePipes)
  try {
    const closing = app.close()
    void app.evaluate(({ app }) => { app.quit() }).catch(() => undefined)
    await Promise.race([closing, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('The test app did not shut down within 45 seconds.')), 45000)
    })])
  } catch (error) {
    killAppTree(child)
    throw error
  } finally { clearTimeout(timer) }
}

export async function expandPreview(page: Page | Locator): Promise<void> {
  const card = page.getByTestId('preview-card'), chip = page.getByTestId('work-chip')
  await expect(card.or(chip)).toBeVisible()
  await card.or(chip).evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  if (await chip.isVisible()) await chip.click()
  await expect(card).toBeVisible()
}

export async function seedBot(app: ElectronApplication, name: string): Promise<Bot> {
  await listWindow(app)
  const bot = await createBot(vaultPaths(await app.evaluate(() => process.env['ENGRAM_VAULT']!)), { name })
  await sendEngramEvent(app, { type: 'bots:changed' })
  return bot
}

export async function seededRoom(app: ElectronApplication, name: string): Promise<Page> {
  return roomWindow(app, (await seedBot(app, name)).id)
}

export async function windowSize(app: ElectronApplication, page: Page, width: number, height: number): Promise<void> {
  const size = await app.evaluate(({ BrowserWindow }, [url, w, h]) => {
    const win = BrowserWindow.getAllWindows().find(one => one.webContents.getURL() === url)!
    win.setMinimumSize(Math.min(600, w), Math.min(600, h))
    win.setContentSize(w, h)
    const zoom = win.webContents.getZoomFactor()
    return win.getContentSize().map(side => Math.round(side / zoom))
  }, [page.url(), width, height] as const)
  await page.waitForFunction(([w, h]) => window.innerWidth === w && window.innerHeight === h, size)
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
}

export async function settleAnimations(target: Page | Locator): Promise<void> {
  const settle = async (node: Element | void) => {
    const moving = () => (node ? node.getAnimations({ subtree: true }) : document.getAnimations()).filter(one => one.playState === 'running' && Number.isFinite(Number(one.effect?.getComputedTiming().endTime)))
    while (moving().length) await new Promise(done => requestAnimationFrame(done))
  }
  await ('page' in target ? target.evaluate(settle) : target.evaluate(settle))
}

export const near = (now: number[], then: number[]): boolean => now.length === then.length && now.every((value, index) => Math.abs(value - then[index]!) <= 1)

export async function steadily(page: Page, read: () => Promise<number[]>): Promise<number[]> {
  for (let last = await read(); ; ) {
    await settleAnimations(page)
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
    const now = await read()
    if (near(now, last)) return now
    last = now
  }
}

export async function turnsDrawn(thread: Locator): Promise<void> {
  await expect.poll(() => thread.evaluate(node => {
    const view = node.getBoundingClientRect()
    return [...node.querySelectorAll('.bubble-turn > *')].filter(one => {
      const box = one.getBoundingClientRect()
      return box.height > 0 && box.bottom > view.top && box.top < view.bottom && !one.checkVisibility({ contentVisibilityAuto: true })
    }).map(one => (one.textContent ?? '').trim().slice(0, 40))
  }), { message: 'every turn in view is drawn' }).toEqual([])
}

export async function scrollThread(thread: Locator, at: 'top' | 'middle' | 'bottom'): Promise<void> {
  await thread.evaluate((node, share) => { node.scrollTop = (node.scrollHeight - node.clientHeight) * share }, { top: 0, middle: 0.5, bottom: 1 }[at])
  await steadily(thread.page(), () => thread.evaluate(node => [node.scrollTop, node.scrollHeight]))
  await turnsDrawn(thread)
}

export async function threadAtFoot(thread: Locator): Promise<void> {
  await steadily(thread.page(), () => thread.evaluate(node => [node.scrollHeight, node.clientHeight]))
  await expect.poll(() => thread.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThan(1)
}

export async function windowPng(app: ElectronApplication, target: Page | Locator, path?: string): Promise<Buffer> {
  const page = 'page' in target ? target.page() : target
  const rect = 'page' in target ? await target.evaluate(node => {
    node.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    const box = node.getBoundingClientRect()
    return { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) }
  }) : undefined
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  const png = Buffer.from(await app.evaluate(async ({ BrowserWindow }, [url, rect]) => {
    const win = BrowserWindow.getAllWindows().find(one => one.webContents.getURL() === url)!
    return (await win.webContents.capturePage(rect, { stayHidden: true, stayAwake: true })).toPNG().toString('base64')
  }, [page.url(), rect] as const), 'base64')
  if (path) await writeFile(path, png)
  return png
}

const choosers = new WeakMap<Page, (chooser: FileChooser) => void>()

export async function chooseFile(page: Page, open: () => Promise<unknown>): Promise<FileChooser> {
  const listening = choosers.has(page)
  const opened = new Promise<FileChooser>(resolve => choosers.set(page, resolve))
  if (!listening) page.on('filechooser', chooser => choosers.get(page)!(chooser))
  await page.evaluate(() => undefined)
  await open()
  return opened
}

export async function sendEngramEvent(app: ElectronApplication, event: Record<string, unknown>): Promise<void> {
  await app.evaluate(({ BrowserWindow }, payload) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', payload)
  }, event)
}

type Box = { left: number, top: number, right: number, bottom: number }

export function roomGaps(room: Box, boxes: Box[]): string[] {
  const grown = boxes.map(box => ({ left: box.left - 0.5, top: box.top - 0.5, right: box.right + 0.5, bottom: box.bottom + 0.5 }))
  const edges = (from: number, to: number, cuts: number[]) => [...new Set([from, to, ...cuts.filter(cut => cut > from && cut < to)])].sort((a, b) => a - b)
  const xs = edges(room.left + 0.5, room.right - 0.5, grown.flatMap(box => [box.left, box.right]))
  const ys = edges(room.top + 0.5, room.bottom - 0.5, grown.flatMap(box => [box.top, box.bottom]))
  const gaps: string[] = []
  xs.slice(1).forEach((right, i) => ys.slice(1).forEach((bottom, j) => {
    const x = (xs[i]! + right) / 2, y = (ys[j]! + bottom) / 2
    if (!grown.some(box => x > box.left && x < box.right && y > box.top && y < box.bottom)) gaps.push(`a gap wider than 1 px is empty at ${Math.round(x - room.left)},${Math.round(y - room.top)} of the ${Math.round(room.right - room.left)}x${Math.round(room.bottom - room.top)} room body`)
  }))
  return gaps
}

export async function expectTiled(page: Page): Promise<void> {
  await expect.poll(async () => {
    await settleAnimations(page.locator('.bots-main'))
    const [room, boxes, problems] = await page.locator('.bots-main').evaluate(async (main) => {
      const room = main.getBoundingClientRect(), problems: string[] = []
      const name = (node: Element) => node.getAttribute('data-testid') ?? node.className
      const shown = [...main.children].filter((node) => {
        const style = getComputedStyle(node)
        return style.display !== 'none' && style.visibility !== 'hidden'
    })
    const flow = shown.filter(node => !/absolute|fixed/.test(getComputedStyle(node).position)).map(node => ({ node, box: node.getBoundingClientRect() }))
    for (const node of shown) {
      const box = node.getBoundingClientRect(), style = getComputedStyle(node)
      if (box.left < room.left - 1 || box.right > room.right + 1 || box.top < room.top - 1 || box.bottom > room.bottom + 1) problems.push(`${name(node)} leaves the room body`)
      if (box.width < Math.max(150, parseFloat(style.minWidth) || 0) - 1 || box.height < Math.max(150, parseFloat(style.minHeight) || 0) - 1) problems.push(`${name(node)} is ${Math.round(box.width)}x${Math.round(box.height)}, under its minimum size`)
    }
    flow.forEach((one, at) => flow.slice(at + 1).forEach((other) => {
      const wide = Math.min(one.box.right, other.box.right) - Math.max(one.box.left, other.box.left), tall = Math.min(one.box.bottom, other.box.bottom) - Math.max(one.box.top, other.box.top)
      if (wide > 1 && tall > 1) problems.push(`${name(one.node)} overlaps ${name(other.node)}`)
    }))
    const box = ({ left, top, right, bottom }: DOMRect) => ({ left, top, right, bottom })
    return [box(room), flow.map(one => box(one.box)), problems] as const
    })
    return [...problems, ...roomGaps(room, boxes)]
  }).toEqual([])
}

export async function expectChatClear(page: Page): Promise<void> {
  await expect.poll(() => page.locator('.bots-write').evaluate((write) => {
    const box = write.getBoundingClientRect()
    return [0.02, 0.5, 0.98].every(share => write.contains(document.elementFromPoint(box.left + box.width * share, box.top + box.height / 2)))
  })).toBe(true)
}

export async function avatarArt(avatar: Locator): Promise<string> {
  const art = avatar.locator('[data-art]')
  await expect(art).toHaveCount(1)
  await expect(art).toBeVisible()
  await expect(avatar.locator('svg:not([data-art] svg), img:not([data-art]), canvas')).toHaveCount(0)
  await expect.poll(() => art.evaluate(node => node instanceof HTMLImageElement ? node.complete && node.naturalWidth > 0 : node instanceof HTMLSpanElement && [...node.querySelectorAll('svg')].every(svg => svg.getBBox().width > 0))).toBe(true)
  return art.evaluate(node => node.outerHTML.replace(/\s+/g, ' ').trim())
}

export async function characterArt(avatar: Locator): Promise<string> {
  const art = await avatarArt(avatar)
  await expect(avatar).toHaveAttribute('data-face', 'character')
  expect(art).toMatch(/^<span class="avatar-body" /)
  return art
}
