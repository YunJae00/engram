import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const starts = vi.hoisted(() => ({ count: 0 }))

vi.mock('../src/main/process-client.js', () => ({
  ProcessClient: class extends EventEmitter {
    stdin = new PassThrough()
    stdout = new PassThrough()
    stderr = new PassThrough()
    exitCode: number | null = null
    kill = vi.fn()
    constructor() {
      super()
      starts.count++
      this.stdin.on('finish', () => { this.exitCode = 1; this.emit('exit', 1) })
      setImmediate(() => { this.exitCode = 1; this.emit('exit', 1) })
    }
  },
}))

const platform = process.platform
beforeEach(() => { vi.resetModules(); starts.count = 0; Object.defineProperty(process, 'platform', { value: 'win32' }) })
afterEach(() => { Object.defineProperty(process, 'platform', { value: platform }) })

function ownerWindow(): BrowserWindow {
  const handle = Buffer.alloc(8)
  handle.writeBigUInt64LE(7n)
  return Object.assign(new EventEmitter(), { isDestroyed: () => false, getNativeWindowHandle: () => handle }) as unknown as BrowserWindow
}

it('a host file that is not on disk turns the embedded browser off before any page is asked for', async () => {
  const native = await import('../src/main/native-browser.js')
  expect(native.nativeBrowserEnabled()).toBe(true)
  native.setNativeBrowserOwner(ownerWindow(), { executable: `${process.execPath}.absent`, profile: '/nowhere' })
  expect(native.nativeBrowserEnabled()).toBe(false)
  expect(native.nativeBrowserBuilt()).toBe(true)
  expect(starts.count).toBe(0)
})

it('a host that exits while starting is given up for the session, so the next page opens in an installed browser', async () => {
  const native = await import('../src/main/native-browser.js')
  native.setNativeBrowserOwner(ownerWindow(), { executable: process.execPath, profile: '/nowhere' })
  expect(native.nativeBrowserEnabled()).toBe(true)
  await expect(native.openNativeBrowser()).rejects.toThrow('Embedded browser exited')
  expect(starts.count).toBe(1)
  expect(native.nativeBrowserEnabled()).toBe(false)
  expect(native.nativeBrowserRunning()).toBe(false)
})

it('a start asked for before any window exists says so and leaves the embedded browser on', async () => {
  const native = await import('../src/main/native-browser.js')
  await expect(native.openNativeBrowser()).rejects.toThrow('Open the main window')
  expect(native.nativeBrowserEnabled()).toBe(true)
})
