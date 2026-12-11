import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { BrowserWindow } from 'electron'
import { expect, it, vi } from 'vitest'

const launched = vi.hoisted(() => [] as string[][])

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/nowhere' },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  screen: { getDisplayMatching: () => ({ scaleFactor: 1 }) },
}))
vi.mock('node:fs', async (load) => ({ ...await load<typeof import('node:fs')>(), existsSync: () => true }))
vi.mock('../src/main/agent-browser.js', () => ({ lanePage: () => undefined, laneTab: () => undefined }))
vi.mock('../src/main/process-client.js', () => ({
  ProcessClient: class extends EventEmitter {
    stdin = new PassThrough()
    stdout = new PassThrough()
    stderr = new PassThrough()
    exitCode: number | null = null
    kill = vi.fn()
    constructor(_executable: string, args: string[]) {
      super()
      launched.push(args)
      this.stdin.on('finish', () => { this.exitCode = 0; this.emit('exit', 0) })
      setImmediate(() => this.stdout.write('{"type":"ready"}\n'))
    }
  },
}))
vi.mock('playwright-core', () => {
  const context = { on: vi.fn(), pages: () => [] }
  return { chromium: { connectOverCDP: async () => ({ contexts: () => [context], once: vi.fn(), close: async () => undefined }) } }
})

let handles = 0
function fakeWindow(): BrowserWindow & { close(): void } {
  const win = new EventEmitter()
  const handle = Buffer.alloc(8)
  handle.writeBigUInt64LE(BigInt(++handles))
  let destroyed = false
  return Object.assign(win, {
    isDestroyed: () => destroyed,
    isVisible: () => true,
    isMinimized: () => false,
    isFocused: () => false,
    getContentSize: () => [800, 600],
    getBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }),
    getNativeWindowHandle: () => handle,
    webContents: Object.assign(new EventEmitter(), { getZoomFactor: () => 1 }),
    close: () => { destroyed = true; win.emit('closed') },
  }) as unknown as BrowserWindow & { close(): void }
}

it('a closed room that owned the embedded browser hands it to a live window, so the main window can still launch it', async () => {
  const { attachNativeLayout } = await import('../src/main/native-layout.js')
  const { openNativeBrowser, closeNativeBrowser } = await import('../src/main/native-browser.js')
  const main = fakeWindow(), room = fakeWindow(), other = fakeWindow()
  attachNativeLayout(main)
  attachNativeLayout(room)
  attachNativeLayout(other)
  const { ipcMain } = await import('electron')
  const layout = vi.mocked(ipcMain.handle).mock.calls.find(([channel]) => channel === 'native:layout')![1]
  await layout({ sender: room.webContents, senderFrame: undefined } as never, [{ lane: 'a', x: 0, y: 0, width: 100, height: 100 }])
  room.close()
  await expect(openNativeBrowser()).resolves.toBeDefined()
  expect(launched.at(-1)?.[0]).toBe('1')
  await closeNativeBrowser()

  main.close()
  await expect(openNativeBrowser()).resolves.toBeDefined()
  expect(launched.at(-1)?.[0]).toBe('3')
  await closeNativeBrowser()

  other.close()
  await expect(openNativeBrowser()).rejects.toThrow('Open the main window')
})
