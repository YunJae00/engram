import { expect, it, vi } from 'vitest'
import type { LinkCall, LinkPost } from '../src/shared/friend-link.js'

const page = vi.hoisted(() => ({ calls: [] as LinkCall[], post: (() => undefined) as (post: LinkPost) => void, waits: false }))
vi.mock('electron', () => {
  let posted: (event: { sender: { id: number } }, post: LinkPost) => void = () => undefined
  const webContents = {
    id: 7,
    send: (_channel: string, call: LinkCall) => {
      page.calls.push(call)
      if ('id' in call && call.op === 'again') queueMicrotask(() => posted({ sender: { id: 7 } }, { id: call.id, result: { handle: page.calls.length, waits: page.waits } }))
    },
    setWebRTCUDPPortRange: () => undefined, setWindowOpenHandler: () => undefined, on: () => undefined,
  }
  page.post = post => posted({ sender: { id: 7 } }, post)
  return {
    app: { isPackaged: true },
    session: { fromPartition: () => ({ setPermissionRequestHandler: () => undefined, setPermissionCheckHandler: () => undefined }) },
    ipcMain: { on: (_name: string, listener: typeof posted) => { posted = listener }, removeListener: () => undefined },
    BrowserWindow: class { webContents = webContents; isDestroyed() { return false } on() { return this } async loadFile() {} async loadURL() {} },
  }
})
const { friendWindowTransport } = await import('../src/main/friend-window.js')

const agains = () => page.calls.filter(call => 'id' in call && call.op === 'again')
const closes = () => page.calls.filter(call => !('id' in call) && call.op === 'close')

it('the side that waits on a reconnect keeps one listener open until the friend dials in, however often it is asked to reach them, and the side that dials never falls back to waiting', async () => {
  const transport = friendWindowTransport(() => true), arrived: string[] = []
  transport.incoming(channel => arrived.push(channel.remote))
  const saved = JSON.stringify({ a: '10.1.2.3', f: 'peer-key' })
  page.waits = true
  for (let n = 0; n < 4; n++) expect(await transport.again(saved)).toBe('unreachable')
  expect(agains()).toHaveLength(1)
  expect(closes()).toHaveLength(0)
  page.post({ event: 'open', handle: 1, binding: 'b', remote: '10.1.2.3', peer: 'peer-key' })
  await vi.waitFor(() => expect(arrived).toEqual(['10.1.2.3']))
  page.waits = false
  vi.useFakeTimers()
  const dialled = transport.again(saved)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(await dialled).toBe('unreachable')
  vi.useRealTimers()
  expect(agains()).toHaveLength(2)
  expect(closes()).toHaveLength(1)
  const again = transport.again(saved)
  await vi.waitFor(() => expect(agains()).toHaveLength(3))
  page.post({ event: 'open', handle: page.calls.length, binding: 'b', remote: '10.1.2.3', peer: 'peer-key' })
  expect((await again as { remote: string }).remote).toBe('10.1.2.3')
})

it('a waiting listener the page drops is made again on the next reach instead of blocking it', async () => {
  const transport = friendWindowTransport(() => true)
  const saved = JSON.stringify({ a: '10.1.2.4', f: 'other-key' })
  page.waits = true
  const before = agains().length
  await transport.again(saved)
  const handle = page.calls.length
  page.post({ event: 'closed', handle })
  await new Promise(done => setImmediate(done))
  await transport.again(saved)
  expect(agains().length - before).toBe(2)
})
