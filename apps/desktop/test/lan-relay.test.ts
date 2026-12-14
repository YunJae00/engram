import { beforeEach, expect, it, vi } from 'vitest'
import { envelopeId, HELLO_MS, openSession, pairedHub, pairedTransport, presence, sealed, SEND_MS, servedMemory, type Identity, type PairedHub, type PeerId, type Serve } from 'core'
import { keyOf, relayContract, type Trio } from '../../../packages/core/test/relay-contract.js'
import { AGAIN_MS, lanRelay, type LanRelay } from '../src/main/lan-relay.js'
import { fakeClock } from './helpers/fake-clock.js'

beforeEach(() => { fakeClock() })

const declined: Serve = async () => ({ refused: 'not_shared' })

function lanAt(hub: PairedHub, address: string, me: Identity, serve: Serve = declined, card: (from: PeerId, value: unknown) => void = () => {}): LanRelay {
  const routes = new Map<string, string>()
  return lanRelay({ transport: pairedTransport(hub, address, () => true), routes: { get: async peer => routes.get(peer), set: async (peer, route) => { routes.set(peer, route) } }, me: async () => me, allowed: () => true, serve, card, up: () => {}, old: () => {}, now: () => new Date() })
}

async function paired(near: LanRelay, nearId: Identity, far: LanRelay, farId: Identity): Promise<void> {
  const pairing = await near.invite()
  const accepted = await far.accept(pairing.offer, nearId.id)
  if (accepted === 'unreachable') throw new Error('unreachable')
  expect(await pairing.finish(accepted.answer, farId.id)).toBe(true)
  expect(await accepted.joined).toBe(true)
}

relayContract('LAN relay over the paired transport', async (): Promise<Trio> => {
  const hub = pairedHub(), ids = { a: await keyOf(), b: await keyOf(), c: await keyOf() }, address = { a: '127.0.0.1', b: '127.0.0.2', c: '127.0.0.3' }
  const a = lanAt(hub, address.a, ids.a), b = lanAt(hub, address.b, ids.b), c = lanAt(hub, address.c, ids.c)
  await paired(a, ids.a, b, ids.b)
  await paired(a, ids.a, c, ids.c)
  await paired(b, ids.b, c, ids.c)
  const at = (peer: PeerId) => peer === ids.a.id ? address.a : peer === ids.b.id ? address.b : address.c
  return { a, b, c, ids, cut: peer => hub.off(at(peer)), heal: peer => hub.on(at(peer)) }
})

it('a peer on the wire from before envelopes still answers a question, takes a card and counts as answering a ping, so it shows as on', async () => {
  const heard: [string, string, unknown][] = []
  let landed: () => void = () => {}
  const answered = new Promise<void>(done => { landed = done })
  const hub = pairedHub(), me = await keyOf(), old = await keyOf()
  const cards: unknown[] = [], asked: string[] = []
  const wire = pairedTransport(hub, '127.0.0.2', () => true)
  wire.incoming(channel => void openSession(channel, old, id => id === me.id, () => true, async (_from, text) => { asked.push(text); return { answer: '오늘은 3시에 끝나요.' } }, HELLO_MS, servedMemory(), (_from, card) => cards.push(card)))
  const routes = new Map([[old.id, '127.0.0.2']])
  const relay = lanRelay({ transport: pairedTransport(hub, '127.0.0.3', () => true), routes: { get: async peer => routes.get(peer), set: async () => {} }, me: async () => me, allowed: () => true, serve: declined, card: () => {}, up: () => {}, old: (peer, ask, said) => { heard.push([peer === old.id ? 'old' : peer, ask, said]); landed() }, now: () => new Date() })
  relay.allow([old.id])
  await relay.open(me.id, async () => {})
  expect(await relay.send(sealed(me, { id: envelopeId(), to: old.id, kind: 'ping', at: Date.now(), ttl: 0, body: '' }))).toBe('delivered')
  expect(await relay.send(sealed(me, { id: envelopeId(), to: old.id, kind: 'card', at: Date.now(), ttl: 0, body: '{}' }))).toBe('refused')
  const session = relay.session(old.id)!
  session.card({ bots: [], scopes: ['work'] })
  const task = await session.send({ id: 'q-1', text: '오늘 몇 시에 끝나요?' })
  expect(await session.wait(task.id)).toMatchObject({ answer: '오늘은 3시에 끝나요.' })
  expect(asked).toEqual(['오늘 몇 시에 끝나요?'])
  expect(await relay.send(sealed(me, { id: 'q-2', to: old.id, kind: 'ask', at: Date.now(), ttl: 60_000, body: JSON.stringify({ text: '내일도 3시에 끝나요?' }) }))).toBe('delivered')
  await answered
  expect(heard).toEqual([['old', 'q-2', { answer: '오늘은 3시에 끝나요.' }]])
  expect(asked).toEqual(['오늘 몇 시에 끝나요?', '내일도 3시에 끝나요?'])
  expect(await relay.send(sealed(me, { id: envelopeId(), to: old.id, kind: 'answer', re: 'q-2', at: Date.now(), ttl: 60_000, body: '{}' }))).toBe('refused')
  expect(cards).toEqual([{ bots: [], scopes: ['work'] }])
  const seen: string[] = []
  const watch = presence({ relay, me, now: () => new Date(), peers: async () => [old.id], changed: (peer, here) => seen.push(`${peer === old.id ? 'old' : peer}:${here}`), saw: () => {} })
  expect(await watch.poke(old.id)).toBe('online')
  watch.close()
  expect(seen[0]).toBe('old:online')
  await relay.close()
})

it('with no saved route and no open session a send is unreachable, and a second try inside ten seconds does not dial again', async () => {
  const hub = pairedHub(), me = await keyOf(), far = await keyOf()
  let dials = 0
  const wire = pairedTransport(hub, '127.0.0.1', () => true)
  const relay = lanRelay({ transport: { ...wire, again: saved => { dials++; return wire.again(saved) } }, routes: { get: async () => '127.0.0.9', set: async () => {} }, me: async () => me, allowed: () => true, serve: declined, card: () => {}, up: () => {}, old: () => {}, now: () => new Date() })
  relay.allow([far.id])
  const ping = () => relay.send(sealed(me, { id: envelopeId(), to: far.id, kind: 'ping', at: Date.now(), ttl: 0, body: '' }))
  expect(await ping()).toBe('unreachable')
  expect(await ping()).toBe('unreachable')
  expect(dials).toBe(1)
  await relay.close()
})

it('a peer that went quiet without closing is dropped after one silent send and dialled again at once, so the very next send reaches it after it came back', async () => {
  const hub = pairedHub(), near = await keyOf(), far = await keyOf(), got: string[] = []
  const a = lanAt(hub, '127.0.0.1', near), gone = lanAt(hub, '127.0.0.2', far)
  await paired(a, near, gone, far)
  a.allow([far.id])
  gone.allow([near.id])
  await gone.open(far.id, () => new Promise(() => {}))
  const back = lanAt(hub, '127.0.0.2', far)
  back.allow([near.id])
  await back.open(far.id, async envelope => { got.push(envelope.body) })
  const ask = (body: string) => a.send(sealed(near, { id: envelopeId(), to: far.id, kind: 'ask', at: Date.now(), ttl: 60_000, body }))
  const from = Date.now()
  expect(await ask('첫 질문')).toBe('unreachable')
  await vi.waitFor(() => expect(a.session(far.id)).toBeDefined())
  expect(await ask('다시 묻는 질문')).toBe('delivered')
  expect(Date.now() - from).toBeLessThan(SEND_MS + AGAIN_MS)
  expect(got).toEqual(['다시 묻는 질문'])
  await a.close()
  await back.close()
})

function watched(hub: PairedHub, address: string, me: Identity) {
  const wire = pairedTransport(hub, address, () => true), routes = new Map<string, string>(), seen = { dials: 0, standby: [] as string[] }
  const relay = lanRelay({ transport: { ...wire, again: saved => { seen.dials++; return wire.again(saved) }, standby: saved => { seen.standby.push(saved) } }, routes: { get: async peer => routes.get(peer), set: async (peer, route) => { routes.set(peer, route) } }, me: async () => me, allowed: () => true, serve: declined, card: () => {}, up: () => {}, old: () => {}, now: () => new Date() })
  return { relay, seen }
}

it('a peer that quits and starts again several times is dialled by the very next send each time, inside ten seconds of the last dial that reached it', async () => {
  const hub = pairedHub(), near = await keyOf(), far = await keyOf(), got: string[] = []
  const { relay: a, seen } = watched(hub, '127.0.0.1', near)
  const started = async () => { const one = lanAt(hub, '127.0.0.2', far); one.allow([near.id]); await one.open(far.id, async envelope => { got.push(envelope.body) }); return one }
  let running = await started()
  await paired(a, near, running, far)
  a.allow([far.id])
  const from = Date.now()
  for (const round of [1, 2, 3]) {
    await running.close()
    running = await started()
    expect(await a.send(sealed(near, { id: envelopeId(), to: far.id, kind: 'ask', at: Date.now(), ttl: 60_000, body: `question ${round}` }))).toBe('delivered')
    expect(seen.dials).toBe(round)
  }
  expect(got).toEqual(['question 1', 'question 2', 'question 3'])
  expect(Date.now() - from).toBeLessThan(AGAIN_MS)
  await a.close()
  await running.close()
})

it('the moment a session ends the link is told to stand by for that peer with its saved route, and not for a peer no longer allowed, a session that was replaced, or after the relay closed', async () => {
  const hub = pairedHub(), near = await keyOf(), far = await keyOf()
  const { relay: a, seen } = watched(hub, '127.0.0.1', near)
  const pair = async () => { const one = lanAt(hub, '127.0.0.2', far); one.allow([near.id]); await paired(a, near, one, far); return one }
  a.allow([far.id])
  const first = await pair()
  expect(seen.standby).toEqual([])
  const second = await pair()
  await vi.waitFor(() => expect(first.session(near.id)).toBeUndefined())
  expect(seen.standby).toEqual([])
  await second.close()
  await vi.waitFor(() => expect(seen.standby).toEqual(['127.0.0.2']))
  const removed = await pair()
  a.allow([])
  await removed.close()
  await vi.waitFor(() => expect(a.session(far.id)).toBeUndefined())
  a.allow([far.id])
  const last = await pair()
  await a.close()
  await last.close()
  expect(seen.standby).toEqual(['127.0.0.2'])
  expect(seen.dials).toBe(0)
})
