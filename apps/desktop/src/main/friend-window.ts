import { app, BrowserWindow, ipcMain, session } from 'electron'
import { join } from 'node:path'
import { channelEnd, type Channel, type Transport } from 'core'
import { heldWindow } from './held-window.js'
import { packWire, unpackWire } from './friend-wire.js'
import { FRIEND_PORTS, type LinkCall, type LinkPost, type LinkRequest, type SavedPeer, type WireOffer } from '../shared/friend-link.js'

export const friendLoopback = (): boolean => !app.isPackaged && process.env['ENGRAM_FRIEND_LOOPBACK'] === '1'
const CALL_MS = 15_000, DIAL_MS = 20_000

const win = heldWindow<BrowserWindow>(() => {
  ipcMain.removeListener('friend-link:post', posted)
  loading = undefined
  for (const handle of [...ends.keys(), ...opened.keys()]) received({ event: 'closed', handle })
})
let loading: Promise<void> | undefined, lastCall = 0
const calls = new Map<number, (post: Extract<LinkPost, { id: number }>) => void>()
const ends = new Map<number, ReturnType<typeof channelEnd>>()
type Open = { binding: string; remote: string; peer: string }
const opened = new Map<number, (open: Open | undefined) => void>()
const peers = new WeakMap<Channel, SavedPeer>(), standing = new Map<string, number>(), waited = new Set<string>()
const ARMING = -1
let arrived: ((channel: Channel) => void) | undefined

function received(post: LinkPost): void {
  if ('id' in post) { calls.get(post.id)?.(post); calls.delete(post.id); return }
  if (post.event === 'open') { opened.get(post.handle)?.(post); opened.delete(post.handle); return }
  if (post.event === 'frame') { ends.get(post.handle)?.deliver(post.frame); return }
  opened.get(post.handle)?.(undefined)
  opened.delete(post.handle)
  ends.get(post.handle)?.ended()
  ends.delete(post.handle)
}

async function page(): Promise<BrowserWindow> {
  await (loading ??= (async () => {
    const ses = session.fromPartition('persist:friend-link')
    ses.setPermissionRequestHandler((_contents, _permission, done) => done(false))
    ses.setPermissionCheckHandler((contents, permission) => permission === 'media' && !!contents && contents.id === win.get()?.webContents.id)
    const made = new BrowserWindow({ show: false, webPreferences: { session: ses, preload: join(import.meta.dirname, '../preload/friend-link.mjs'), contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false, webSecurity: true } })
    win.set(made)
    made.webContents.setWebRTCUDPPortRange(FRIEND_PORTS)
    ipcMain.on('friend-link:post', posted)
    made.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    made.webContents.on('will-navigate', event => event.preventDefault())
    if (process.env['ELECTRON_RENDERER_URL']) await made.loadURL(`${process.env['ELECTRON_RENDERER_URL']}/friend-link.html`)
    else await made.loadFile(join(import.meta.dirname, '../renderer/friend-link.html'))
  })())
  const made = win.get()
  if (!made) throw new Error('The link page closed.')
  return made
}

const posted = (event: Electron.IpcMainEvent, post: LinkPost): void => { if (event.sender.id === win.get()?.webContents.id) received(post) }

async function call(work: LinkRequest): Promise<{ handle: number; local?: WireOffer; waits?: boolean }> {
  const target = await page(), id = ++lastCall
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { calls.delete(id); reject(new Error('The link page did not answer.')) }, CALL_MS)
    calls.set(id, post => { clearTimeout(timer); if (post.result) resolve(post.result); else reject(new Error(post.error ?? 'failed')) })
    target.webContents.send('friend-link:call', { ...work, id })
  })
}

const tell = (work: Exclude<LinkCall, { id: number }>): void => { win.get()?.webContents.send('friend-link:call', work) }

const opening = (handle: number): Promise<Open | undefined> => new Promise(resolve => opened.set(handle, resolve))

function channelFor(handle: number, open: Open): Channel {
  const end = channelEnd(open.binding, open.remote, frame => tell({ op: 'send', handle, frame }), () => { ends.delete(handle); tell({ op: 'close', handle }) })
  ends.set(handle, end)
  peers.set(end.channel, { a: open.remote, f: open.peer })
  if (open.binding.split(' ').some(mine => mine > open.peer)) waited.add(open.peer)
  const listening = standing.get(open.peer)
  if (listening !== undefined && listening !== handle) { standing.delete(open.peer); tell({ op: 'close', handle: listening }) }
  return end.channel
}

const savedPeer = (text: string, allowed: (address: string) => boolean): SavedPeer | undefined => {
  try { const one = JSON.parse(text) as SavedPeer; return typeof one.a === 'string' && typeof one.f === 'string' && allowed(one.a) ? { a: one.a, f: one.f } : undefined } catch { return undefined }
}

async function listen(peer: SavedPeer, handle: number): Promise<void> {
  standing.set(peer.f, handle)
  const open = await opening(handle)
  if (standing.get(peer.f) !== handle) return
  standing.delete(peer.f)
  if (open) arrived?.(channelFor(handle, open))
}

const allowedOnly = (offer: WireOffer, allowed: (address: string) => boolean): WireOffer => ({ ...offer, c: offer.c.filter(([address]) => allowed(address)) })
const isJson = (text: string) => text.startsWith('{')
const wire = (offer: WireOffer, json: boolean): string => json ? JSON.stringify(offer) : packWire(offer)

function read(text: string, allowed: (address: string) => boolean): WireOffer | undefined {
  try {
    const one = isJson(text) ? JSON.parse(text) as WireOffer : unpackWire(text)
    const c = one && Array.isArray(one.c) ? one.c.filter(pair => Array.isArray(pair) && typeof pair[0] === 'string' && Number.isInteger(pair[1]) && allowed(pair[0])) : []
    return one && [one.u, one.p, one.f, one.s].every(field => typeof field === 'string') && c.length ? { u: one.u, p: one.p, f: one.f, s: one.s, c } : undefined
  } catch { return undefined }
}

export function friendWindowTransport(allowed: (address: string) => boolean): Transport {
  return {
    async invite() {
      const { handle, local } = await call({ op: 'offer' })
      const open = opening(handle)
      return {
        offer: wire(allowedOnly(local!, allowed), false),
        open: async answer => {
          const theirs = read(answer, allowed)
          if (!theirs) { tell({ op: 'close', handle }); return 'unreachable' }
          await call({ op: 'finish', handle, answer: theirs })
          const ready = await Promise.race([open, new Promise<undefined>(done => setTimeout(done, CALL_MS))])
          if (ready) return channelFor(handle, ready)
          tell({ op: 'close', handle })
          return 'unreachable'
        },
        drop: () => tell({ op: 'close', handle }),
      }
    },
    async accept(offer) {
      const theirs = read(offer, allowed)
      if (!theirs) return 'unreachable'
      const { handle, local } = await call({ op: 'answer', offer: theirs })
      const mine = allowedOnly(local!, allowed)
      if (!mine.c.length) { tell({ op: 'close', handle }); return 'unreachable' }
      return { answer: wire(mine, isJson(offer)), channel: opening(handle).then(ready => ready ? channelFor(handle, ready) : 'unreachable') }
    },
    async again(saved) {
      const peer = savedPeer(saved, allowed)
      if (!peer || standing.has(peer.f)) return 'unreachable'
      const { handle, waits } = await call({ op: 'again', peer })
      if (waits) { void listen(peer, handle); return 'unreachable' }
      const open = await Promise.race([opening(handle), new Promise<undefined>(done => setTimeout(done, DIAL_MS))])
      if (open) return channelFor(handle, open)
      tell({ op: 'close', handle })
      return 'unreachable'
    },
    standby(saved) {
      const peer = savedPeer(saved, allowed)
      if (!peer || !waited.has(peer.f) || standing.has(peer.f)) return
      standing.set(peer.f, ARMING)
      void call({ op: 'again', peer }).then(({ handle }) => listen(peer, handle), () => { if (standing.get(peer.f) === ARMING) standing.delete(peer.f) })
    },
    next: channel => JSON.stringify(peers.get(channel) ?? { a: channel.remote, f: '' }),
    incoming: listener => { arrived = listener },
  }
}
