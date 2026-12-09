import type { BrowserWindow, WebContents } from 'electron'

export interface RoomShell { make(): BrowserWindow; load(win: BrowserWindow, hash: string): Promise<void>; hidden?: boolean }

const rooms = new Map<string, BrowserWindow>()
const focusListeners = new Set<(room: string) => void>()
let shell: RoomShell | undefined
const windowListeners = new Set<(room: string, open: boolean) => void>()
let front: string | undefined
let shown: string | undefined
let mainFront = false

export const setRoomShell = (given: RoomShell): void => { shell = given }
export const onRoomFocus = (listener: (room: string) => void): void => { focusListeners.add(listener) }
export const isRoomWindow = (contents: WebContents): boolean => [...rooms.values()].some(win => !win.isDestroyed() && win.webContents === contents)
export const onRoomWindow = (listener: (room: string, open: boolean) => void): void => { windowListeners.add(listener) }
const detached = (room: string): boolean => { const win = rooms.get(room); return !!win && !win.isDestroyed() }
export const roomFocused = (room: string): boolean => front === room && detached(room) || shown === room && (mainFront || !!shell?.hidden)
const toFront = (room: string) => { front = room; for (const listener of focusListeners) listener(room) }
const leave = (room: string) => { if (front === room) front = undefined }
const windowed = (room: string, open: boolean) => { for (const listener of windowListeners) listener(room, open) }

export function showInMain(room: string | null): boolean {
  if (room && detached(room)) { void openRoom(room); return false }
  shown = room ?? undefined
  if (shown && roomFocused(shown)) for (const listener of focusListeners) listener(shown)
  return true
}

export function mainRoomFocus(focused: boolean): void {
  mainFront = focused
  if (focused && shown) for (const listener of focusListeners) listener(shown)
}

export async function openRoom(room: string): Promise<void> {
  const open = rooms.get(room)
  if (open && !open.isDestroyed()) {
    toFront(room)
    if (shell?.hidden) return
    if (open.isMinimized()) open.restore()
    open.show()
    open.focus()
    return
  }
  if (!shell) return
  const win = shell.make()
  rooms.set(room, win)
  if (shown === room) shown = undefined
  windowed(room, true)
  win.on('focus', () => toFront(room))
  win.on('blur', () => leave(room))
  win.on('minimize', () => leave(room))
  win.on('closed', () => { leave(room); if (rooms.get(room) === win) { rooms.delete(room); windowed(room, false) } })
  try {
    await shell.load(win, `room/${encodeURIComponent(room)}`)
    if (!win.isDestroyed()) toFront(room)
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
