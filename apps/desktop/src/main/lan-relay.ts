import { HELLO_MS, openSession, readAsk, type Outcome, type Refusal, servedMemory, withinSend, type Channel, type Envelope, type Identity, type PeerId, type Relay, type RelayTraits, type Routes, type Serve, type Session, type Transport } from 'core'

export const AGAIN_MS = 10_000
export const LAN_TRAITS: RelayTraits = { holds: false, private: true, pingMs: 15_000, bodyBytes: 1_500_000 }

export interface LanDeps {
  transport: Transport
  routes: Routes
  me(): Promise<Identity | undefined>
  allowed(address: string): boolean
  serve: Serve
  card(from: PeerId, value: unknown): void
  up(peer: PeerId): void
  old(peer: PeerId, ask: string, said: Outcome | 'waiting'): void
  now(): Date
}

export interface LanRelay extends Relay {
  session(peer: PeerId): Session | undefined
  drop(peer: PeerId): void
}

export function lanRelay(deps: LanDeps): LanRelay {
  const sessions = new Map<PeerId, Session>(), served = servedMemory(), tried = new Map<PeerId, number>(), dialing = new Set<PeerId>()
  let peers = new Set<PeerId>(), on: ((envelope: Envelope) => Promise<void>) | undefined, closed = false

  const lanes = new Map<PeerId, Promise<unknown>>()
  const taken = (from: PeerId, value: unknown): Promise<void> => {
    const run = (lanes.get(from) ?? Promise.resolve()).then(async () => { if (on && peers.has(from) && (value as Envelope | undefined)?.from === from) await on(value as Envelope) })
    lanes.set(from, run.catch(() => undefined))
    return run
  }

  async function connect(channel: Channel, expected: (id: PeerId) => boolean): Promise<PeerId | undefined> {
    const me = await deps.me()
    if (closed || !me) { channel.close(); return undefined }
    const done = await openSession(channel, me, expected, deps.allowed, deps.serve, HELLO_MS, served, deps.card, taken)
    if (!done || closed) { done?.session.close(); return undefined }
    sessions.get(done.id)?.close()
    sessions.set(done.id, done.session)
    tried.delete(done.id)
    void done.session.closed.then(() => {
      if (sessions.get(done.id) !== done.session) return
      sessions.delete(done.id)
      if (!closed && peers.has(done.id)) void deps.routes.get(done.id).then(route => { if (route) deps.transport.standby(route) }).catch(() => undefined)
    })
    await deps.routes.set(done.id, deps.transport.next(channel)).catch(() => undefined)
    deps.up(done.id)
    return done.id
  }

  async function redial(peer: PeerId): Promise<Session | undefined> {
    const at = deps.now().getTime()
    if (dialing.has(peer) || at - (tried.get(peer) ?? -Infinity) < AGAIN_MS) return undefined
    tried.set(peer, at)
    dialing.add(peer)
    try {
      const route = await deps.routes.get(peer)
      const channel = route ? await deps.transport.again(route).catch(() => 'unreachable' as const) : 'unreachable'
      if (channel === 'unreachable') return undefined
      return await connect(channel, id => id === peer) ? sessions.get(peer) : undefined
    } finally { dialing.delete(peer) }
  }

  const following = new Set<string>()
  async function oldAsk(envelope: Envelope, session: Session): Promise<'delivered' | 'refused'> {
    const ask = readAsk(envelope.body)
    if (!ask) return 'refused'
    const view = await session.send({ id: envelope.id, text: ask.text, files: ask.files, ...ask.bot ? { bot: ask.bot } : {} })
    if (following.has(envelope.id)) return 'delivered'
    following.add(envelope.id)
    const tell = (said: Outcome | 'waiting') => deps.old(envelope.to, envelope.id, said)
    void session.wait(view.id, () => tell('waiting'))
      .then(done => tell(done.answer !== undefined ? { answer: done.answer } : { refused: (done.refused ?? 'no_answer') as Refusal }), (error: unknown) => { if (String(error).includes('not found')) tell({ refused: 'no_answer' }) })
      .finally(() => following.delete(envelope.id))
    return 'delivered'
  }

  deps.transport.incoming(channel => void connect(channel, id => peers.has(id)).catch(() => undefined))

  return {
    traits: LAN_TRAITS,
    async open(_me, handler) { on = handler },
    allow(list) { peers = new Set(list) },
    async send(envelope) {
      if (closed) throw new Error('closed')
      if (Buffer.byteLength(envelope.body) > LAN_TRAITS.bodyBytes || !peers.has(envelope.to)) return 'refused'
      const used: { session?: Session } = {}
      const sent = await withinSend((async () => {
        const session = used.session = sessions.get(envelope.to) ?? await redial(envelope.to)
        if (!session) return 'unreachable' as const
        const said = await session.envelope(envelope)
        if (said === 'old') return envelope.kind === 'ping' ? 'delivered' as const : envelope.kind === 'ask' ? await oldAsk(envelope, session) : 'refused' as const
        return said === 'delivered' ? 'delivered' as const : 'unreachable' as const
      })().catch(() => 'unreachable' as const), 'silent' as const)
      if (sent !== 'silent') return sent
      if (used.session) { used.session.close(); void redial(envelope.to).catch(() => undefined) }
      return 'unreachable'
    },
    async invite() {
      const invitation = await deps.transport.invite()
      let used = false
      return {
        offer: invitation.offer,
        async finish(answer, peer) {
          if (used) return false
          used = true
          const channel = await invitation.open(answer)
          if (channel === 'unreachable') { invitation.drop(); return false }
          return !!await connect(channel, id => id === peer)
        },
        drop: () => { used = true; invitation.drop() },
      }
    },
    async accept(offer, peer) {
      const accepted = await deps.transport.accept(offer)
      if (accepted === 'unreachable') return 'unreachable'
      return { answer: accepted.answer, joined: accepted.channel.then(async channel => channel !== 'unreachable' && !!await connect(channel, id => id === peer)).catch(() => false) }
    },
    session: peer => sessions.get(peer),
    drop: peer => sessions.get(peer)?.close(),
    async close() {
      if (closed) return
      closed = true
      const open = [...sessions.values()]
      for (const session of open) session.close()
      await Promise.all(open.map(session => session.closed))
      sessions.clear()
    },
  }
}
