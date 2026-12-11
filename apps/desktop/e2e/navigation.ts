import { expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { createBot, vaultPaths, type Bot } from 'core'
import { writeFile } from 'node:fs/promises'
import { listWindow, roomWindow } from './room-window.mjs'

export async function openSettings(app: ElectronApplication): Promise<Page> {
  const list = await listWindow(app)
  await list.getByTestId('list-settings').click()
  await expect(list.getByTestId('settings-view')).toBeVisible()
  return list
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
    app.process().kill('SIGKILL')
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

export async function windowPng(app: ElectronApplication, target: Page | Locator, path?: string): Promise<Buffer> {
  const page = 'page' in target ? target.page() : target
  const rect = 'page' in target ? await target.evaluate(node => {
    node.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    const box = node.getBoundingClientRect()
    return { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) }
  }) : undefined
  const png = Buffer.from(await app.evaluate(async ({ BrowserWindow }, [url, rect]) => {
    const win = BrowserWindow.getAllWindows().find(one => one.webContents.getURL() === url)!
    return (await win.webContents.capturePage(rect, { stayHidden: true, stayAwake: true })).toPNG().toString('base64')
  }, [page.url(), rect] as const), 'base64')
  if (path) await writeFile(path, png)
  return png
}

export async function sendEngramEvent(app: ElectronApplication, event: Record<string, unknown>): Promise<void> {
  await app.evaluate(({ BrowserWindow }, payload) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', payload)
  }, event)
}

export async function expectTiled(page: Page): Promise<void> {
  await expect.poll(() => page.locator('.bots-main').evaluate(async (main) => {
    await Promise.all(main.getAnimations({ subtree: true }).filter(one => Number.isFinite(Number(one.effect?.getComputedTiming().endTime))).map(one => one.finished.catch(() => undefined)))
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
    const empty = room.width * room.height - flow.reduce((sum, one) => sum + one.box.width * one.box.height, 0)
    if (empty > room.width + room.height) problems.push(`${Math.round(empty)} square px of the ${Math.round(room.width)}x${Math.round(room.height)} room body is empty`)
    return problems
  })).toEqual([])
}

export async function expectChatClear(page: Page): Promise<void> {
  await expect.poll(() => page.locator('.bots-write').evaluate((write) => {
    const box = write.getBoundingClientRect()
    return [0.02, 0.5, 0.98].every(share => write.contains(document.elementFromPoint(box.left + box.width * share, box.top + box.height / 2)))
  })).toBe(true)
}
