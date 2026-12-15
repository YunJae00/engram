import { afterEach, expect, it, vi } from 'vitest'
import { askDraft, envelopeId, memoryHub, memoryRelay, OUTBOX_MS, sealed, verified, type Envelope, type OutboxEntry } from '../src/index.js'
import { keyOf, relayContract } from './relay-contract.js'
import { fakeClock } from '../../../apps/desktop/test/helpers/fake-clock.js'

for (const holds of [true, false]) relayContract(`memory relay, ${holds ? 'holding' : 'not holding'}`, async () => {
  const hub = memoryHub(), relay = () => memoryRelay(hub, { holds, private: true })
  return { a: relay(), b: relay(), c: relay(), ids: { a: await keyOf(), b: await keyOf(), c: await keyOf() }, cut: peer => hub.cut(peer), heal: peer => hub.heal(peer) }
})

it('an envelope reads back only with the sender\'s key, addressed to me, not from too far ahead, and untouched', async () => {
  const sender = await keyOf(), me = await keyOf(), other = await keyOf(), now = Date.now()
  const one = sealed(sender, { id: envelopeId(), to: me.id, kind: 'ask', at: now, ttl: 1_000, body: '내일 회의 몇 시예요?' })
  expect(verified(JSON.parse(JSON.stringify(one)), sender.key, me.id, now)).toEqual(one)
  expect(verified(one, other.key, me.id, now)).toBeUndefined()
  expect(verified(one, sender.key, other.id, now)).toBeUndefined()
  expect(verified({ ...one, body: '내일 회의 취소예요' }, sender.key, me.id, now)).toBeUndefined()
  expect(verified({ ...one, kind: 'answer' }, sender.key, me.id, now)).toBeUndefined()
  expect(verified(one, sender.key, me.id, now - 3 * 60_000)).toBeUndefined()
  expect(verified({ ...one, id: '../../etc' }, sender.key, me.id, now)).toBeUndefined()
  expect(verified('not an envelope', sender.key, me.id, now)).toBeUndefined()
})

afterEach(() => { vi.useRealTimers() })

it('a question first sent days after it was queued is held for the friend until a week from when it was queued, and not after', async () => {
  fakeClock()
  const queued = Date.UTC(2026, 10, 2, 8, 0), day = 86_400_000
  const me = await keyOf(), friend = await keyOf()
  const reached = async (sentAfter: number, openedAfter: number): Promise<string[]> => {
    const hub = memoryHub(), relay = memoryRelay(hub, { holds: true, private: true }), far = memoryRelay(hub, { holds: true, private: true }), got: string[] = []
    await relay.open(me.id, async () => {})
    relay.allow([friend.id])
    vi.setSystemTime(queued + sentAfter)
    const entry: OutboxEntry = { id: `q${sentAfter}`, friend: friend.id, text: '화분 물 줬어?', from: 'bot', thread: 'bot-b1', at: new Date(queued).toISOString(), state: 'queued' }
    expect(await relay.send(sealed(me, askDraft(entry, [])))).toBe('held')
    vi.setSystemTime(queued + openedAfter)
    await far.open(friend.id, async (envelope: Envelope) => { got.push(envelope.id) })
    far.allow([me.id])
    await new Promise(next => setTimeout(next, 20))
    return got
  }
  expect(await reached(day, OUTBOX_MS - 1)).toEqual([`q${day}`])
  expect(await reached(5 * day, OUTBOX_MS - 1)).toEqual([`q${5 * day}`])
  expect(await reached(5 * day, OUTBOX_MS + 1)).toEqual([])
})
