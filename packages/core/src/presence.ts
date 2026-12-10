import type { Identity } from './friends.js'
import { envelopeId, sealed, type Envelope, type PeerId, type Relay } from './relay.js'

export type Here = 'online' | 'offline'

export interface Presence {
  state(peer: PeerId): Here
  poke(peer: PeerId): Promise<Here>
  heard(envelope: Envelope): void
  wake(): void
  close(): void
}

export const PING_MISSES = 3, PONG_MS = 3_000

interface Peer { here: Here; misses: number; waits: Map<string, () => void>; flight?: Promise<Here> }

export function presence(deps: { relay: Relay; me: Identity; peers(): Promise<readonly PeerId[]>; now(): Date; changed(peer: PeerId, here: Here): void; saw(seen: ReadonlyMap<PeerId, string>): void }): Presence {
  const known = new Map<PeerId, Peer>(), fresh = new Map<PeerId, string>()
  let closed = false, timer: NodeJS.Timeout | undefined
  const of = (peer: PeerId): Peer => known.get(peer) ?? known.set(peer, { here: 'offline', misses: 0, waits: new Map() }).get(peer)!
  const flip = (peer: PeerId, one: Peer, here: Here) => {
    if (one.here === here || closed) return
    one.here = here
    deps.changed(peer, here)
  }
  const alive = (peer: PeerId) => {
    const one = of(peer)
    one.misses = 0
    fresh.set(peer, deps.now().toISOString())
    flip(peer, one, 'online')
  }

  const ping = (peer: PeerId): Promise<Here> => {
    const one = of(peer)
    return one.flight ??= once(peer, one).finally(() => { one.flight = undefined })
  }

  const once = async (peer: PeerId, one: Peer): Promise<Here> => {
    const id = envelopeId()
    let answered = false, timeout: NodeJS.Timeout | undefined
    const pong = new Promise<void>(done => { one.waits.set(id, done); timeout = setTimeout(done, PONG_MS) })
    const sent = await deps.relay.send(sealed(deps.me, { id, to: peer, kind: 'ping', at: deps.now().getTime(), ttl: 0, body: '' })).catch(() => 'unreachable' as const)
    if (sent === 'delivered' && deps.relay.traits.private) answered = true
    else if (sent === 'delivered') { await pong; answered = !one.waits.has(id) }
    clearTimeout(timeout)
    one.waits.delete(id)
    if (answered) alive(peer)
    else if (++one.misses >= PING_MISSES) flip(peer, one, 'offline')
    return one.here
  }

  const round = async () => {
    const peers = new Set(await deps.peers().catch(() => [] as PeerId[]))
    for (const peer of known.keys()) if (!peers.has(peer)) known.delete(peer)
    await Promise.all([...peers].map(peer => ping(peer)))
    if (closed || !fresh.size) return
    deps.saw(new Map(fresh))
    fresh.clear()
  }
  const loop = () => {
    if (closed) return
    timer = setTimeout(loop, deps.relay.traits.pingMs)
    void round()
  }
  loop()

  return {
    state: peer => known.get(peer)?.here ?? 'offline',
    poke: peer => closed ? Promise.resolve(known.get(peer)?.here ?? 'offline') : ping(peer),
    heard(envelope) {
      if (closed) return
      const one = of(envelope.from)
      if (envelope.kind === 'pong' && envelope.re !== undefined) { const done = one.waits.get(envelope.re); one.waits.delete(envelope.re); done?.() }
      alive(envelope.from)
    },
    wake: () => { if (!closed) void round() },
    close: () => { closed = true; clearTimeout(timer) },
  }
}
