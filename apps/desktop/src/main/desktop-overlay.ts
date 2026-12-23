import { app, BrowserWindow, screen, type BrowserWindowConstructorOptions, type Rectangle, type WebContents } from 'electron'
import { join } from 'node:path'
import type { DeskHudDto, DesktopControlStatusDto } from '../shared/desktop.js'
import type { EngramEvent } from '../shared/types.js'
import { heldWindow, heldWindows } from './held-window.js'
import { allowNavigation } from './security.js'

const PILL_WIDTH = 480
const PILL_HEIGHT = 80
const FADE_MS = 220
const PILL_TOP_INSET = 56
const POINTER_POLL_MS = 33
const TOPMOST_REASSERT_MS = 5000
const REBUILD_DEBOUNCE_MS = 200
const BOOT_WORD_CSS = '#boot{display:none!important}'

interface Point { x: number; y: number }

const glows = heldWindows<Rectangle, BrowserWindow>()
const pill = heldWindow<BrowserWindow>()
const hud = heldWindow<BrowserWindow>()
let hudNow: DeskHudDto | null = null
let hudArea: Rectangle = { x: 0, y: 0, width: 0, height: 0 }
let hudTimer: ReturnType<typeof setInterval> | null = null
let status: DesktopControlStatusDto = { state: 'idle' }
let shown = false
let hooked = false
let lastPoint: Point | null = null
const ready = new WeakSet<BrowserWindow>()
let pollTimer: ReturnType<typeof setInterval> | null = null
let topTimer: ReturnType<typeof setInterval> | null = null
let rebuildTimer: ReturnType<typeof setTimeout> | null = null
let hideTimer: ReturnType<typeof setTimeout> | undefined

function contains(bounds: Rectangle, point: Point): boolean {
  return point.x >= bounds.x && point.x < bounds.x + bounds.width && point.y >= bounds.y && point.y < bounds.y + bounds.height
}

function statusEvent(): EngramEvent {
  return { type: 'desktop:control', control: status }
}

function glowBounds(win: BrowserWindow): Rectangle | undefined {
  return glows.entries().find(([, one]) => one === win)?.[0]
}

function send(win: BrowserWindow | undefined, event: EngramEvent): void {
  if (!win || win.isDestroyed()) return
  if (event.type === 'desktop:control' && event.control.application) {
    const bounds = glowBounds(win)
    const application = event.control.application
    if (bounds) event = { ...event, control: { ...event.control, application: { ...application, bounds: { ...application.bounds, x: application.bounds.x - bounds.x, y: application.bounds.y - bounds.y } } } }
  }
  win.webContents.send('engram:event', event)
}

function broadcast(event: EngramEvent): void {
  for (const win of glows.values()) send(win, event)
  send(pill.get(), event)
}

function liveWindows(): BrowserWindow[] {
  const top = pill.get()
  return [...glows.values(), ...(top ? [top] : [])]
}

function harden(contents: WebContents): void {
  const deny = (event: { preventDefault: () => void }, url: string): void => {
    if (!allowNavigation(url, process.env['ELECTRON_RENDERER_URL'])) event.preventDefault()
  }
  contents.on('will-navigate', (event, url) => deny(event, url))
  contents.on('will-redirect', (event, url) => deny(event, url))
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
}

function load(win: BrowserWindow, hash: string): void {
  const dev = process.env['ELECTRON_RENDERER_URL']
  const loading = dev ? win.loadURL(`${dev}#${hash}`) : win.loadFile(join(import.meta.dirname, '../renderer/index.html'), { hash })
  void Promise.resolve(loading).catch((error: unknown) => console.error('control overlay failed to load', error))
}

function windowOptions(bounds: Rectangle): BrowserWindowConstructorOptions {
  return {
    ...bounds,
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    roundedCorners: false,
    type: 'toolbar',
    show: false,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webviewTag: false,
      allowRunningInsecureContent: false,
      webSecurity: true,
      backgroundThrottling: false,
    },
  }
}

function fit(win: BrowserWindow): void {
  const bounds = glowBounds(win)
  if (bounds) win.setBounds({ ...bounds, height: Math.max(1, bounds.height - 1) })
}

function reveal(win: BrowserWindow): void {
  if (win.isDestroyed()) return
  if (status.application?.nativeFrame && glowBounds(win)) { win.hide(); return }
  win.showInactive()
  win.setAlwaysOnTop(true, 'screen-saver')
  fit(win)
  const top = pill.get()
  if (top && win !== top && top.isVisible()) top.setAlwaysOnTop(true, 'screen-saver')
}

function createWindow(bounds: Rectangle, hash: string): BrowserWindow {
  const win = new BrowserWindow(windowOptions(bounds))
  harden(win.webContents)
  win.setContentProtection(true)
  win.setAlwaysOnTop(true, 'screen-saver')
  win.setBounds(bounds)
  try {
    if (typeof win.setVisibleOnAllWorkspaces === 'function') win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  } catch (error) {
    console.error('control overlay workspace visibility', error)
  }
  win.webContents.on('dom-ready', () => {
    void Promise.resolve(win.webContents.insertCSS(BOOT_WORD_CSS)).catch((error: unknown) => console.error('control overlay boot word', error))
  })
  win.webContents.on('did-finish-load', () => send(win, win === hud.get() ? { type: 'desktop:hud', hud: hudNow } : statusEvent()))
  win.once('ready-to-show', () => {
    ready.add(win)
    if (shown || win === hud.get()) reveal(win)
  })
  load(win, hash)
  return win
}

function cursorDisplay(): Rectangle {
  const displays = screen.getAllDisplays()
  const cursor = screen.getCursorScreenPoint()
  return displays.find((display) => contains(display.bounds, cursor))?.bounds ?? displays[0]?.bounds ?? { x: 0, y: 0, width: PILL_WIDTH, height: PILL_HEIGHT }
}

function pillBounds(): Rectangle {
  const home = cursorDisplay()
  if (status.application) {
    const bounds = status.application.bounds
    const work = screen.getDisplayMatching(bounds).workArea
    if (status.application.nativeFrame) return { x: work.x + Math.round((work.width - PILL_WIDTH) / 2), y: work.y + 12, width: PILL_WIDTH, height: PILL_HEIGHT }
    return { x: Math.max(work.x, Math.min(work.x + work.width - PILL_WIDTH, bounds.x + Math.round((bounds.width - PILL_WIDTH) / 2))), y: Math.max(work.y + 4, bounds.y - PILL_HEIGHT + 8), width: PILL_WIDTH, height: PILL_HEIGHT }
  }
  return { x: home.x + Math.round((home.width - PILL_WIDTH) / 2), y: home.y + PILL_TOP_INSET, width: PILL_WIDTH, height: PILL_HEIGHT }
}

function placePill(): void {
  pill.get()?.setBounds(pillBounds())
}

function build(): void {
  if (!status.application?.nativeFrame && !glows.values().length) for (const display of screen.getAllDisplays()) {
    const bounds = display.bounds
    const win = createWindow({ ...bounds, height: Math.max(1, bounds.height - 1) }, 'overlay')
    win.setIgnoreMouseEvents(true)
    glows.set(bounds, win)
  }
  if (!pill.get()) pill.set(createWindow(pillBounds(), 'overlay-pill'))
}

function showAll(): void {
  for (const win of liveWindows()) if (ready.has(win)) reveal(win)
}

function stopTimers(): void {
  if (pollTimer) clearInterval(pollTimer)
  if (topTimer) clearInterval(topTimer)
  pollTimer = null
  topTimer = null
}

function sendPointer(point: Point, press?: boolean): void {
  if (status.application) return
  const previous = lastPoint && glows.entries().find(([bounds]) => contains(bounds, lastPoint!))
  lastPoint = point
  const target = glows.entries().find(([bounds]) => contains(bounds, point))
  if (!target) return
  const [bounds, win] = target
  if (previous && previous[1] !== win) send(previous[1], { type: 'desktop:control', control: { state: 'idle' } })
  if (previous && previous[1] !== win) send(previous[1], statusEvent())
  const local = { x: point.x - bounds.x, y: point.y - bounds.y }
  send(win, press === undefined ? { type: 'desktop:pointer', ...local } : { type: 'desktop:pointer', ...local, press })
}

function pollPointer(): void {
  try {
    const point = screen.getCursorScreenPoint()
    if (lastPoint && lastPoint.x === point.x && lastPoint.y === point.y) return
    sendPointer(point)
  } catch (error) {
    console.error('control overlay pointer poll', error)
  }
}

function reassertTopmost(): void {
  try {
    for (const win of liveWindows()) if (win.isVisible()) win.setAlwaysOnTop(true, 'screen-saver')
  } catch (error) {
    console.error('control overlay topmost', error)
  }
}

function startTimers(): void {
  if (!pollTimer) pollTimer = setInterval(pollPointer, POINTER_POLL_MS)
  if (!topTimer) topTimer = setInterval(reassertTopmost, TOPMOST_REASSERT_MS)
}

function destroyAll(): void {
  clearTimeout(hideTimer)
  stopTimers()
  if (rebuildTimer) clearTimeout(rebuildTimer)
  rebuildTimer = null
  for (const win of liveWindows()) win.destroy()
  glows.clear()
  pill.set(undefined)
  lastPoint = null
}

function rebuild(): void {
  rebuildTimer = null
  try {
    destroyAll()
    if (shown) showControlOverlay(status)
  } catch (error) {
    console.error('control overlay rebuild', error)
  }
}

function scheduleRebuild(): void {
  if (rebuildTimer) clearTimeout(rebuildTimer)
  rebuildTimer = setTimeout(rebuild, REBUILD_DEBOUNCE_MS)
}

function hook(): void {
  if (hooked) return
  hooked = true
  screen.on('display-added', scheduleRebuild)
  screen.on('display-removed', scheduleRebuild)
  screen.on('display-metrics-changed', scheduleRebuild)
  app.on('before-quit', destroyAll)
}

export function showControlOverlay(next: DesktopControlStatusDto): void {
  try {
    clearTimeout(hideTimer)
    hook()
    status = next
    shown = true
    build()
    placePill()
    broadcast(statusEvent())
    showAll()
    startTimers()
  } catch (error) {
    console.error('control overlay could not be shown', error)
  }
}

export async function prepareControlOverlay(next: DesktopControlStatusDto): Promise<string> {
  const held = pill.get()
  if (shown && held && ready.has(held) && held.isVisible() && status.state === 'running' && status.lane === next.lane && !status.application === !next.application) {
    const same: DesktopControlStatusDto = { ...next, state: 'running', ...(status.inputActive === undefined ? {} : { inputActive: status.inputActive }) }
    if (JSON.stringify(same) === JSON.stringify(status)) placePill()
    else updateControlOverlay(same)
    return held.getNativeWindowHandle().readBigUInt64LE().toString()
  }
  showControlOverlay({ ...next, state: 'running' })
  const expected = pill.get()
  const deadline = Date.now() + 30000
  while (shown && expected && pill.get() === expected) {
    if (ready.has(expected) && expected.isVisible()) return expected.getNativeWindowHandle().readBigUInt64LE().toString()
    if (Date.now() >= deadline) break
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('The computer control stop overlay is unavailable.')
}

export function updateControlOverlay(next: DesktopControlStatusDto): void {
  try {
    status = next
    if (shown) placePill()
    broadcast(statusEvent())
  } catch (error) {
    console.error('control overlay could not be updated', error)
  }
}

export function hideControlOverlay(): void {
  try {
    shown = false
    status = { state: 'idle' }
    lastPoint = null
    stopTimers()
    broadcast(statusEvent())
    clearTimeout(hideTimer)
    hideTimer = setTimeout(() => {
      if (!shown) for (const win of liveWindows()) win.hide()
    }, FADE_MS)
  } catch (error) {
    console.error('control overlay could not be hidden', error)
  }
}

export function overlayStatus(): DesktopControlStatusDto {
  return shown ? status : { state: 'idle' }
}

export function overlayWindowIds(): number[] {
  try {
    const shownHud = hud.get()
    return [...liveWindows(), ...(shownHud ? [shownHud] : [])].map((win) => win.webContents.id)
  } catch (error) {
    console.error('control overlay ids', error)
    return []
  }
}

export function overlayPointer(point: Point, press?: boolean): void {
  try {
    if (!shown) return
    sendPointer(point, press)
  } catch (error) {
    console.error('control overlay pointer', error)
  }
}

function pollHud(): void {
  try {
    const point = screen.getCursorScreenPoint()
    if (contains(hudArea, point)) send(hud.get(), { type: 'desktop:pointer', x: point.x - hudArea.x, y: point.y - hudArea.y })
  } catch (error) {
    console.error('desk hud pointer poll', error)
  }
}

export function showDeskHud(next: DeskHudDto | null): void {
  try {
    hudNow = next
    if (!next) {
      if (hudTimer) clearInterval(hudTimer)
      hudTimer = null
      hud.get()?.destroy()
      hud.set(undefined)
      return
    }
    let win = hud.get()
    if (!win) {
      hudArea = cursorDisplay()
      win = createWindow(hudArea, 'overlay-hud')
      hud.set(win)
    }
    win.setIgnoreMouseEvents(true, { forward: true })
    send(win, { type: 'desktop:hud', hud: next })
    hudTimer ??= setInterval(pollHud, POINTER_POLL_MS)
  } catch (error) {
    console.error('desk hud could not be shown', error)
  }
}

export function deskHudNow(): DeskHudDto | null {
  return hudNow
}

export function hoverDeskHud(over: boolean): void {
  hud.get()?.setIgnoreMouseEvents(!(over && hudNow?.kind === 'confirm'), { forward: true })
}
