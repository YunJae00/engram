import { expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
const area = vi.hoisted(() => ({ x: 0, y: 0, width: 1920, height: 1080 }))
const reads = vi.hoisted(() => [] as string[])
vi.mock('electron', () => ({ app: { getPath: () => '/user-data' }, screen: {
  getPrimaryDisplay: () => ({ workArea: area }),
  getAllDisplays: () => [{ workArea: area }],
} }))
vi.mock('node:fs/promises', () => ({
  readFile: async (path: string) => { reads.push(path); return JSON.stringify({ bounds: { x: 1, y: 2, width: 400, height: 700 } }) },
  writeFile: async () => undefined,
}))
import { LIST_SIZE, loadWindowState, placeWindow } from '../src/main/window-state.js'

it('the list window starts 380 by 640 and centred, but preserves an explicitly saved size and maximization', () => {
  expect(LIST_SIZE).toEqual({ width: 380, height: 640 })
  const win = { setBounds: vi.fn(), maximize: vi.fn() }
  placeWindow(win as unknown as BrowserWindow, {})
  expect(win.setBounds).toHaveBeenLastCalledWith({ x: 770, y: 220, width: 380, height: 640 })
  expect(win.maximize).not.toHaveBeenCalled()
  const bounds = { x: 100, y: 80, width: 500, height: 800 }
  placeWindow(win as unknown as BrowserWindow, { bounds, maximized: true })
  expect(win.setBounds).toHaveBeenLastCalledWith(bounds)
  expect(win.maximize).toHaveBeenCalledOnce()
  placeWindow(win as unknown as BrowserWindow, { bounds: { x: 5000, y: 5000, width: 380, height: 640 } })
  expect(win.setBounds).toHaveBeenLastCalledWith({ x: 770, y: 220, width: 380, height: 640 })
})

it('a short work area keeps the list width and only shortens the window, with no ratio and no new minimum size', () => {
  Object.assign(area, { x: -900, y: 40, width: 900, height: 600 })
  const win = { setBounds: vi.fn(), setMinimumSize: vi.fn(), maximize: vi.fn() }
  try {
    placeWindow(win as unknown as BrowserWindow, {})
    expect(win.setBounds).toHaveBeenCalledWith({ x: -640, y: 40, width: 380, height: 600 })
    expect(win.setMinimumSize).not.toHaveBeenCalled()
  } finally {
    Object.assign(area, { x: 0, y: 0, width: 1920, height: 1080 })
  }
})

it('the saved size is read from list-window.json', async () => {
  expect(await loadWindowState()).toEqual({ bounds: { x: 1, y: 2, width: 400, height: 700 } })
  expect(reads.at(-1)).toMatch(/[\\/]user-data[\\/]list-window\.json$/)
})
