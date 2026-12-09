import type { BrowserWindow, WebContents } from 'electron'

export interface RoomShell { make(): BrowserWindow; load(win: BrowserWindow, hash: string): Promise<void>; hidden?: boolean }

const rooms = new Map<string, BrowserWindow>()
const focusListeners = new Set<(room: string) => void>()
let shell: RoomShell | undefined
const windowListeners = new Set<(rooms: string[]) => void>()
let front: string | undefined
let shown: string | undefined
let mainFront = false

export const setRoomShell = (given: RoomShell): void => { shell = given }
export const onRoomFocus = (listener: (room: string) => void): void => { focusListeners.add(listener) }
export const isRoomWindow = (contents: WebContents): boolean => [...rooms.values()].some(win => !win.isDestroyed() && win.webContents === contents)
export const roomWindows = (): string[] => [...rooms.keys()]
export const onRoomWindows = (listener: (rooms: string[]) => void): void => { windowListeners.add(listener) }
const detached = (room: string): boolean => { const win = rooms.get(room); return !!win && !win.isDestroyed() }
export const roomFocused = (room: string): boolean => front === room && detached(room) || shown === room && (mainFront || !!shell?.hidden)
const toFront = (room: string) => { front = room; for (const listener of focusListeners) listener(room) }
const leave = (room: string) => { if (front === room) front = undefined }
const registered = () => { for (const listener of windowListeners) listener(roomWindows()) }
const register = (room: string, win: BrowserWindow) => { rooms.set(room, win); registered() }
const unregister = (room: string, win: BrowserWindow) => { if (rooms.get(room) !== win) return; rooms.delete(room); leave(room); registered() }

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
  if (shown === room) shown = undefined
  register(room, win)
  win.on('focus', () => toFront(room))
  win.on('blur', () => leave(room))
  win.on('minimize', () => leave(room))
  win.on('closed', () => unregister(room, win))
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
  if (!win) return
  unregister(room, win)
  if (!win.isDestroyed()) win.close()
}
