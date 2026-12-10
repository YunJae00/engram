import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fakeClock } from '../../../apps/desktop/test/helpers/fake-clock.js'
import { envelopeId, memoryHub, memoryRelay, PING_MISSES, PONG_MS, presence, sealed, type Envelope, type Here, type Identity, type Relay } from '../src/index.js'
import { keyOf } from './relay-contract.js'

const PING_MS = 15_000
beforeEach(() => { fakeClock() })
afterEach(() => { vi.useRealTimers() })

async function pair(answer: { pong: boolean; lateMs?: number } = { pong: true }) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const hub = memoryHub(), near = memoryRelay(hub, { holds: false, private: false, pingMs: PING_MS }), far = memoryRelay(hub, { holds: false, private: false, pingMs: PING_MS })
  const me = await keyOf(), other = await keyOf()
  const pings: Envelope[] = [], flips: Here[] = [], saved: string[] = []
  near.allow([other.id]); far.allow([me.id])
  await far.open(other.id, async envelope => {
    if (envelope.kind !== 'ping') return
    pings.push(envelope)
    if (!answer.pong) return
    const pong = () => void far.send(sealed(other, { id: envelopeId(), to: me.id, kind: 'pong', re: envelope.id, at: Date.now(), ttl: 0, body: '' }))
    if (answer.lateMs) setTimeout(pong, answer.lateMs)
    else pong()
  })
  const watch = presence({ relay: near, me, now: () => new Date(), peers: async () => [other.id], changed: (_peer, here) => flips.push(here), saw: seen => { saved.push(seen.get(other.id)!) } })
  await near.open(me.id, async envelope => watch.heard(envelope))
  await vi.advanceTimersByTimeAsync(0)
  return { watch, me, other, pings, flips, saved, answer }
}

it('a friend goes off at exactly the third ping in a row with no answer, not at the second', async () => {
  const { watch, other, flips, answer } = await pair()
  expect(watch.state(other.id)).toBe('online')
  answer.pong = false
  await vi.advanceTimersByTimeAsync(PING_MS * 2 + PONG_MS)
  expect(watch.state(other.id)).toBe('online')
  await vi.advanceTimersByTimeAsync(PING_MS - 1)
  expect(watch.state(other.id)).toBe('online')
  await vi.advanceTimersByTimeAsync(1)
  expect(watch.state(other.id)).toBe('offline')
  expect(flips).toEqual(['online', 'offline'])
  watch.close()
})

it('any signed envelope from a friend turns it on at once, and a pong past three seconds does not count for its ping but still turns it on', async () => {
  const { watch, other, flips } = await pair({ pong: true, lateMs: PONG_MS + 500 })
  expect(watch.state(other.id)).toBe('offline')
  await vi.advanceTimersByTimeAsync(PONG_MS)
  expect(watch.state(other.id)).toBe('offline')
  await vi.advanceTimersByTimeAsync(500)
  expect(watch.state(other.id)).toBe('online')
  watch.close()
  const fresh = await pair({ pong: false })
  expect(fresh.watch.state(fresh.other.id)).toBe('offline')
  fresh.watch.heard(sealed(fresh.other, { id: envelopeId(), to: fresh.me.id, kind: 'card', at: Date.now(), ttl: 0, body: '{}' }))
  expect(fresh.watch.state(fresh.other.id)).toBe('online')
  fresh.watch.close()
  expect(flips).toEqual(['online'])
})

it('a friend that stays on has its last answer time handed out every ping period, so a restart while it is on never shows an hours-old time once it goes off', async () => {
  const { watch, other, flips, saved, answer } = await pair()
  const first = saved.at(-1)!
  await vi.advanceTimersByTimeAsync(PING_MS * 4)
  expect(flips).toEqual(['online'])
  expect(saved).toHaveLength(5)
  expect(Date.parse(saved.at(-1)!) - Date.parse(first)).toBe(PING_MS * 4)
  answer.pong = false
  const last = saved.at(-1)
  await vi.advanceTimersByTimeAsync(PING_MS * PING_MISSES + PONG_MS)
  expect(watch.state(other.id)).toBe('offline')
  expect(saved.at(-1)).toBe(last)
  watch.close()
})

it('a poke answers within three seconds and counts as one ping, and waking from sleep pokes every friend', async () => {
  const { watch, other, pings, answer } = await pair({ pong: false })
  const started = Date.now()
  let said: Here | undefined
  void watch.poke(other.id).then(here => { said = here })
  await vi.advanceTimersByTimeAsync(PONG_MS)
  expect(said).toBe('offline')
  expect(Date.now() - started).toBeLessThanOrEqual(PONG_MS)
  answer.pong = true
  const before = pings.length
  watch.wake()
  await vi.advanceTimersByTimeAsync(0)
  expect(pings.length).toBe(before + 1)
  expect(watch.state(other.id)).toBe('online')
  watch.close()
})

it('fifty friends cost fifty pings a period and nothing more', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const me = await keyOf(), friends = Array.from({ length: 50 }, (_, n) => `${n}`.padStart(64, '0'))
  const sent: Envelope[] = []
  const relay: Relay = { traits: { holds: false, private: false, pingMs: PING_MS, bodyBytes: 1_000 }, open: async () => {}, allow: () => {}, send: async envelope => { sent.push(envelope); return 'unreachable' }, invite: async () => { throw new Error('no') }, accept: async () => 'unreachable', close: async () => {} }
  const watch = presence({ relay, me: me as Identity, now: () => new Date(), peers: async () => friends, changed: () => {}, saw: () => {} })
  await vi.advanceTimersByTimeAsync(PING_MS * 3 - 1)
  expect(sent).toHaveLength(150)
  expect(new Set(sent.map(one => one.to)).size).toBe(50)
  expect(sent.every(one => one.kind === 'ping' && one.ttl === 0)).toBe(true)
  watch.close()
  await vi.advanceTimersByTimeAsync(PING_MS * PING_MISSES)
  expect(sent).toHaveLength(150)
})

it('pokes that overlap share one ping, so a burst of pokes counts one miss and never turns a friend off early', async () => {
  const { watch, other, pings, flips, answer } = await pair()
  expect(watch.state(other.id)).toBe('online')
  answer.pong = false
  const before = pings.length
  const burst = Promise.all(Array.from({ length: PING_MISSES * 4 }, () => watch.poke(other.id)))
  await vi.advanceTimersByTimeAsync(PONG_MS)
  expect(await burst).toEqual(Array.from({ length: PING_MISSES * 4 }, () => 'online'))
  expect(pings.length - before).toBe(1)
  expect(flips).toEqual(['online'])
  watch.close()
})
