import { app, BrowserWindow, ipcMain, session } from 'electron'
import { join } from 'node:path'
import { channelEnd, type Channel, type Transport } from 'core'
import type { LinkCall, LinkPost, LinkRequest, WireOffer } from '../shared/friend-link.js'

export const friendLoopback = (): boolean => !app.isPackaged && process.env['ENGRAM_FRIEND_LOOPBACK'] === '1'
const CALL_MS = 15_000

let win: BrowserWindow | undefined, loading: Promise<BrowserWindow> | undefined, lastCall = 0
const calls = new Map<number, (post: Extract<LinkPost, { id: number }>) => void>()
const ends = new Map<number, ReturnType<typeof channelEnd>>()
const opened = new Map<number, (open: { binding: string; remote: string } | undefined) => void>()

function received(post: LinkPost): void {
  if ('id' in post) { calls.get(post.id)?.(post); calls.delete(post.id); return }
  if (post.event === 'open') { opened.get(post.handle)?.(post); opened.delete(post.handle); return }
  if (post.event === 'frame') { ends.get(post.handle)?.deliver(post.frame); return }
  opened.get(post.handle)?.(undefined)
  opened.delete(post.handle)
  ends.get(post.handle)?.ended()
  ends.delete(post.handle)
}

function page(): Promise<BrowserWindow> {
  loading ??= (async () => {
    const ses = session.fromPartition('friend-link')
    ses.setPermissionRequestHandler((_contents, _permission, done) => done(false))
    ses.setPermissionCheckHandler((contents, permission) => permission === 'media' && !!win && contents?.id === win.webContents.id)
    const made = new BrowserWindow({ show: false, webPreferences: { session: ses, preload: join(import.meta.dirname, '../preload/friend-link.mjs'), contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false, webSecurity: true } })
    win = made
    ipcMain.on('friend-link:post', posted)
    made.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    made.webContents.on('will-navigate', event => event.preventDefault())
    made.on('closed', () => {
      ipcMain.removeListener('friend-link:post', posted)
      win = undefined
      loading = undefined
      for (const handle of [...ends.keys(), ...opened.keys()]) received({ event: 'closed', handle })
    })
    if (process.env['ELECTRON_RENDERER_URL']) await made.loadURL(`${process.env['ELECTRON_RENDERER_URL']}/friend-link.html`)
    else await made.loadFile(join(import.meta.dirname, '../renderer/friend-link.html'))
    return made
  })()
  return loading
}

const posted = (event: Electron.IpcMainEvent, post: LinkPost): void => { if (win && event.sender.id === win.webContents.id) received(post) }

async function call(work: LinkRequest): Promise<{ handle: number; local?: WireOffer }> {
  const target = await page(), id = ++lastCall
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { calls.delete(id); reject(new Error('The link page did not answer.')) }, CALL_MS)
    calls.set(id, post => { clearTimeout(timer); if (post.result) resolve(post.result); else reject(new Error(post.error ?? 'failed')) })
    target.webContents.send('friend-link:call', { ...work, id })
  })
}

const tell = (work: Exclude<LinkCall, { id: number }>): void => { win?.webContents.send('friend-link:call', work) }

const opening = (handle: number): Promise<{ binding: string; remote: string } | undefined> => new Promise(resolve => opened.set(handle, resolve))

function channelFor(handle: number, open: { binding: string; remote: string }): Channel {
  const end = channelEnd(open.binding, open.remote, frame => tell({ op: 'send', handle, frame }), () => { ends.delete(handle); tell({ op: 'close', handle }) })
  ends.set(handle, end)
  return end.channel
}

function wire(offer: WireOffer, allowed: (address: string) => boolean): string {
  return JSON.stringify({ ...offer, c: offer.c.filter(([address]) => allowed(address)) })
}

function read(text: string, allowed: (address: string) => boolean): WireOffer | undefined {
  try {
    const one = JSON.parse(text) as WireOffer
    const c = Array.isArray(one.c) ? one.c.filter(pair => Array.isArray(pair) && typeof pair[0] === 'string' && Number.isInteger(pair[1]) && allowed(pair[0])) : []
    return [one.u, one.p, one.f, one.s].every(field => typeof field === 'string') && c.length ? { u: one.u, p: one.p, f: one.f, s: one.s, c } : undefined
  } catch { return undefined }
}

export function friendWindowTransport(allowed: (address: string) => boolean): Transport {
  return {
    async invite() {
      const { handle, local } = await call({ op: 'offer' })
      const open = opening(handle)
      return {
        offer: wire(local!, allowed),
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
      const mine = JSON.parse(wire(local!, allowed)) as WireOffer
      if (!mine.c.length) { tell({ op: 'close', handle }); return 'unreachable' }
      return { answer: JSON.stringify(mine), channel: opening(handle).then(ready => ready ? channelFor(handle, ready) : 'unreachable') }
    },
    again: async () => 'unreachable',
    next: channel => channel.remote,
    incoming: () => undefined,
  }
}
