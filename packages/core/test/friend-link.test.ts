import { randomBytes } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { fakeClock } from '../../../apps/desktop/test/helpers/fake-clock.js'
import { A2A, REPLY_MS, allowedAddress, channelEnd, DEFAULT_RANGES, identity, openSession, pairedHub, pairedTransport, type Channel, type FriendSecrets, type Identity, type Outcome } from '../src/index.js'

const keyOf = async (): Promise<Identity> => {
  const kept = new Map<string, string>()
  const store: FriendSecrets = { get: async key => kept.get(key), set: async (key, value) => { kept.set(key, value) }, delete: async key => { kept.delete(key) } }
  const made = await identity(store, true)
  if (!made || made === 'no_secure_storage') throw new Error('no key')
  return made
}
const loopback = allowedAddress(DEFAULT_RANGES, { loopback: true })
const notShared = async (): Promise<Outcome> => ({ refused: 'not_shared' })

function wire(binding = randomBytes(8).toString('hex'), remotes: [string, string] = ['127.0.0.2', '127.0.0.1']) {
  const seen: [string[], string[]] = [[], []]
  const halves: ReturnType<typeof channelEnd>[] = []
  const shut = () => { for (const half of halves) half.ended() }
  const a = channelEnd(binding, remotes[0], frame => queueMicrotask(() => { seen[1].push(frame); b.deliver(frame) }), shut)
  const b = channelEnd(binding, remotes[1], frame => queueMicrotask(() => { seen[0].push(frame); a.deliver(frame) }), shut)
  halves.push(a, b)
  const closed = [new Promise<void>(done => { const listen = a.channel.listen; a.channel.listen = (f, c) => listen(f, () => { c(); done() }) }), new Promise<void>(done => { const listen = b.channel.listen; b.channel.listen = (f, c) => listen(f, () => { c(); done() }) })]
  return { near: a.channel, far: b.channel, seen, closed }
}

it('two ends that each expect the other\'s key are accepted, and a question comes back not shared with the A2A names pinned', async () => {
  const sodam = await keyOf(), nuri = await keyOf(), { near, far, seen } = wire()
  const asked: string[] = []
  const [a, b] = await Promise.all([openSession(near, sodam, id => id === nuri.id, loopback, notShared), openSession(far, nuri, id => id === sodam.id, loopback, async (_from, text) => { asked.push(text); return { refused: 'not_shared' } })])
  expect(a?.id).toBe(nuri.id)
  expect(b?.id).toBe(sodam.id)
  const sent = await a!.session.send({ id: 'msg-1', text: '의자 다리 몇 개 깎았어?' })
  const task = await a!.session.wait(sent.id)
  expect(task).toMatchObject({ state: 'TASK_STATE_REJECTED', refused: 'not_shared' })
  expect(await a!.session.send({ id: 'msg-1', text: '의자 다리 몇 개 깎았어?' })).toEqual(task)
  expect(asked).toEqual(['의자 다리 몇 개 깎았어?'])
  expect(await a!.session.wait(task.id)).toEqual(task)
  const frames = seen[1].map(frame => JSON.parse(frame)).filter(frame => frame.jsonrpc)
  expect(frames[0]).toMatchObject({ jsonrpc: '2.0', method: 'SendMessage', params: { message: { messageId: 'msg-1', role: 'ROLE_USER', parts: [{ text: '의자 다리 몇 개 깎았어?' }] } } })
  expect(frames.at(-1)).toMatchObject({ method: 'GetTask', params: { id: task.id } })
  const back = seen[0].map(frame => JSON.parse(frame)).filter(frame => frame.jsonrpc)
  expect(back[0].result.task).toMatchObject({ id: task.id, status: { state: 'TASK_STATE_WORKING' } })
  expect(back[1].result.statusUpdate).toMatchObject({ taskId: task.id, status: { state: 'TASK_STATE_REJECTED', message: { role: 'ROLE_AGENT', parts: [{ data: { reason: 'not_shared' } }] } } })
  expect(A2A.final).toContain('TASK_STATE_COMPLETED')
})

it('a hello with a key other than the expected one closes the channel and no later frame is read', async () => {
  const sodam = await keyOf(), nuri = await keyOf(), other = await keyOf(), { near, far, seen, closed } = wire()
  const [a, b] = await Promise.all([openSession(near, sodam, id => id === nuri.id, loopback, notShared), openSession(far, other, id => id === sodam.id, loopback, notShared)])
  await Promise.all(closed)
  expect([a, b]).toEqual([undefined, undefined])
  expect(seen[1].map(frame => Object.keys(JSON.parse(frame))[0])).toEqual(['hello'])
})

it('a stranger whose key no friend has is closed at its hello, and its question is never read', async () => {
  const sodam = await keyOf(), stranger = await keyOf(), { near, far, closed } = wire()
  const asked: string[] = []
  const opened = openSession(near, sodam, () => false, loopback, async (_from, text) => { asked.push(text); return { answer: 'x' } })
  far.listen(() => undefined, () => undefined)
  far.send(JSON.stringify({ hello: { key: stranger.key, nonce: 'n' } }))
  far.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'SendMessage', params: { message: { messageId: 'm', role: 'ROLE_USER', parts: [{ text: '열쇠 어디 있어?' }] } } }))
  expect(await opened).toBeUndefined()
  await Promise.all(closed)
  expect(asked).toEqual([])
})

it('a hello recorded on one channel and replayed on another fails, and so does one with no reply in time', async () => {
  const sodam = await keyOf(), nuri = await keyOf()
  const first = wire()
  await Promise.all([openSession(first.near, sodam, id => id === nuri.id, loopback, notShared), openSession(first.far, nuri, id => id === sodam.id, loopback, notShared)])
  const recorded = first.seen[0].map(frame => JSON.parse(frame)).filter(frame => !frame.jsonrpc)
  const second = wire()
  const opened = openSession(second.near, sodam, id => id === nuri.id, loopback, notShared)
  second.far.listen(() => undefined, () => undefined)
  for (const frame of recorded) second.far.send(JSON.stringify(frame))
  expect(await opened).toBeUndefined()
  const silent = wire()
  silent.far.listen(() => undefined, () => undefined)
  fakeClock()
  const started = Date.now()
  expect(await openSession(silent.near, sodam, () => true, loopback, notShared, 50)).toBeUndefined()
  expect(Date.now() - started).toBe(50)
})

it('a frame over 64 KB closes an accepted channel', async () => {
  const sodam = await keyOf(), nuri = await keyOf(), { near, far, closed } = wire()
  const [a] = await Promise.all([openSession(near, sodam, id => id === nuri.id, loopback, notShared), openSession(far, nuri, id => id === sodam.id, loopback, notShared)])
  expect(a).toBeDefined()
  far.send(JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'GetTask', params: { id: 'x'.repeat(70_000) } }))
  await Promise.all(closed)
})

it('a channel whose other address is outside the range is closed before any hello', async () => {
  const sodam = await keyOf(), { near, far, seen, closed } = wire(undefined, ['192.168.0.7', '127.0.0.1'])
  far.listen(() => undefined, () => undefined)
  expect(await openSession(near, sodam, () => true, loopback, notShared)).toBeUndefined()
  await closed[1]
  expect(seen[1]).toEqual([])
})

it('the paired transport gives two worlds a channel only through addresses both filters allow, and again reaches a world that is on', async () => {
  const hub = pairedHub()
  const shop = pairedTransport(hub, '127.0.0.1', loopback), friend = pairedTransport(hub, '127.0.0.2', loopback)
  const invitation = await shop.invite()
  const accepted = await friend.accept(invitation.offer)
  if (accepted === 'unreachable') throw new Error('unreachable')
  const [mine, theirs] = await Promise.all([invitation.open(accepted.answer), accepted.channel]) as [Channel, Channel]
  expect([mine.remote, theirs.remote, mine.binding === theirs.binding]).toEqual(['127.0.0.2', '127.0.0.1', true])
  const outside = pairedTransport(hub, '10.0.0.9', loopback)
  expect(await outside.accept((await shop.invite()).offer)).toBe('unreachable')
  const appOnly = pairedTransport(hub, '127.0.0.3', allowedAddress(DEFAULT_RANGES))
  expect(await appOnly.accept((await shop.invite()).offer)).toBe('unreachable')
  const came: Channel[] = []
  friend.incoming(channel => came.push(channel))
  const back = await shop.again(shop.next(mine))
  expect(back).not.toBe('unreachable')
  expect(came).toHaveLength(1)
  hub.off('127.0.0.2')
  expect(await shop.again('127.0.0.2')).toBe('unreachable')
})

it('a question with files goes as one text part and A2A 1.0 file parts (raw base64 and filename) in pieces of at most 64 KB, and arrives with the same bytes', async () => {
  const sodam = await keyOf(), nuri = await keyOf(), { near, far, seen } = wire()
  const got: { text: string; files: { name: string; bytes: Buffer }[] }[] = []
  const [a] = await Promise.all([openSession(near, sodam, id => id === nuri.id, loopback, notShared), openSession(far, nuri, id => id === sodam.id, loopback, async (_from, text, _waiting, files) => { got.push({ text, files }); return { answer: '받았어요.' } })])
  const plan = randomBytes(400 * 1024), note = Buffer.from('선반 폭 87센티')
  const sent = await a!.session.send({ id: 'with-files', text: '도면 봐 줄래?', files: [{ name: '도면.png', bytes: plan }, { name: '메모.txt', bytes: note }] })
  expect((await a!.session.wait(sent.id)).answer).toBe('받았어요.')
  expect(got).toHaveLength(1)
  expect(got[0]!.text).toBe('도면 봐 줄래?')
  expect(got[0]!.files.map(one => [one.name, one.bytes.equals(one.name === '도면.png' ? plan : note)])).toEqual([['도면.png', true], ['메모.txt', true]])
  const out = seen[1].map(frame => JSON.parse(frame))
  expect(seen[1].every(frame => Buffer.byteLength(frame) <= 65_536)).toBe(true)
  const pieces = out.filter(frame => frame.piece)
  expect(pieces.length).toBeGreaterThan(1)
  const whole = JSON.parse(pieces.sort((x, y) => x.piece.n - y.piece.n).map(frame => frame.piece.data).join(''))
  expect(whole).toMatchObject({ jsonrpc: '2.0', method: 'SendMessage', params: { message: { messageId: 'with-files', role: 'ROLE_USER', parts: [{ text: '도면 봐 줄래?' }, { raw: plan.toString('base64'), filename: '도면.png' }, { raw: note.toString('base64'), filename: '메모.txt' }] } } })
})

it('a joined message over 1.5 MB closes the channel, so does one not complete in 30 s, and a piece before the hello is not read', async () => {
  const sodam = await keyOf(), nuri = await keyOf()
  const big = wire()
  const asked: string[] = []
  const [x] = await Promise.all([openSession(big.near, sodam, id => id === nuri.id, loopback, notShared), openSession(big.far, nuri, id => id === sodam.id, loopback, async (_from, text) => { asked.push(text); return { answer: 'x' } })])
  const send = x!.session.send({ id: 'huge', text: '큰 파일', files: [{ name: 'a.txt', bytes: randomBytes(1_300_000) }] }).catch(() => 'closed')
  await Promise.all(big.closed)
  expect(await send).toBe('closed')
  expect(asked).toEqual([])
  const slow = wire()
  const [y] = await Promise.all([openSession(slow.near, sodam, id => id === nuri.id, loopback, notShared), openSession(slow.far, nuri, id => id === sodam.id, loopback, notShared)])
  expect(y).toBeDefined()
  const { vi } = await import('vitest')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  slow.far.send(JSON.stringify({ piece: { id: 'p', n: 0, of: 2, data: '{"jsonrpc":' } }))
  await vi.advanceTimersByTimeAsync(30_001)
  vi.useRealTimers()
  await Promise.all(slow.closed)
  const early = wire()
  const opened = openSession(early.near, sodam, () => true, loopback, notShared)
  early.far.listen(() => undefined, () => undefined)
  early.far.send(JSON.stringify({ piece: { id: 'q', n: 0, of: 1, data: '{}' } }))
  expect(await opened).toBeUndefined()
})

it('a link that stops answering is closed by the first question or state check it leaves unanswered, so the asking side reaches the friend again instead of waiting on a dead link', async () => {
  for (const ask of ['send', 'wait'] as const) {
    const sodam = await keyOf(), nuri = await keyOf(), { near, far, closed } = wire()
    const [a] = await Promise.all([openSession(near, sodam, id => id === nuri.id, loopback, notShared), openSession(far, nuri, id => id === sodam.id, loopback, notShared)])
    far.listen(() => undefined, () => undefined)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const asked = (ask === 'send' ? a!.session.send({ id: 'm', text: '선반 다 칠했어요?' }) : a!.session.wait('t')).then(() => 'answered', (error: Error) => error.message)
    await vi.advanceTimersByTimeAsync(REPLY_MS - 1)
    let shut = false
    void a!.session.closed.then(() => { shut = true })
    await vi.advanceTimersByTimeAsync(0)
    expect(shut, ask).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    vi.useRealTimers()
    expect(await asked, ask).toBe('closed')
    await Promise.all(closed)
  }
})

it('a link that answers keeps its session open past the reply window', async () => {
  const sodam = await keyOf(), nuri = await keyOf(), { near, far } = wire()
  const [a] = await Promise.all([openSession(near, sodam, id => id === nuri.id, loopback, notShared), openSession(far, nuri, id => id === sodam.id, loopback, notShared)])
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const sent = await a!.session.send({ id: 'm', text: '못은 몇 개 남았어요?' })
  let shut = false
  void a!.session.closed.then(() => { shut = true })
  await vi.advanceTimersByTimeAsync(REPLY_MS * 3)
  vi.useRealTimers()
  expect(sent.state).toBeTruthy()
  expect(shut).toBe(false)
})
