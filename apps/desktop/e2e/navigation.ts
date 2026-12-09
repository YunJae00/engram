import { expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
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
  if (await chip.isVisible()) await chip.click()
  await expect(card).toBeVisible()
}

export async function createBotFromPlus(app: ElectronApplication, name: string): Promise<Page> {
  const list = await listWindow(app)
  const id = await list.evaluate(async one => (await window.engram.botCreate({ name: one })).id, name)
  return roomWindow(app, id)
}

export async function windowSize(app: ElectronApplication, page: Page, width: number, height: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, [url, w, h]) => {
    const win = BrowserWindow.getAllWindows().find(one => one.webContents.getURL() === url)!
    win.setMinimumSize(Math.min(600, w), Math.min(600, h))
    win.setContentSize(w, h)
  }, [page.url(), width, height] as const)
}

export async function windowPng(app: ElectronApplication, page: Page): Promise<Buffer> {
  const png = await app.evaluate(async ({ BrowserWindow }, url) => {
    const win = BrowserWindow.getAllWindows().find(one => one.webContents.getURL() === url)!
    return (await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64')
  }, page.url())
  return Buffer.from(png, 'base64')
}

export async function sendEngramEvent(app: ElectronApplication, event: Record<string, unknown>): Promise<void> {
  await app.evaluate(({ BrowserWindow }, payload) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('engram:event', payload)
  }, event)
}
