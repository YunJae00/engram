import { beforeEach, describe, expect, it } from 'vitest'
import { fakeClock } from '../../../apps/desktop/test/helpers/fake-clock.js'
import { envelopeId, identity, sealed, type Envelope, type EnvelopeKind, type FriendSecrets, type Identity, type PeerId, type Relay } from '../src/index.js'

export interface Trio { a: Relay; b: Relay; c: Relay; ids: { a: Identity; b: Identity; c: Identity }; cut(peer: PeerId): void; heal(peer: PeerId): void }

export const keyOf = async (): Promise<Identity> => {
  const kept = new Map<string, string>()
  const store: FriendSecrets = { get: async key => kept.get(key), set: async (key, value) => { kept.set(key, value) }, delete: async key => { kept.delete(key) } }
  const made = await identity(store, true)
  if (!made || made === 'no_secure_storage') throw new Error('no key')
  return made
}

const letter = (from: Identity, to: Identity, body: string, options: { kind?: EnvelopeKind; ttl?: number } = {}): Envelope => sealed(from, { id: envelopeId(), to: to.id, kind: options.kind ?? 'ask', at: Date.now(), ttl: options.ttl ?? 60_000, body })

async function opened(trio: Trio, handlers: Partial<Record<'a' | 'b' | 'c', (envelope: Envelope) => Promise<void>>> = {}): Promise<Record<'a' | 'b' | 'c', Envelope[]>> {
  const got: Record<'a' | 'b' | 'c', Envelope[]> = { a: [], b: [], c: [] }
  for (const name of ['a', 'b', 'c'] as const) {
    trio[name].allow((['a', 'b', 'c'] as const).filter(other => other !== name).map(other => trio.ids[other].id))
    await trio[name].open(trio.ids[name].id, async envelope => { await handlers[name]?.(envelope); got[name].push(envelope) })
  }
  return got
}
const until = async (done: () => boolean) => { const end = Date.now() + 5_000; while (!done() && Date.now() < end) await new Promise(next => setTimeout(next, 5)) }

export function relayContract(name: string, make: () => Promise<Trio>): void {
  describe(`relay contract: ${name}`, () => {
    beforeEach(() => { fakeClock() })

    it('says delivered only after the handler resolved, and a handler that throws leaves the envelope unacknowledged and held when the relay holds', async () => {
      const trio = await make()
      let release!: () => void, fail = true
      const gate = new Promise<void>(done => { release = done })
      const got = await opened(trio, { b: async envelope => { if (envelope.body === 'first') await gate; else if (fail) { fail = false; throw new Error('busy') } } })
      let settled = false
      const first = trio.a.send(letter(trio.ids.a, trio.ids.b, 'first')).then(sent => { settled = true; return sent })
      await new Promise(next => setTimeout(next, 30))
      expect(settled).toBe(false)
      release()
      expect(await first).toBe('delivered')
      const second = await trio.a.send(letter(trio.ids.a, trio.ids.b, 'second'))
      expect(second).toBe(trio.a.traits.holds ? 'held' : 'unreachable')
      if (trio.a.traits.holds) { trio.heal(trio.ids.b.id); await until(() => got.b.length === 2); expect(got.b.map(one => one.body)).toEqual(['first', 'second']) }
      else expect(got.b.map(one => one.body)).toEqual(['first'])
    })

    it('hands one pair\'s envelopes over in the order sent and one at a time, while another pair runs beside it', async () => {
      const trio = await make()
      const inside = new Map<string, number>()
      let most = 0
      const got = await opened(trio, { b: async envelope => { const now = (inside.get(envelope.from) ?? 0) + 1; inside.set(envelope.from, now); most = Math.max(most, now); await new Promise(next => setTimeout(next, 1)); inside.set(envelope.from, inside.get(envelope.from)! - 1) } })
      const sends = Array.from({ length: 100 }, (_, n) => [trio.a.send(letter(trio.ids.a, trio.ids.b, `${n}`)), trio.c.send(letter(trio.ids.c, trio.ids.b, `c${n}`))]).flat()
      expect(new Set(await Promise.all(sends))).toEqual(new Set(['delivered']))
      expect(got.b.filter(one => one.from === trio.ids.a.id).map(one => one.body)).toEqual(Array.from({ length: 100 }, (_, n) => `${n}`))
      expect(got.b.filter(one => one.from === trio.ids.c.id).map(one => one.body)).toEqual(Array.from({ length: 100 }, (_, n) => `c${n}`))
      expect(most).toBe(1)
    })

    it('never changes an envelope it carries, however often the same one is sent', async () => {
      const trio = await make()
      const got = await opened(trio)
      const one = letter(trio.ids.a, trio.ids.b, '같은 편지')
      await trio.a.send(one)
      await trio.a.send(one)
      expect(got.b.length).toBeGreaterThan(0)
      expect(got.b.length).toBeLessThanOrEqual(2)
      for (const seen of got.b) expect(seen).toEqual(one)
    })

    it('reports a cut peer as unreachable, or held when it holds, within five seconds and without throwing', async () => {
      const trio = await make()
      await opened(trio)
      trio.cut(trio.ids.b.id)
      const started = Date.now()
      expect(await trio.a.send(letter(trio.ids.a, trio.ids.b, '거기 있어요?'))).toBe(trio.a.traits.holds ? 'held' : 'unreachable')
      expect(Date.now() - started).toBeLessThan(5_000)
    })

    it('keeps for a cut peer only what may be kept: in order after it heals, never past its time, never a zero-time envelope, and past fifty says not now, so the sender keeps it', async () => {
      const trio = await make()
      if (!trio.a.traits.holds) return
      const got = await opened(trio)
      trio.cut(trio.ids.b.id)
      expect(await trio.a.send(letter(trio.ids.a, trio.ids.b, 'ping', { kind: 'ping', ttl: 0 }))).toBe('unreachable')
      expect(await trio.a.send(letter(trio.ids.a, trio.ids.b, 'short', { ttl: 10 }))).toBe('held')
      for (let n = 0; n < 49; n++) expect(await trio.a.send(letter(trio.ids.a, trio.ids.b, `${n}`))).toBe('held')
      expect(await trio.a.send(letter(trio.ids.a, trio.ids.b, 'over'))).toBe('unreachable')
      await new Promise(next => setTimeout(next, 30))
      trio.heal(trio.ids.b.id)
      await until(() => got.b.length === 49)
      expect(got.b.map(one => one.body)).toEqual(Array.from({ length: 49 }, (_, n) => `${n}`))
    })

    it('drops what comes from a peer outside the allowed list, and a third peer sees none of the traffic between two others', async () => {
      const trio = await make()
      const got = await opened(trio)
      trio.b.allow([trio.ids.c.id])
      await trio.a.send(letter(trio.ids.a, trio.ids.b, '들어가도 돼요?'))
      await trio.a.send(letter(trio.ids.a, trio.ids.c, '안녕하세요'))
      await new Promise(next => setTimeout(next, 30))
      expect(got.b).toEqual([])
      expect(got.c.map(one => one.body)).toEqual(['안녕하세요'])
      trio.b.allow([trio.ids.a.id, trio.ids.c.id])
      expect(await trio.a.send(letter(trio.ids.a, trio.ids.b, '이제는요?'))).toBe('delivered')
      expect(got.c.map(one => one.body)).toEqual(['안녕하세요'])
    })

    it('keeps a held envelope for a peer that opens before it allows the sender, and hands it over once allowed, never acknowledging it unread', async () => {
      const trio = await make()
      if (!trio.a.traits.holds) return
      const got: Envelope[] = []
      trio.a.allow([trio.ids.b.id])
      await trio.a.open(trio.ids.a.id, async () => {})
      expect(await trio.a.send(letter(trio.ids.a, trio.ids.b, '내일 자료 보내 줄 수 있어요?'))).toBe('held')
      await trio.b.open(trio.ids.b.id, async envelope => { got.push(envelope) })
      await new Promise(next => setTimeout(next, 30))
      expect(got).toEqual([])
      trio.b.allow([trio.ids.c.id])
      await new Promise(next => setTimeout(next, 30))
      expect(got).toEqual([])
      trio.b.allow([trio.ids.a.id])
      await until(() => got.length === 1)
      expect(got.map(one => one.body)).toEqual(['내일 자료 보내 줄 수 있어요?'])
    })

    it('refuses a body over its size', async () => {
      const trio = await make()
      await opened(trio)
      expect(await trio.a.send(letter(trio.ids.a, trio.ids.b, 'x'.repeat(trio.a.traits.bodyBytes + 1)))).toBe('refused')
    })

    it('joins two peers by invite, accept and finish, and a finished or dropped invite cannot be finished again', async () => {
      const trio = await make()
      await opened(trio)
      const pairing = await trio.a.invite()
      const accepted = await trio.c.accept(pairing.offer, trio.ids.a.id)
      if (accepted === 'unreachable') throw new Error('unreachable')
      expect(await pairing.finish(accepted.answer, trio.ids.c.id)).toBe(true)
      expect(await accepted.joined).toBe(true)
      expect(await pairing.finish(accepted.answer, trio.ids.c.id)).toBe(false)
      const dropped = await trio.a.invite()
      const late = await trio.c.accept(dropped.offer, trio.ids.a.id)
      dropped.drop()
      expect(late === 'unreachable' ? false : await dropped.finish(late.answer, trio.ids.c.id)).toBe(false)
    })

    it('rejects a send after close, and closing twice is fine', async () => {
      const trio = await make()
      await opened(trio)
      await trio.a.close()
      await trio.a.close()
      await expect(trio.a.send(letter(trio.ids.a, trio.ids.b, '늦었어요'))).rejects.toThrow()
    })
  })
}
