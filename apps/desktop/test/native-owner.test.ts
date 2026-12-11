import { expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'

const fake = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => unknown>(), place: vi.fn(async () => {}), owner: vi.fn(), page: { url: () => 'https://example.com/', isClosed: () => false, context: () => ({ newCDPSession: async () => ({ send: async () => ({ data: 'frame' }), detach: async () => {} }) }) } }))
vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '' }, ipcMain: { handle: (name: string, handler: (...args: unknown[]) => unknown) => fake.handlers.set(name, handler), on: vi.fn() }, screen: { getDisplayMatching: () => ({ scaleFactor: 1 }) } }))
vi.mock('../src/main/agent-browser.js', () => ({ lanePage: () => fake.page, laneTab: () => undefined }))
vi.mock('../src/main/native-browser.js', () => ({ focusNativeOwner: vi.fn(), isNativePage: () => true, nativeBrowserEnabled: () => true, nativeTarget: async () => 'page-target', placeNativePages: fake.place, setNativeBrowserOwner: fake.owner }))
import { attachNativeLayout } from '../src/main/native-layout.js'

function roomWindow() {
  const listeners = new Map<string, () => void>()
  const frame = {}
  const contents = { mainFrame: frame, on: (name: string, listener: () => void) => listeners.set(name, listener), getZoomFactor: () => 1 }
  const win = { isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, getContentSize: () => [800, 600], getBounds: () => ({}), webContents: contents, on: (name: string, listener: () => void) => listeners.set(name, listener), once: vi.fn() }
  return { win: win as unknown as BrowserWindow, event: { sender: contents, senderFrame: frame }, fire: (name: string) => listeners.get(name)!() }
}
const layout = (event: unknown, surfaces: unknown) => fake.handlers.get('native:layout')!(event, surfaces)
const surface = [{ lane: 'bot-a', x: 0, y: 0, width: 400, height: 300 }]

it('gives the page to whichever app window lays out a surface, and serves every window a snapshot', async () => {
  const first = roomWindow(), second = roomWindow()
  attachNativeLayout(first.win)
  attachNativeLayout(second.win)
  expect(fake.owner).toHaveBeenCalledTimes(1)
  expect(fake.owner).toHaveBeenLastCalledWith(first.win, expect.anything())

  await expect(fake.handlers.get('native:snapshot')!(second.event, 'bot-a')).resolves.toBe('data:image/jpeg;base64,frame')
  await expect(fake.handlers.get('native:snapshot')!({ ...second.event, senderFrame: {} }, 'bot-a')).resolves.toBeNull()

  await layout(second.event, [])
  expect(fake.place).not.toHaveBeenCalled()

  await layout(second.event, surface)
  expect(fake.owner).toHaveBeenLastCalledWith(second.win, expect.anything())
  expect(fake.place).toHaveBeenLastCalledWith([{ target: 'page-target', x: 0, y: 0, width: 400, height: 300 }], second.win)

  fake.place.mockClear()
  first.fire('did-start-loading')
  expect(fake.place).not.toHaveBeenCalled()
  second.fire('hide')
  expect(fake.place).toHaveBeenCalledWith([])
})
