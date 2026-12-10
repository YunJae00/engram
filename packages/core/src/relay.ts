import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto'
import { fingerprint, signedBy, type Identity } from './friends.js'

export type PeerId = string

export type EnvelopeKind = 'ping' | 'pong' | 'card' | 'ask' | 'state' | 'answer' | 'ack'

export interface Envelope {
  v: 1
  id: string
  from: PeerId
  to: PeerId
  kind: EnvelopeKind
  at: number
  re?: string
  ttl: number
  body: string
  sig: string
}

export type Draft = Omit<Envelope, 'v' | 'from' | 'sig'>

export type Sent = 'delivered' | 'held' | 'unreachable' | 'refused'

export interface RelayTraits { holds: boolean; private: boolean; pingMs: number; bodyBytes: number }

export interface Pairing { offer: string; finish(answer: string, peer: PeerId): Promise<boolean>; drop(): void }

export interface Routes { get(peer: PeerId): Promise<string | undefined>; set(peer: PeerId, route: string): Promise<void> }

export interface Relay {
  readonly traits: RelayTraits
  open(me: PeerId, on: (envelope: Envelope) => Promise<void>): Promise<void>
  allow(peers: readonly PeerId[]): void
  send(envelope: Envelope): Promise<Sent>
  invite(): Promise<Pairing>
  accept(offer: string, peer: PeerId): Promise<{ answer: string; joined: Promise<boolean> } | 'unreachable'>
  close(): Promise<void>
}

export const SEND_MS = 5_000, AHEAD_MS = 120_000, HELD_MAX = 50
const KINDS: readonly EnvelopeKind[] = ['ping', 'pong', 'card', 'ask', 'state', 'answer', 'ack']
const ID = /^[\w:-]{1,64}$/

export const envelopeId = (): string => randomBytes(12).toString('base64url')

const signed = (one: Omit<Envelope, 'sig'>): string => [one.v, one.id, one.from, one.to, one.kind, one.at, one.re ?? '', one.ttl, createHash('sha256').update(one.body).digest('hex')].join('\n')

export function sealed(me: Identity, draft: Draft): Envelope {
  const plain: Omit<Envelope, 'sig'> = { v: 1, id: draft.id, from: me.id, to: draft.to, kind: draft.kind, at: draft.at, ...draft.re !== undefined ? { re: draft.re } : {}, ttl: draft.ttl, body: draft.body }
  return { ...plain, sig: me.sign(signed(plain)) }
}

export function verified(envelope: unknown, key: string, me: PeerId, now: number): Envelope | undefined {
  const one = (envelope ?? {}) as Partial<Envelope>
  if (one.v !== 1 || typeof one.id !== 'string' || !ID.test(one.id) || one.from !== fingerprint(key) || one.to !== me || !KINDS.includes(one.kind!)) return undefined
  if (!Number.isFinite(one.at) || one.at! > now + AHEAD_MS || !Number.isInteger(one.ttl) || one.ttl! < 0 || typeof one.body !== 'string' || typeof one.sig !== 'string') return undefined
  if (one.re !== undefined && (typeof one.re !== 'string' || !ID.test(one.re))) return undefined
  const plain: Envelope = { v: 1, id: one.id, from: one.from, to: one.to, kind: one.kind!, at: one.at!, ...one.re !== undefined ? { re: one.re } : {}, ttl: one.ttl!, body: one.body, sig: one.sig }
  return signedBy(key, signed(plain), plain.sig) ? plain : undefined
}

const boxKey = (me: Identity, theirs: string, from: PeerId, to: PeerId): Buffer | undefined => {
  const shared = me.agree(theirs)
  return shared && Buffer.from(hkdfSync('sha256', shared, Buffer.alloc(0), `openus box\n${from}\n${to}`, 32))
}

export function sealBody(me: Identity, theirs: string, to: PeerId, body: string): string | undefined {
  const key = boxKey(me, theirs, me.id, to)
  if (!key) return undefined
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv)
  const data = Buffer.concat([cipher.update(body, 'utf8'), cipher.final()])
  return [iv, cipher.getAuthTag(), data].map(part => part.toString('base64url')).join('.')
}

export const wireBytes = (body: string, open: boolean): number => open ? Buffer.byteLength(body) : 40 + Math.ceil(Buffer.byteLength(body) * 4 / 3)

export function openBody(me: Identity, theirs: string, from: PeerId, body: string): string | undefined {
  const [iv, tag, data] = body.split('.').map(part => Buffer.from(part, 'base64url'))
  const key = boxKey(me, theirs, from, me.id)
  if (!key || !iv || !tag || !data || iv.length !== 12 || tag.length !== 16) return undefined
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv).setAuthTag(tag)
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
  } catch { return undefined }
}

export const withinSend = <T>(work: Promise<T>, late: T, ms = SEND_MS): Promise<T> => {
  let timer: NodeJS.Timeout | undefined
  return Promise.race([work, new Promise<T>(done => { timer = setTimeout(() => done(late), ms) })]).finally(() => clearTimeout(timer))
}

const readPairing = (text: string): { token: string; from: string } | undefined => {
  try { const said = JSON.parse(text) as { token?: unknown; from?: unknown }; return typeof said.token === 'string' && typeof said.from === 'string' ? { token: said.token, from: said.from } : undefined } catch { return undefined }
}

interface Box { on?: (envelope: Envelope) => Promise<void>; allowed: Set<PeerId>; flush(): void }
export interface MemoryHub { cut(peer: PeerId): void; heal(peer: PeerId): void; bytes(): string[] }
interface HubState extends MemoryHub { boxes: Map<PeerId, Box>; down: Set<PeerId>; lanes: Map<string, Promise<unknown>>; held: Map<string, Envelope[]>; pending: Map<string, { watch(tell: (ok: boolean) => void): void }>; recorded: string[] }

export function memoryHub(): MemoryHub {
  const hub: HubState = {
    boxes: new Map(), down: new Set(), lanes: new Map(), held: new Map(), pending: new Map(), recorded: [],
    cut: peer => { hub.down.add(peer) },
    heal: peer => { hub.down.delete(peer); for (const box of hub.boxes.values()) box.flush() },
    bytes: () => [...hub.recorded],
  }
  return hub
}

export function memoryRelay(shared: MemoryHub, options: { holds: boolean; private: boolean; pingMs?: number; bodyBytes?: number }): Relay {
  const hub = shared as HubState
  const traits: RelayTraits = { holds: options.holds, private: options.private, pingMs: options.pingMs ?? 15_000, bodyBytes: options.bodyBytes ?? 1_500_000 }
  let me: PeerId | undefined, closed = false
  const box: Box = { allowed: new Set(), flush: () => { for (const key of hub.held.keys()) if (key.endsWith(`>${me}`)) void drain(key) } }
  const up = (peer: PeerId) => !hub.down.has(peer) && !!hub.boxes.get(peer)?.on
  const inLane = <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const run = (hub.lanes.get(key) ?? Promise.resolve()).then(work)
    hub.lanes.set(key, run.catch(() => undefined))
    return run
  }
  const hand = async (envelope: Envelope): Promise<boolean> => {
    const target = hub.boxes.get(envelope.to)
    if (!target?.on || !target.allowed.has(envelope.from) || hub.down.has(envelope.to) || hub.down.has(envelope.from)) return false
    return target.on(structuredClone(envelope)).then(() => true, () => false)
  }
  const drain = (key: string): Promise<void> => inLane(key, async () => {
    const queue = hub.held.get(key) ?? []
    while (queue.length) {
      const first = queue[0]!
      if (first.at + first.ttl < Date.now()) { queue.shift(); continue }
      if (!await hand(first)) return
      queue.shift()
    }
  })
  const hold = (key: string, envelope: Envelope): Sent => {
    const queue = hub.held.get(key) ?? []
    if (queue.length >= HELD_MAX) return 'unreachable'
    hub.held.set(key, [...queue, envelope])
    return 'held'
  }
  return {
    traits,
    async open(id, on) { me = id; box.on = on; hub.boxes.set(id, box); box.flush() },
    allow(peers) { box.allowed = new Set(peers); box.flush() },
    async send(envelope) {
      if (closed) throw new Error('closed')
      if (Buffer.byteLength(envelope.body) > traits.bodyBytes) return 'refused'
      const target = hub.boxes.get(envelope.to)
      if (target?.on && !target.allowed.has(envelope.from)) return 'refused'
      hub.recorded.push(JSON.stringify(envelope))
      const key = `${envelope.from}>${envelope.to}`
      const holdable = traits.holds && envelope.ttl > 0
      return withinSend(inLane(key, async (): Promise<Sent> => {
        if (holdable && hub.held.get(key)?.length) {
          const kept = hold(key, envelope)
          if (up(envelope.to)) void drain(key)
          return kept
        }
        if (await hand(envelope)) return 'delivered'
        return holdable ? hold(key, envelope) : 'unreachable'
      }), 'unreachable')
    },
    async invite() {
      const token = randomBytes(9).toString('base64url'), from = me
      let used = false
      const end = (ok: boolean) => { used = true; hub.pending.delete(token); for (const tell of watchers.splice(0)) tell(ok); return ok }
      const watchers: ((ok: boolean) => void)[] = []
      hub.pending.set(token, { watch: tell => watchers.push(tell) })
      return {
        offer: JSON.stringify({ token, from }),
        finish: async (answer, peer) => {
          const said = readPairing(answer)
          return !used && said?.token === token && said.from === peer && hub.pending.has(token) ? end(up(peer)) : false
        },
        drop: () => { if (!used) end(false) },
      }
    },
    async accept(offer, peer) {
      const said = readPairing(offer), pending = said && hub.pending.get(said.token)
      if (!said || said.from !== peer || !pending || !up(peer)) return 'unreachable'
      return { answer: JSON.stringify({ token: said.token, from: me }), joined: new Promise<boolean>(done => pending.watch(done)) }
    },
    async close() { closed = true; if (me && hub.boxes.get(me) === box) hub.boxes.delete(me); delete box.on },
  }
}
