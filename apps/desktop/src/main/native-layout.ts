import { app, BrowserWindow, ipcMain, screen } from 'electron'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { NativeSurfaceDto } from '../shared/types.js'
import { lanePage, laneTab } from './agent-browser.js'
import { heldWindow, heldWindows } from './held-window.js'
import { focusNativeOwner, isNativePage, nativeBrowserEnabled, nativeTarget, placeNativePages, setNativeBrowserOwner, type NativeHome } from './native-browser.js'

const windows = heldWindows<BrowserWindow, BrowserWindow>()
const window = heldWindow<BrowserWindow>(handOver)
let home: NativeHome | undefined
let revision = 0
let visible = false
let registered = false
let requestedLayout: unknown = []
let place: typeof placeNativePages = placeNativePages

export async function refreshNativeLayout(): Promise<void> { await layout(requestedLayout).catch(() => undefined) }

export function nativePagesVisible(): boolean { return visible }

export function normalizeNativeSurfaces(value: unknown, width: number, height: number): NativeSurfaceDto[] {
  if (!Array.isArray(value)) return []
  const found = new Map<string, NativeSurfaceDto>()
  for (const item of value.slice(0, 16)) {
    if (!item || typeof item !== 'object') continue
    const rect = item as NativeSurfaceDto
    if (typeof rect.lane !== 'string' || !rect.lane.length || rect.lane.length > 160) continue
    const page = typeof rect.page === 'string' && rect.page.length && rect.page.length <= 160 ? { page: rect.page } : {}
    if (![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) continue
    const x = Math.max(0, rect.x), y = Math.max(0, rect.y)
    const right = Math.min(width, rect.x + rect.width), bottom = Math.min(height, rect.y + rect.height)
    if (right - x < 16 || bottom - y < 16) continue
    if (rect.clip) {
      const clip = rect.clip
      if (![clip.x, clip.y, clip.width, clip.height].every(Number.isFinite) || rect.width > 16000 || rect.height > 16000) continue
      const left = Math.max(x, rect.x + Math.max(0, clip.x)), top = Math.max(y, rect.y + Math.max(0, clip.y))
      const end = Math.min(right, rect.x + clip.x + clip.width), foot = Math.min(bottom, rect.y + clip.y + clip.height)
      if (end - left < 16 || foot - top < 16) continue
      found.set(rect.lane, { lane: rect.lane, ...page, x: rect.x, y: rect.y, width: rect.width, height: rect.height, clip: { x: left - rect.x, y: top - rect.y, width: end - left, height: foot - top } })
    } else found.set(rect.lane, { lane: rect.lane, ...page, x, y, width: right - x, height: bottom - y })
  }
  return [...found.values()].slice(-4)
}

export function surfacePage<T>(rect: Pick<NativeSurfaceDto, 'lane' | 'page'>, named: (lane: string, id: string) => T | undefined, shown: (lane: string) => T | undefined): T | undefined {
  return rect.page ? named(rect.lane, rect.page) : shown(rect.lane)
}

async function layout(requested: unknown): Promise<void> {
  const generation = ++revision
  const win = window.get()
  if (!win || !win.isVisible() || win.isMinimized()) {
    visible = false
    await place([])
    return
  }
  const [width = 0, height = 0] = win.getContentSize()
  const zoom = win.webContents.getZoomFactor()
  const scale = screen.getDisplayMatching(win.getBounds()).scaleFactor * zoom
  const rects = normalizeNativeSurfaces(requested, width / zoom, height / zoom)
  const views = await Promise.all(rects.map(async (rect) => {
    const page = surfacePage(rect, laneTab, lanePage)
    if (!page || !isNativePage(page)) return null
    const target = await nativeTarget(page).catch(() => null)
    if (!target || page.isClosed()) return null
    const clip = rect.clip ? Object.fromEntries(Object.entries(rect.clip).map(([key, value]) => [key, Math.round(value * scale)])) as NonNullable<NativeSurfaceDto['clip']> : undefined
    return { target, x: Math.round(rect.x * scale), y: Math.round(rect.y * scale), width: Math.round(rect.width * scale), height: Math.round(rect.height * scale), ...(clip ? { clip } : {}) }
  }))
  if (generation !== revision) return
  visible = views.some(Boolean)
  await place(views.filter((view): view is NonNullable<typeof view> => view !== null), win)
}

function own(win: BrowserWindow): void {
  window.set(win)
  setNativeBrowserOwner(win, home!)
}

function handOver(closed: BrowserWindow): void {
  visible = false
  requestedLayout = []
  const next = windows.values().find(win => win !== closed)
  if (next) own(next)
  void refreshNativeLayout()
}

const senderOf = (event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): BrowserWindow | undefined =>
  windows.values().find(win => event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame)

export function attachNativeLayout(win: BrowserWindow): void {
  registerNativeLayout()
  windows.set(win, win)
  home = {
    executable: app.isPackaged
      ? join(process.resourcesPath, 'bin', 'browser', 'EngramBrowser.exe')
      : fileURLToPath(new URL('../../native-bin/browser/EngramBrowser.exe', import.meta.url)),
    profile: join(app.getPath('userData'), 'webview2-profile'),
  }
  if (!window.get()) own(win)
  if (process.defaultApp && process.env['ENGRAM_HIDDEN'] === '1') Object.assign(globalThis, { __engramNativePlacer: (next?: typeof placeNativePages) => { place = next ?? placeNativePages } })
  const hide = () => { if (win !== window.get()) return; visible = false; ++revision; void place([]).catch(() => undefined) }
  win.on('hide', hide)
  win.on('minimize', hide)
  win.webContents.on('did-start-loading', hide)
  win.webContents.on('render-process-gone', hide)
}

function registerNativeLayout(): void {
  if (registered) return
  registered = true
  ipcMain.handle('native:enabled', () => nativeBrowserEnabled())
  ipcMain.handle('native:snapshot', async (event, lane: unknown, tab: unknown) => {
    if (!senderOf(event) || typeof lane !== 'string' || lane.length > 160 || (tab !== undefined && (typeof tab !== 'string' || tab.length > 160))) return null
    const shown = () => tab ? laneTab(lane, tab) : lanePage(lane)
    const page = shown()
    if (!page || !isNativePage(page)) return null
    const url = page.url()
    const cdp = await page.context().newCDPSession(page).catch(() => null)
    if (!cdp) return null
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const shot = await Promise.race([cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 85, fromSurface: true, captureBeyondViewport: false }), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Preview timed out')), 3000) })])
      return shown() === page && page.url() === url ? `data:image/jpeg;base64,${shot.data}` : null
    } catch { return null } finally { clearTimeout(timer); await cdp.detach().catch(() => undefined) }
  })
  ipcMain.on('native:focus-shell', event => {
    const win = window.get()
    if (!win || !win.isVisible() || !win.isFocused() || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return
    win.webContents.focus()
    void focusNativeOwner().then(() => { if (!win.isDestroyed() && win.isFocused()) win.webContents.focus() }).catch(() => undefined)
  })
  ipcMain.handle('native:layout', async (event, surfaces: unknown) => {
    const from = senderOf(event)
    if (!from || (from !== window.get() && !(Array.isArray(surfaces) && surfaces.length))) return
    if (from !== window.get()) own(from)
    requestedLayout = surfaces
    await layout(surfaces)
  })
}
