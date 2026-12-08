import type { BrowserWindow, WebContents } from 'electron'

export interface RoomShell { make(): BrowserWindow; load(win: BrowserWindow, hash: string): Promise<void>; hidden?: boolean }

const rooms = new Map<string, BrowserWindow>()
const focusListeners = new Set<(room: string) => void>()
let shell: RoomShell | undefined

export const setRoomShell = (given: RoomShell): void => { shell = given }
export const onRoomFocus = (listener: (room: string) => void): void => { focusListeners.add(listener) }
export const isRoomWindow = (contents: WebContents): boolean => [...rooms.values()].some(win => !win.isDestroyed() && win.webContents === contents)
export const roomFocused = (room: string): boolean => { const win = rooms.get(room); return !!win && !win.isDestroyed() && win.isFocused() }

export async function openRoom(room: string): Promise<void> {
  const open = rooms.get(room)
  if (open && !open.isDestroyed()) {
    if (shell?.hidden) return
    if (open.isMinimized()) open.restore()
    open.show()
    open.focus()
    return
  }
  if (!shell) return
  const win = shell.make()
  rooms.set(room, win)
  win.on('focus', () => { for (const listener of focusListeners) listener(room) })
  win.on('closed', () => { if (rooms.get(room) === win) rooms.delete(room) })
  try {
    await shell.load(win, `room/${encodeURIComponent(room)}`)
    if (!win.isDestroyed() && !shell.hidden) { win.show(); win.focus() }
  } catch (error) {
    if (!win.isDestroyed()) win.destroy()
    throw error
  }
}

export function closeRoom(room: string): void {
  const win = rooms.get(room)
  rooms.delete(room)
  if (win && !win.isDestroyed()) win.close()
}
