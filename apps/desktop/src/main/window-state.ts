import { app, screen, type BrowserWindow, type Rectangle } from 'electron'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export interface WindowState {
  bounds?: Rectangle
  maximized?: boolean
}

const SAVE_AFTER_MS = 500
export const MAIN_SIZE = { width: 1040, height: 720 }
export const ROOM_SIZE = { width: 440, height: 680 }
export type WindowName = 'main-window' | 'room-window'

function file(name: WindowName): string {
  return join(app.getPath('userData'), `${name}.json`)
}

export async function loadWindowState(name: WindowName): Promise<WindowState> {
  try {
    const parsed = JSON.parse(await readFile(file(name), 'utf8')) as WindowState
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function visible(bounds: Rectangle): boolean {
  return screen.getAllDisplays().some((display) => {
    const area = display.workArea
    return bounds.x < area.x + area.width && bounds.x + bounds.width > area.x && bounds.y < area.y + area.height && bounds.y + bounds.height > area.y
  })
}

export function placeWindow(win: BrowserWindow, state: WindowState): void {
  const remembered = state.bounds && visible(state.bounds) ? state.bounds : null
  if (remembered) win.setBounds(remembered)
  else {
    const area = screen.getPrimaryDisplay().workArea
    const width = Math.min(MAIN_SIZE.width, area.width), height = Math.min(MAIN_SIZE.height, area.height)
    win.setBounds({ x: area.x + Math.round((area.width - width) / 2), y: area.y + Math.round((area.height - height) / 2), width, height })
  }
  if (state.maximized) win.maximize()
}

export function keepWindowState(win: BrowserWindow, name: WindowName, saved: (state: WindowState) => void = () => undefined): void {
  let timer: ReturnType<typeof setTimeout> | null = null
  const save = () => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      if (win.isDestroyed()) return
      const next: WindowState = { bounds: win.getNormalBounds(), maximized: win.isMaximized() }
      saved(next)
      void writeFile(file(name), JSON.stringify(next)).catch(() => undefined)
    }, SAVE_AFTER_MS)
  }
  win.on('resize', save)
  win.on('move', save)
  win.on('maximize', save)
  win.on('unmaximize', save)
}
