import { beforeAll, expect, it, vi } from 'vitest'
import type { LinkCall, LinkPost } from '../src/shared/friend-link.js'

const later = (work: () => void) => setTimeout(work, 0)
const request = <T>(result: T) => { const one: { result?: T; onsuccess?: () => void } = {}; later(() => { one.result = result; one.onsuccess?.() }); return one }
const store = { get: () => request(undefined), put: () => request(undefined) }

class FakeChannel extends EventTarget { readyState = 'connecting' }
class FakeConnection extends EventTarget {
  static all: FakeConnection[] = []
  static generateCertificate = async () => ({ expires: Date.now() + 1e10, getFingerprints: () => [{ value: 'AB:CD:EF' }] })
  iceGatheringState = 'complete'
  connectionState = 'new'
  localDescription?: { sdp: string }
  signaled: string[] = []
  from = ''
  polls = 0
  knownAfter = 0
  dc = new FakeChannel()
  constructor() { super(); FakeConnection.all.push(this) }
  createDataChannel() { return this.dc }
  async createOffer() { return { sdp: 'a=ice-ufrag:x\r\na=ice-pwd:y\r\n' } }
  async createAnswer() { return { sdp: 'a=ice-ufrag:x\r\na=ice-pwd:y\r\n' } }
  async setLocalDescription(one: { sdp: string }) { this.localDescription = one }
  async setRemoteDescription(one: { sdp: string }) { this.signaled.push(...one.sdp.split('\r\n').filter(line => line.startsWith('a=candidate:')).map(line => line.slice(2))) }
  async addIceCandidate(one: { candidate: string }) { this.signaled.push(one.candidate) }
  async getStats() {
    const polls = ++this.polls, known = polls > this.knownAfter && this.signaled.some(line => line.split(' ')[4] === this.from)
    return new Map<string, unknown>([['t', { type: 'transport', selectedCandidatePairId: 'p' }], ['p', { type: 'candidate-pair', state: 'succeeded', remoteCandidateId: 'r' }], ['r', {}], ['q', { type: 'candidate-pair', state: polls > this.knownAfter + 3 ? 'failed' : 'in-progress', remoteCandidateId: 's' }], ['s', { address: this.signaled[0]?.split(' ')[4] }], ...known ? [['h', { type: 'candidate-pair', state: 'succeeded', remoteCandidateId: 'v' }], ['v', { address: this.from }]] as [string, unknown][] : []])
  }
}

const posts: LinkPost[] = []
let send: (call: LinkCall) => void = () => {}
beforeAll(async () => {
  Object.assign(globalThis, {
    RTCPeerConnection: FakeConnection,
    indexedDB: { open: () => { const one = request({ createObjectStore() {}, transaction: () => ({ objectStore: () => store }), close() {} }); return one } },
    window: { friendLink: { listen: (fn: (call: LinkCall) => void) => { send = fn }, post: (post: LinkPost) => posts.push(post) } },
  })
  await import('../src/renderer/src/friend-link.js')
})

async function reconnect(saved: string, from: string, dial: boolean, knownAfter = 0): Promise<string> {
  const id = Math.random()
  send({ id, op: 'again', peer: { a: saved, f: dial ? 'zzzz' : 'Zm9v' } })
  await vi.waitFor(() => expect(posts.some(post => 'id' in post && post.id === id)).toBe(true))
  const pc = FakeConnection.all.at(-1)!
  pc.from = from
  pc.knownAfter = knownAfter
  pc.dc.dispatchEvent(new Event('open'))
  pc.dc.dispatchEvent(new MessageEvent('message', { data: 'hello' }))
  let opened: Extract<LinkPost, { event: 'open' }> | undefined
  await vi.waitFor(() => expect((opened = posts.find((post): post is Extract<LinkPost, { event: 'open' }> => 'event' in post && post.event === 'open' && post.handle === FakeConnection.all.length))).toBeTruthy())
  await vi.waitFor(() => expect(posts.findIndex(post => 'event' in post && post.event === 'frame' && post.handle === opened!.handle)).toBeGreaterThan(posts.indexOf(opened!)))
  return opened!.remote
}

it('a friend coming back from a network other than the one remembered is reported at the address it actually connects from, so the allowed ranges judge that address', async () => {
  expect(await reconnect('172.20.4.9', '203.0.113.50', false)).toBe('')
  expect(await reconnect('172.20.4.9', '172.20.4.9', false)).toBe('172.20.4.9')
  expect(await reconnect('192.168.31.2', '198.51.100.7', true)).toBe('')
  expect(await reconnect('192.168.31.2', '192.168.31.2', true)).toBe('192.168.31.2')
}, 20_000)

it('a waiting side learns the address of a friend whose check comes late, as long as checks are still running, and stops looking once none is left', async () => {
  const started = performance.now()
  expect(await reconnect('172.20.4.9', '172.20.4.9', false, 40)).toBe('172.20.4.9')
  expect(performance.now() - started).toBeGreaterThan(3_000)
  const unknown = performance.now()
  expect(await reconnect('172.20.4.9', '203.0.113.50', false)).toBe('')
  expect(performance.now() - unknown).toBeLessThan(3_000)
}, 20_000)

it('on a reconnect only the side whose key sorts first dials; the other says it waits and learns the address once the link is open, so two friends coming back at once do not dial past each other', async () => {
  const again = async (f: string) => {
    const id = Math.random()
    send({ id, op: 'again', peer: { a: '10.0.0.8', f } })
    let answered: Extract<LinkPost, { id: number }> | undefined
    await vi.waitFor(() => expect(answered = posts.find((post): post is Extract<LinkPost, { id: number }> => 'id' in post && post.id === id)).toBeTruthy())
    return [FakeConnection.all.at(-1)!.signaled.length > 0, answered!.result?.waits]
  }
  expect(await again('zzzz')).toEqual([true, false])
  expect(await again('AAAA')).toEqual([false, true])
})

it('an offer packs to a few dozen bytes and unpacks to the same offer, keeping at most three addresses in the order given', async () => {
  const { packWire, unpackWire } = await import('../src/main/friend-wire.js')
  const f = Buffer.alloc(32, 5).toString('base64')
  const offer = { u: 'Zq3k', p: 'aB3dE5fG7h+9jK1lM3nO5p/7', f, s: 'active', c: [['10.156.3.4', 47_800], ['fd00:0:0:0:0:0:0:1c', 47_831], ['192.168.0.9', 47_805], ['10.156.3.5', 47_801]] as [string, number][] }
  const wire = packWire(offer)
  expect(Buffer.from(wire, 'base64url').length).toBe(33 + 5 + 25 + 6 + 18 + 6)
  expect(unpackWire(wire)).toEqual({ ...offer, c: [['10.156.3.4', 47_800], ['fd00:0:0:0:0:0:0:1c', 47_831], ['192.168.0.9', 47_805]] })
  expect(unpackWire(packWire({ ...offer, c: [['fe80::1', 47_810], ['host.local', 47_800], ['10.0.0.1', 9]] }))?.c).toEqual([['fe80:0:0:0:0:0:0:1', 47_810]])
  expect(unpackWire(wire.slice(0, -2))).toBeUndefined()
  expect(unpackWire('')).toBeUndefined()
})
