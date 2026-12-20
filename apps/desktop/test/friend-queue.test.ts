import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { changeFriends, createBot, envelopeId, HELD_MAX, RATE_MINUTE, sealed, dropExchanges, dropOutbox, localDay, OUTBOX_OPEN, RATE_DAY, identity, initVault, isOpen, loadBots, memoryHub, memoryRelay, pairedHub, pairedTransport, readBotTranscript, readExchanges, readFriends, readInbox, readOutbox, type Engine, type FriendFile, type FriendSecrets, type Identity, type MemoryHub, type Relay, type ToolSessionJob, type VaultPaths } from 'core'
import { memorySecrets } from '../src/main/connectors.js'
import { friendDesk, roomOf, type Desk, type FilePort } from '../src/main/friends.js'
import { stateTurn } from '../src/shared/rooms.js'

type Mode = { holds: boolean; private: boolean; twice?: boolean }
type Script = (question: string) => Promise<string>
interface End { name: string; paths: VaultPaths; secrets: FriendSecrets; desk: Desk; done: string[]; started: string[]; store: Map<string, FriendFile> }

const open = new Set<Desk>()
afterEach(async () => { await Promise.all([...open].map(desk => desk.close())); open.clear(); clock.shift = 0; clock.twice = false })

const files = (store: Map<string, FriendFile>): FilePort => ({
  save: async (name, bytes) => { const id = `${randomUUID()}-${name}`; store.set(id, { name, bytes: Buffer.from(bytes) }); return id },
  bytes: async id => store.get(id)!,
  text: async id => store.get(id)!.bytes.toString('utf8'),
})
const engineOf = (end: () => End, script: Script): Engine => ({
  id: 'claude', desktopToolIsolation: true, detect: async () => ({ installed: true, loggedIn: true }), run: async function* () { yield { type: 'result', text: '' } },
  runTools: async (job: ToolSessionJob) => {
    const question = job.prompt.match(/[가-힣][^\n<>]*\?/)?.[0] ?? job.prompt
    end().started.push(question)
    const answer = await script(question)
    end().done.push(question)
    return { answer }
  },
}) as unknown as Engine
const clock = { shift: 0, twice: false }
const relayOf = (hub: MemoryHub, mode: Mode) => () => {
  const relay = memoryRelay(hub, mode)
  const send: Relay['send'] = async envelope => { if (mode.twice || clock.twice) await relay.send(envelope); return relay.send(envelope) }
  return { ...relay, traits: relay.traits, send, session: () => undefined, drop: () => {} }
}

async function start(hub: MemoryHub, mode: Mode, name: string, script: Script, from?: End, ready: Promise<void> = Promise.resolve()): Promise<End> {
  const paths = from?.paths ?? await initVault(join(await realpath(await mkdtemp(resolve('tmp/friend-queue-'))), 'vault'), { git: false })
  if (!from) await createBot(paths, { name })
  const end: End = { name, paths, secrets: from?.secrets ?? memorySecrets(), done: from?.done ?? [], started: from?.started ?? [], store: from?.store ?? new Map(), desk: undefined as unknown as Desk }
  end.desk = friendDesk({
    paths, secrets: end.secrets, person: name, loopback: true, files: files(end.store), relay: relayOf(hub, mode), now: () => new Date(Date.now() + clock.shift),
    transport: allowed => pairedTransport(pairedHub(), '127.0.0.1', allowed),
    answer: { engine: async () => { await ready; return { engine: engineOf(() => end, script), guided: false } }, owner: async () => 'cancel' },
  })
  open.add(end.desk)
  await end.desk.ready
  return end
}
const stop = async (end: End) => { open.delete(end.desk); await end.desk.close() }

async function pair(hub: MemoryHub, mode: Mode, script: Script) {
  const a = await start(hub, mode, '하율', async () => '네.'), b = await start(hub, mode, '도담', script)
  const { link } = await a.desk.invite() as { link: string }
  const said = await b.desk.accept(link) as { reply: string }
  if (!said.reply) throw new Error(JSON.stringify(said))
  const { reply } = said
  await a.desk.accept(reply)
  await vi.waitFor(async () => expect((await readFriends(b.paths)).friends[0]?.status).toBe('active'))
  for (const [near, far] of [[a, b], [b, a]] as const) {
    const box = (await identity(far.secrets, false) as { box: string }).box, lead = (await loadBots(far.paths)).find(bot => bot.primary)!
    await changeFriends(near.paths, friends => { friends[0]!.card = { bots: [{ id: lead.id, name: lead.name, lead: true }], scopes: ['work'], box } })
  }
  const friendOf = async (end: End) => (await readFriends(end.paths)).friends[0]!
  return { a, b, room: roomOf(await friendOf(a)), back: roomOf(await friendOf(b)) }
}
const answers = async (end: End, room: string) => (await readBotTranscript(end.paths, room)).filter(turn => turn.role === 'assistant' && turn.text).map(turn => turn.text)
const heard = async (end: End) => (await Promise.all((await loadBots(end.paths)).map(async bot => (await readBotTranscript(end.paths, bot.id)).flatMap(turn => turn.heard ? [{ question: turn.heard.question, state: turn.heard.state, answer: turn.heard.answer }] : [])))).flat()
const drained = async (end: End) => !(await readOutbox(end.paths)).some(isOpen)
const settledBoth = async (a: End, b: End, room: string, back: string) => {
  await vi.waitFor(async () => {
    await a.desk.poke(room)
    await b.desk.poke(back)
    expect(await drained(a)).toBe(true)
    expect((await readInbox(b.paths)).every(one => one.state !== 'received' && one.acked)).toBe(true)
  }, { timeout: 8_000, interval: 30 })
}
const echo: Script = async question => `${question.replace(/\?$/, '')} 답이에요.`
const statuses = async (end: End, room: string) => {
  const turns = await readBotTranscript(end.paths, room)
  return turns.filter(one => one.role === 'user').map(question => { const last = turns.filter(one => one.role === 'assistant' && one.turn === question.turn).at(-1); return last && (stateTurn(last) ?? 'answered') })
}
const MODES: Mode[] = [{ holds: false, private: true }, { holds: true, private: true }, { holds: false, private: false }, { holds: true, private: false }]
const label = (mode: Mode) => `${mode.holds ? 'holding' : 'not holding'}, ${mode.private ? 'private' : 'sealed'}${mode.twice ? ', every envelope twice' : ''}`

for (const mode of [...MODES, { holds: false, private: true, twice: true }, { holds: true, private: false, twice: true }]) {
  it(`questions asked while the far end is off wait as queued and are answered once each, in the order asked, when it is back (${label(mode)})`, async () => {
    const hub = memoryHub()
    const paired = await pair(hub, mode, echo)
    const { a, room, back } = paired
    let { b } = paired
    await stop(b)
    for (let n = 0; n < 3; n++) await a.desk.poke(room)
    for (const text of ['창문 몇 개 갈았어?', '현관 페인트는 마른 거야?', '지붕 견적은 나왔어?']) await a.desk.send(room, text)
    await vi.waitFor(async () => expect(await statuses(a, room)).toEqual(['queued', 'queued', 'queued']))
    await vi.waitFor(async () => expect((await readOutbox(a.paths)).map(one => one.state)).toEqual(mode.holds ? ['sent', 'sent', 'sent'] : ['queued', 'queued', 'queued']))
    b = await start(hub, mode, '도담', echo, b)
    await settledBoth(a, b, room, back)
    expect(await statuses(a, room)).toEqual(['answered', 'answered', 'answered'])
    expect(await answers(a, room)).toEqual(['창문 몇 개 갈았어 답이에요.', '현관 페인트는 마른 거야 답이에요.', '지붕 견적은 나왔어 답이에요.'])
    expect(b.done).toEqual(['창문 몇 개 갈았어?', '현관 페인트는 마른 거야?', '지붕 견적은 나왔어?'])
    expect((await readExchanges(a.paths)).map(one => one.state)).toEqual(['answered', 'answered', 'answered'])
    expect((await readExchanges(b.paths)).map(one => one.state)).toEqual(['answered', 'answered', 'answered'])
  })
}

for (const mode of MODES) {
  it(`files at the size limits either reach the friend and are answered, or are refused with the file chip before anything waits; a question that cannot fit the link is never queued and never closed as unanswered (${label(mode)})`, async () => {
    const hub = memoryHub()
    const { a, b, room } = await pair(hub, mode, async () => '다 받았어요.')
    const ids = ['도면.txt', '견적.txt', '일정.txt'].map(name => { const id = `${randomUUID()}-${name}`; a.store.set(id, { name, bytes: Buffer.alloc(349_525, 0x37) }); return id })
    await a.desk.send(room, '세 파일 다 열려?', ids)
    if (mode.private) {
      await vi.waitFor(async () => expect(await answers(a, room)).toEqual(['다 받았어요.']), { timeout: 8_000 })
      expect([...b.store.values()].map(one => one.bytes.length)).toEqual([349_525, 349_525, 349_525])
    } else {
      expect(await statuses(a, room)).toEqual(['file_refused'])
      expect(await readOutbox(a.paths)).toEqual([])
      expect(b.started).toEqual([])
    }
    expect((await readExchanges(a.paths)).map(one => one.state)).not.toContain('no_answer')
  })
}

const RESTARTS = ['asker before delivery', 'asker after delivery', 'asker after the answer was made but before it arrived', 'answerer before answering', 'answerer mid-answer', 'answerer after answering before the ack'] as const
for (const mode of MODES) for (const when of RESTARTS) {
  it(`a restart of the ${when} still gives one answer turn, one finished answer step and one log line on each side (${label(mode)})`, async () => {
    const hub = memoryHub()
    let gate: () => void = () => {}
    const held = new Promise<void>(done => { gate = done })
    const slow = when === 'answerer mid-answer' || when.startsWith('asker after')
    const script: Script = async question => { if (slow) await held; return `${question.replace(/\?$/, '')} 답이에요.` }
    const paired = await pair(hub, mode, script)
    const { room, back } = paired
    let { a, b } = paired
    if (when === 'answerer before answering') { await stop(b); b = await start(hub, mode, '도담', script, b, held) }
    const aId = (await identity(a.secrets, false) as { id: string }).id, bId = (await readFriends(a.paths)).friends[0]!.id
    if (when === 'asker before delivery') { await stop(b); for (let n = 0; n < 3; n++) await a.desk.poke(room) }
    await a.desk.send(room, '마루 바닥 니스는 몇 번 칠했어?')
    if (when === 'asker before delivery') { await stop(a); b = await start(hub, mode, '도담', script, b); a = await start(hub, mode, '하율', async () => '네.', a) }
    if (when === 'asker after delivery') { await vi.waitFor(() => expect(b.started).toHaveLength(1)); await stop(a); gate(); await vi.waitFor(async () => expect((await readInbox(b.paths))[0]?.state).toBe('answered')); a = await start(hub, mode, '하율', async () => '네.', a) }
    if (when === 'asker after the answer was made but before it arrived') { await vi.waitFor(() => expect(b.started).toHaveLength(1)); hub.cut(aId); gate(); await vi.waitFor(async () => expect((await readInbox(b.paths))[0]?.state).toBe('answered')); await stop(a); hub.heal(aId); a = await start(hub, mode, '하율', async () => '네.', a) }
    if (when === 'answerer before answering') { await vi.waitFor(async () => expect((await readInbox(b.paths))[0]?.state).toBe('received')); await stop(b); b = await start(hub, mode, '도담', script, b) }
    if (when === 'answerer mid-answer') { await vi.waitFor(() => expect(b.started).toHaveLength(1)); await stop(b); gate(); b = await start(hub, mode, '도담', script, b) }
    if (when === 'answerer after answering before the ack') { await vi.waitFor(async () => expect(await answers(a, room)).toHaveLength(1)); hub.cut(bId); await stop(b); hub.heal(bId); b = await start(hub, mode, '도담', script, b) }
    gate()
    await settledBoth(a, b, room, back)
    expect(await answers(a, room)).toEqual(['마루 바닥 니스는 몇 번 칠했어 답이에요.'])
    expect(b.done).toHaveLength(when === 'answerer mid-answer' ? 2 : 1)
    expect((await readExchanges(a.paths)).map(one => one.state)).toEqual(['answered'])
    expect((await readExchanges(b.paths)).map(one => one.state)).toEqual(['answered'])
  })
}

it('a question asked after a restart, while a holding relay is already full of earlier ones for the same friend, waits as queued and is answered once the friend is back, never closed as unanswered', async () => {
  const hub = memoryHub(), mode = MODES[1]!
  const paired = await pair(hub, mode, echo)
  const { room, back } = paired
  let { a, b } = paired
  await stop(b)
  for (let n = 0; n < 3; n++) await a.desk.poke(room)
  const me = await identity(a.secrets, false) as Identity, to = (await readFriends(a.paths)).friends[0]!.id, earlier = memoryRelay(hub, mode)
  for (let n = 0; n < HELD_MAX; n++) expect(await earlier.send(sealed(me, { id: envelopeId(), to, kind: 'ping', at: Date.now(), ttl: 1, body: '' }))).toBe('held')
  expect(await earlier.send(sealed(me, { id: envelopeId(), to, kind: 'ping', at: Date.now(), ttl: 1, body: '' }))).toBe('unreachable')
  await stop(a)
  a = await start(hub, mode, '하율', async () => '네.', a)
  expect(await a.desk.send(room, '보일러 점검은 언제 와?')).toBe(true)
  await vi.waitFor(async () => expect(await statuses(a, room)).toEqual(['queued']))
  expect((await readOutbox(a.paths)).map(one => one.state)).toEqual(['queued'])
  b = await start(hub, mode, '도담', echo, b)
  await settledBoth(a, b, room, back)
  expect(await answers(a, room)).toEqual(['보일러 점검은 언제 와 답이에요.'])
  expect((await readExchanges(a.paths)).map(one => one.state)).toEqual(['answered'])
})

it('twelve questions queued over two hours are all answered in order, none refused for the rate: ten at once and the rest once a minute has passed; a full day and a full outbox are refused with their reason', async () => {
  const hub = memoryHub(), mode = MODES[0]!
  const paired = await pair(hub, mode, echo)
  const { a, room, back } = paired
  let { b } = paired
  await stop(b)
  for (let n = 0; n < 3; n++) await a.desk.poke(room)
  const asked = Array.from({ length: 12 }, (_, n) => `선반 ${n + 1}번 칸 비었어?`)
  for (const [n, text] of asked.entries()) { clock.shift = n * 10 * 60_000; await a.desk.send(room, text) }
  b = await start(hub, mode, '도담', echo, b)
  await vi.waitFor(async () => { await a.desk.poke(room); expect(await answers(a, room)).toHaveLength(RATE_MINUTE) }, { timeout: 8_000, interval: 30 })
  expect((await readOutbox(a.paths)).filter(isOpen)).toHaveLength(2)
  clock.shift += 61_000
  await settledBoth(a, b, room, back)
  expect(await answers(a, room)).toEqual(asked.map(text => `${text.replace(/\?$/, '')} 답이에요.`))
  const friend = (await readFriends(a.paths)).friends[0]!
  await stop(b)
  for (let n = 0; n < OUTBOX_OPEN; n++) expect(await a.desk.queue({ friend: friend.id, text: `못 가는 질문 ${n}`, from: 'bot', thread: 'bot-a' })).toHaveProperty('reachable')
  expect(await a.desk.queue({ friend: friend.id, text: '하나 더', from: 'bot', thread: 'bot-a' })).toEqual({ refused: `At most ${OUTBOX_OPEN} messages may wait for one friend.` })
  expect(await a.desk.send(room, '자리가 없어도 이건 전해져?')).toBe(false)
  expect((await statuses(a, room)).at(-1)).toBe('rate')
  expect((await readBotTranscript(a.paths, room)).filter(one => stateTurn(one) === 'queued' && !one.turn)).toEqual([])
  expect((await readOutbox(a.paths)).some(one => one.text === '자리가 없어도 이건 전해져?')).toBe(false)
  await dropOutbox(a.paths, () => true)
  b = await start(hub, mode, '도담', echo, b)
  await changeFriends(b.paths, friends => { friends[0]!.day = { date: localDay(new Date(Date.now() + clock.shift)), asked: RATE_DAY } })
  await a.desk.send(room, '오늘 마지막 질문인데 돼?')
  await vi.waitFor(async () => expect(stateTurn((await readBotTranscript(a.paths, room)).at(-1)!)).toBe('rate'))
  expect(b.done).toHaveLength(12)
})

const seeded = (seed: number) => () => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed / 2_147_483_648 }
it('over two hundred random runs of asking, sending twice, cutting, healing and restarting either side, each question gets at most one kept answer step, exactly one answer turn, and the answers come in the order asked', async () => {
  for (let seed = 1; seed <= 200; seed++) {
    const roll = seeded(seed), mode = MODES[seed % MODES.length]!, hub = memoryHub()
    const paired = await pair(hub, mode, echo)
    const { room, back } = paired
    let { a, b } = paired
    const ids = { a: (await identity(a.secrets, false) as { id: string }).id, b: (await readFriends(a.paths)).friends[0]!.id }
    const up = { a: true, b: true }, asked: string[] = []
    for (let step = 0; step < 8; step++) {
      const move = Math.floor(roll() * 6)
      if (move === 0 && up.a) { const text = `상자 ${seed}번 ${asked.length + 1}칸 찼어?`; asked.push(text); await a.desk.send(room, text) }
      if (move === 1) clock.twice = !clock.twice
      if (move === 2) hub.cut(roll() < 0.5 ? ids.a : ids.b)
      if (move === 3) { hub.heal(ids.a); hub.heal(ids.b) }
      if (move === 4) { if (up.a) await stop(a); a = await start(hub, mode, '하율', async () => '네.', a); up.a = true }
      if (move === 5) { if (up.b) await stop(b); else b = await start(hub, mode, '도담', echo, b); up.b = !up.b }
      for (let turn = Math.floor(roll() * 20); turn > 0; turn--) await new Promise(done => setImmediate(done))
    }
    hub.heal(ids.a); hub.heal(ids.b); clock.twice = false
    if (!up.b) b = await start(hub, mode, '도담', echo, b)
    await settledBoth(a, b, room, back).catch(async (error: unknown) => { throw new Error(`seed ${seed}: ${JSON.stringify({ out: (await readOutbox(a.paths)).map(one => one.state), in: (await readInbox(b.paths)).map(one => [one.state, one.acked]) })} ${String(error)}`) })
    expect(await answers(a, room), `seed ${seed}`).toEqual(asked.map(text => `${text.replace(/\?$/, '')} 답이에요.`))
    const kept = (await readExchanges(b.paths)).filter(one => one.state === 'answered').map(one => one.question)
    expect(new Set(kept).size, `seed ${seed}`).toBe(kept.length)
    await Promise.all([stop(a), stop(b)])
  }
}, 240_000)

const rewrite = async (paths: VaultPaths, file: string, change: (entry: Record<string, unknown>) => void) => {
  const kept = JSON.parse(await readFile(join(paths.cache, file), 'utf8')) as { entries: Record<string, unknown>[] }
  for (const entry of kept.entries) change(entry)
  await writeFile(join(paths.cache, file), JSON.stringify(kept))
}
const CRASHES = ['asker after its answer turn and log line, before the entry closed', 'answerer after its answer turn, before its log line', 'answerer after its log line, before the entry closed'] as const
for (const mode of MODES) for (const when of CRASHES) {
  it(`a crash of the ${when} leaves one answer turn, one answer step and one log line on each side once both are back (${label(mode)})`, async () => {
    const hub = memoryHub()
    let gate: () => void = () => {}
    const held = new Promise<void>(done => { gate = done })
    const script: Script = async question => { await held; return echo(question) }
    const paired = await pair(hub, mode, script)
    const { room, back } = paired
    let { a, b } = paired
    const aId = (await identity(a.secrets, false) as { id: string }).id
    if (when.startsWith('asker')) {
      gate()
      await a.desk.send(room, '욕실 타일 줄눈은 다시 채웠어?')
      await settledBoth(a, b, room, back)
      await stop(a)
      await stop(b)
      await rewrite(a.paths, 'friend-outbox.json', entry => { entry['state'] = 'sent'; delete entry['answer'] })
      await rewrite(b.paths, 'friend-inbox.json', entry => { delete entry['acked'] })
    } else {
      await a.desk.send(room, '욕실 타일 줄눈은 다시 채웠어?')
      await vi.waitFor(() => expect(b.started).toHaveLength(1))
      hub.cut(aId)
      gate()
      await vi.waitFor(async () => expect((await readInbox(b.paths))[0]?.state).toBe('answered'))
      await stop(b)
      await rewrite(b.paths, 'friend-inbox.json', entry => { entry['state'] = 'received'; for (const key of ['answer', 'ended', 'acked']) delete entry[key] })
      if (when.includes('before its log line')) await dropExchanges(b.paths)
      hub.heal(aId)
    }
    b = await start(hub, mode, '도담', script, b)
    if (when.startsWith('asker')) a = await start(hub, mode, '하율', async () => '네.', a)
    await settledBoth(a, b, room, back)
    expect(await answers(a, room)).toEqual(['욕실 타일 줄눈은 다시 채웠어 답이에요.'])
    expect(await answers(b, back)).toEqual([])
    expect(await heard(b)).toEqual([{ question: '욕실 타일 줄눈은 다시 채웠어?', state: 'answered', answer: '욕실 타일 줄눈은 다시 채웠어 답이에요.' }])
    expect(b.done).toHaveLength(1)
    expect((await readExchanges(a.paths)).map(one => one.state)).toEqual(['answered'])
    expect((await readExchanges(b.paths)).map(one => one.state)).toEqual(['answered'])
  })
}

it('a friend that dates its questions back past the minute still gets at most ten answer steps a minute: the rest are not taken and come in once the minute is over', async () => {
  const hub = memoryHub(), mode = MODES[0]!
  const { a, b } = await pair(hub, mode, echo)
  const me = await identity(a.secrets, false) as Identity, to = (await readFriends(a.paths)).friends[0]!.id
  const wire = memoryRelay(hub, mode), backdated = Date.now() - 2 * 60 * 60_000
  const ask = (n: number) => wire.send(sealed(me, { id: envelopeId(), to, kind: 'ask', at: backdated + n, ttl: 60 * 60_000, body: JSON.stringify({ text: `책장 ${n}번 칸 나사 조였어?` }) }))
  const sent = []
  for (let n = 0; n < RATE_MINUTE + 2; n++) sent.push(await ask(n))
  expect(sent).toEqual([...Array.from({ length: RATE_MINUTE }, () => 'delivered'), 'unreachable', 'unreachable'])
  await vi.waitFor(() => expect(b.done).toHaveLength(RATE_MINUTE))
  expect(await readInbox(b.paths)).toHaveLength(RATE_MINUTE)
  clock.shift += 61_000
  expect(await ask(RATE_MINUTE)).toBe('delivered')
  await vi.waitFor(() => expect(b.done).toHaveLength(RATE_MINUTE + 1))
})
