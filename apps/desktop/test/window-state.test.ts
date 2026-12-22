import { expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
const area = vi.hoisted(() => ({ x: 0, y: 0, width: 1920, height: 1080 }))
const reads = vi.hoisted(() => [] as string[])
vi.mock('electron', () => ({ app: { getPath: () => '/user-data' }, screen: {
  getPrimaryDisplay: () => ({ workArea: area }),
  getAllDisplays: () => [{ workArea: area }],
} }))
vi.mock('core', async importOriginal => ({
  ...await importOriginal<typeof import('core')>(),
  readJsonFile: (path: string, read: (value: unknown) => unknown) => { reads.push(path); return read({ bounds: { x: 1, y: 2, width: 400, height: 700 } }) },
  writeJsonFile: async () => undefined,
}))
import { keepWindowState, loadWindowState, MAIN_SIZE, placeWindow, ROOM_SIZE } from '../src/main/window-state.js'

it('the main window starts 1040 by 720 and centred, a room window 440 by 680, and an explicitly saved size and maximization are preserved', () => {
  expect(MAIN_SIZE).toEqual({ width: 1040, height: 720 })
  expect(ROOM_SIZE).toEqual({ width: 440, height: 680 })
  const win = { setBounds: vi.fn(), maximize: vi.fn() }
  placeWindow(win as unknown as BrowserWindow, {})
  expect(win.setBounds).toHaveBeenLastCalledWith({ x: 440, y: 180, width: 1040, height: 720 })
  expect(win.maximize).not.toHaveBeenCalled()
  const bounds = { x: 100, y: 80, width: 500, height: 800 }
  placeWindow(win as unknown as BrowserWindow, { bounds, maximized: true })
  expect(win.setBounds).toHaveBeenLastCalledWith(bounds)
  expect(win.maximize).toHaveBeenCalledOnce()
  placeWindow(win as unknown as BrowserWindow, { bounds: { x: 5000, y: 5000, width: 380, height: 640 } })
  expect(win.setBounds).toHaveBeenLastCalledWith({ x: 440, y: 180, width: 1040, height: 720 })
})

it('a small work area shrinks the window to fit it, with no ratio and no new minimum size', () => {
  Object.assign(area, { x: -900, y: 40, width: 900, height: 600 })
  const win = { setBounds: vi.fn(), setMinimumSize: vi.fn(), maximize: vi.fn() }
  try {
    placeWindow(win as unknown as BrowserWindow, {})
    expect(win.setBounds).toHaveBeenCalledWith({ x: -900, y: 40, width: 900, height: 600 })
    expect(win.setMinimumSize).not.toHaveBeenCalled()
  } finally {
    Object.assign(area, { x: 0, y: 0, width: 1920, height: 1080 })
  }
})

it('the main window and the room windows each read their own saved size, and the narrow size of the old list window is not carried over', async () => {
  expect(await loadWindowState('main-window')).toEqual({ bounds: { x: 1, y: 2, width: 400, height: 700 } })
  expect(reads.at(-1)).toMatch(/[\\/]user-data[\\/]main-window\.json$/)
  await loadWindowState('room-window')
  expect(reads.at(-1)).toMatch(/[\\/]user-data[\\/]room-window\.json$/)
  expect(reads.join()).not.toContain('list-window.json')
})

it('a resized room window hands its size on, so the next room opens at that size', async () => {
  vi.useFakeTimers()
  try {
    const events: Record<string, () => void> = {}, kept: unknown[] = []
    const win = { on: (name: string, run: () => void) => { events[name] = run }, isDestroyed: () => false, getNormalBounds: () => ({ x: 9, y: 9, width: 520, height: 760 }), isMaximized: () => false }
    keepWindowState(win as unknown as BrowserWindow, 'room-window', state => kept.push(state.bounds))
    events['resize']!()
    await vi.advanceTimersByTimeAsync(600)
    expect(kept).toEqual([{ x: 9, y: 9, width: 520, height: 760 }])
  } finally {
    vi.useRealTimers()
  }
})
