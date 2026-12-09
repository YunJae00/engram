import { expect, it } from 'vitest'
import { envelopeId, memoryHub, memoryRelay, sealed, verified } from '../src/index.js'
import { keyOf, relayContract } from './relay-contract.js'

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
