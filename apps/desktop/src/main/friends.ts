import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import jsQR from 'jsqr'
import qrcode from 'qrcode-generator'
import { ruleCovers, ruleFor, saveArtifact, servedMemory, fileGuard, HELLO_MS, type FriendFile, allowedAddress, appendBotTurn, appendExchange, askOwnerTool, isOpen, changeFriends, dropOutbox, expireOutbox, friendPartOpen, queueOutbox, readOutbox, reopenFriendPart, resendable, resendOutbox, sendable, settleOutbox, type OutboxEntry, DEFAULT_RANGES, engineCwd, friendPersona, guard, addressedBot, cardFor, readFriendCard, friendBots, type Bot, type FriendBot, type FriendCard, type Serve, identity, INVITE_MINUTES, keepFriend, listTasks, loadBots, localDay, codeLink, makeCode, makeLink, newToken, readInvite, openSession, outside, readFriends, runBot, sharedFor, gatedItem, updateTask, type BotTurn, type Channel, type DelegatedTask, type Engine, type Exchange, type Friend, type FriendDesk, type Identity, type OpenedLink, type FriendSecrets, type Guarded, type Invitation, type Outcome, type Refusal, type Session, type Transport, type VaultPaths } from 'core'
import { FRIEND_ROOM, isRoom, type RoomState } from '../shared/rooms.js'
import type { ApprovalsStore } from './approvals.js'
import { attachmentError } from '../shared/attachments.js'

export const INVITES_MAX = 3, USED_MAX = 50, ANSWER_MS = 30_000, ANSWER_CALLS = 4, OWNER_MS = 600_000, RETRY_AT = [30_000, 120_000], RETRY_EVERY = 600_000, REACH_AFTER_MS = 5_000
const NO_KEY = { refused: 'This computer has no secure place to keep a friend key, so nothing was made.', reason: 'no_key' }
const FAR = { refused: 'The other bot could not be reached from this computer.', reason: 'unreachable' }
export type OwnerSaid = 'approve' | 'always' | 'cancel' | 'later'
export const roomOf = (friend: Pick<Friend, 'id'>, bot?: Pick<FriendBot, 'id' | 'lead'>): string => `${FRIEND_ROOM}${friend.id.slice(0, 16)}${bot && !bot.lead ? `-${bot.id}` : ''}`

export interface AnswerPorts {
  engine(): Promise<{ engine: Engine; guided: boolean } | undefined>
  tasks?(): Promise<readonly DelegatedTask[]>
  owner(room: string, friend: Friend, card: { asked: string; says: string; item?: string }, signal: AbortSignal): Promise<OwnerSaid>
  room?(room: string, turn: BotTurn): void
  left?(room: string): void
}

export interface FriendDeskDeps {
  paths: VaultPaths
  secrets: FriendSecrets
  transport(allowed: (address: string) => boolean): Transport
  person?: string
  loopback?: boolean
  now?(): Date
  answer: AnswerPorts
  standing?: { covers(friend: string, item?: string): Promise<boolean>; keep(friend: string, item?: string): Promise<void>; forget(friend: string): Promise<void> }
  landed?(entry: OutboxEntry): void
  files?: FilePort
  image?: ImagePort
  avatar?(address: string): { image: string } | undefined
  changed?(added?: string): void
}

export interface Pixels { width: number; height: number; data: Uint8Array }
export interface ImagePort { png(pixels: Pixels): Buffer; pixels(bytes: Buffer): Pixels | undefined }
const QR_CELL = 8, QR_MARGIN = 4

export function qrImage(text: string, image: ImagePort): Buffer {
  const code = qrcode(0, 'M')
  code.addData(text, 'Byte')
  code.make()
  const cells = code.getModuleCount() + QR_MARGIN * 2, size = cells * QR_CELL, data = new Uint8Array(size * size * 4).fill(255)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const row = Math.floor(y / QR_CELL) - QR_MARGIN, col = Math.floor(x / QR_CELL) - QR_MARGIN
    if (row >= 0 && col >= 0 && row < cells - 2 * QR_MARGIN && col < cells - 2 * QR_MARGIN && code.isDark(row, col)) data.fill(0, (y * size + x) * 4, (y * size + x) * 4 + 3)
  }
  return image.png({ width: size, height: size, data })
}

export function qrText(bytes: Buffer, image: ImagePort): string | undefined {
  const pixels = image.pixels(bytes)
  return pixels ? jsQR(new Uint8ClampedArray(pixels.data), pixels.width, pixels.height)?.data || undefined : undefined
}

export interface FilePort {
  save(name: string, bytes: Buffer): Promise<string>
  text(id: string, signal: AbortSignal): Promise<string>
  bytes(id: string): Promise<FriendFile>
}

const askRule = (friend: string, item?: string) => item ? { routineId: 'friend-item', kind: 'submit' as const, host: friend, fieldLabels: [item] } : { routineId: 'friend', kind: 'submit' as const, host: friend, fieldLabels: ['ask_peer'] }
export const friendStanding = (store: ApprovalsStore): NonNullable<FriendDeskDeps['standing']> => ({
  covers: async (friend, item) => !!ruleCovers(await store.list(), askRule(friend, item)),
  keep: (friend, item) => store.add(ruleFor(askRule(friend, item))),
  forget: async friend => { for (const rule of await store.list()) if (['friend', 'friend-item'].includes(rule.routineId) && rule.host === friend.toLowerCase()) await store.forget(rule.fingerprint) },
})

export interface RoomRow { room: string; friend: string; name: string; owner: string; connected: boolean; tells: boolean; avatar?: FriendBot['avatar'] }
export type Desk = FriendDesk & { ready: Promise<void>; send(room: string, text: string, files?: readonly string[]): Promise<void>; rooms(): Promise<RoomRow[]>; sync(): Promise<void> }

export function friendDesk(deps: FriendDeskDeps): Desk {
  const now = deps.now ?? (() => new Date())
  const notify = () => deps.changed?.()
  const write = <T>(work: Parameters<typeof changeFriends<T>>[1]): Promise<T> => changeFriends(deps.paths, work).finally(notify)
  let ranges = DEFAULT_RANGES, closed = false
  let allowed = allowedAddress(ranges, { loopback: deps.loopback })
  const transport = deps.transport(address => allowed(address))
  const invites = new Map<string, { invitation: Invitation; timer: NodeJS.Timeout; only?: string }>()
  const used: string[] = [], timers = new Set<NodeJS.Timeout>()
  const use = (token: string) => { used.push(token); used.splice(0, used.length - USED_MAX) }
  const unuse = (token: string) => { if (used.includes(token)) used.splice(used.indexOf(token), 1) }
  const sessions = new Map<string, Session>(), served = servedMemory()
  const lastMinute = new Map<string, number[]>(), lanes = new Map<string, Promise<unknown>>()
  const inLane = <T>(id: string, work: () => Promise<T>): Promise<T> => {
    const run = (lanes.get(id) ?? Promise.resolve()).then(work)
    lanes.set(id, run.catch(() => undefined))
    return run
  }
  const steps = new Map<string, Set<{ stop(reason: Refusal): void }>>()
  const keepTurn = async (room: string, turn: Omit<BotTurn, 'at'>) => {
    const kept = { ...turn, at: now().toISOString() }
    await appendBotTurn(deps.paths, room, kept)
    deps.answer.room?.(room, kept)
  }
  const keepState = (room: string, state: RoomState) => keepTurn(room, { role: 'assistant', text: '', progress: true, work: [state] })

  const sized = (files: readonly FriendFile[]) => files.map(one => ({ name: one.name, size: one.bytes.length }))
  const admit = (id: string, question: string, files: readonly FriendFile[], bots: readonly Bot[], addressed?: string) => changeFriends(deps.paths, (friends): { refused: Guarded | 'file_refused'; friend?: Friend } | { friend: Friend; bot: Bot } => {
    const at = now(), friend = friends.find(one => one.id === id)
    const recent = (lastMinute.get(id) ?? []).filter(time => time > at.getTime() - 60_000)
    const bot = friend && addressedBot(friend, bots, addressed)
    const refused = guard(friend, question, at, recent) ?? (bot ? undefined : 'hidden') ?? (friend && fileGuard(friend, sized(files), at, attachmentError))
    if (refused || !friend || !bot) return { refused: refused || 'removed', ...friend ? { friend } : {} }
    const day = localDay(at), same = friend.day?.date === day
    friend.day = { date: day, asked: (same ? friend.day!.asked : 0) + 1, bytes: (same ? friend.day!.bytes ?? 0 : 0) + sized(files).reduce((sum, one) => sum + one.size, 0) }
    lastMinute.set(id, [...recent, at.getTime()])
    return { friend: { ...friend }, bot }
  })

  const access = async (id: string, addressed: string): Promise<{ refused: Refusal } | { friend: Friend; bot: Bot }> => {
    const friend = closed ? undefined : (await book()).friends.find(one => one.id === id)
    const bot = friend?.status === 'active' ? addressedBot(friend, await loadBots(deps.paths), addressed) : undefined
    const refused: Refusal | undefined = closed ? 'no_answer' : friend?.status === 'blocked' ? 'blocked' : friend?.status !== 'active' ? 'removed' : bot ? undefined : 'hidden'
    return refused || !friend || !bot ? { refused: refused ?? 'removed' } : { friend, bot }
  }

  async function answerFriend(id: string, addressed: string, question: string, waiting: () => void, files: readonly string[], seen: Pick<Exchange, 'used' | 'gated'>): Promise<Outcome> {
    const abort = new AbortController()
    let ended: Refusal | undefined, clock: NodeJS.Timeout | undefined
    const end = (reason: Refusal) => { ended ??= reason; abort.abort() }
    const step = { stop: end }
    steps.set(id, new Set([...steps.get(id) ?? [], step]))
    const opened = await access(id, addressed)
    if ('refused' in opened || ended) {
      steps.get(id)?.delete(step)
      return { refused: ended ?? ('refused' in opened ? opened.refused : 'removed') }
    }
    const { friend } = opened
    let bot = opened.bot
    const room = roomOf(friend)
    await keepTurn(room, { role: 'assistant', text: question, by: { id: room, name: friend.name }, ...files.length ? { attachments: [...files] } : {} })
    const tick = () => { clearTimeout(clock); clock = setTimeout(() => end('no_answer'), ANSWER_MS) }
    let askFirst: string[] = []
    const ask = async (words: string, title?: string): Promise<{ agreed: boolean; text?: string } | { refused: string; askFirst: string[] }> => {
      const item = title === undefined ? undefined : await gatedItem(deps.paths, friend.id, title)
      if (title !== undefined && !item) return { refused: 'No ask-first item has that title.', askFirst }
      const agreed = (text?: string) => { if (item) seen.gated = { title: item.title, agreed: true }; return { agreed: true, ...text === undefined ? {} : { text } } }
      const unchanged = async (): Promise<boolean | undefined> => {
        const live = await access(id, addressed)
        if ('refused' in live) { end(live.refused); return undefined }
        return !item || (await gatedItem(deps.paths, friend.id, item.title))?.id === item.id
      }
      const denied = (still: boolean | undefined) => {
        if (item) seen.gated = { title: item.title, agreed: false }
        if (still === undefined) return { agreed: false }
        tick()
        return { refused: 'That ask-first item changed while the owner was asked.', askFirst }
      }
      if (item && await deps.standing?.covers(friend.id, item.id)) { const still = await unchanged(); return still ? agreed(item.text) : denied(still) }
      clearTimeout(clock)
      waiting()
      const owner = new AbortController(), wait = setTimeout(() => owner.abort(), OWNER_MS)
      abort.signal.addEventListener('abort', () => owner.abort(), { once: true })
      const said = await deps.answer.owner(room, friend, { asked: question, says: words, ...item ? { item: item.title } : {} }, owner.signal).catch((): OwnerSaid => 'cancel').finally(() => clearTimeout(wait))
      const yes = said === 'approve' || said === 'always'
      if (yes) { const still = await unchanged(); if (!still) return denied(still) }
      if (item) seen.gated = { title: item.title, agreed: yes }
      if (said === 'always' && item) await deps.standing?.keep(friend.id, item.id)
      if (yes) { tick(); return agreed(item?.text) }
      end(said === 'later' || owner.signal.aborted ? 'no_answer' : 'declined')
      return { agreed: false }
    }
    const run = (async (): Promise<Outcome> => {
      const ready = await deps.answer.engine()
      if (!ready) return { refused: 'no_answer' }
      const fresh = await access(id, addressed)
      if ('refused' in fresh) return fresh
      bot = fresh.bot
      const shared = await sharedFor(deps.paths, fresh.friend, await (deps.answer.tasks?.() ?? listTasks(deps.paths)), now())
      seen.used = shared.used
      askFirst = shared.gated.map(one => one.title)
      const context = [shared.open, shared.gated.length ? `Ask first: ${shared.gated.map(one => JSON.stringify(one.title)).join(', ')}` : ''].filter(Boolean).join('\n\n')
      tick()
      const read = await Promise.all(files.map(file => deps.files!.text(file, abort.signal)))
      const result = await runBot({ engine: ready.engine, workdir: engineCwd(deps.paths), tools: [askOwnerTool({ ask })] }, outside([question, ...read].join('\n\n'), friend.name), { role: 'answer', persona: friendPersona({ name: bot.name, role: bot.purpose }, !!context), guided: ready.guided, maxCalls: ANSWER_CALLS, signal: abort.signal, ...context ? { context: { team: context } } : {} })
      const answer = result.answer.trim()
      return ended || !answer ? { refused: ended ?? 'no_answer' } : { answer }
    })().catch((): Outcome => ({ refused: ended ?? 'no_answer' })).finally(() => clearTimeout(clock))
    const outcome = await run
    steps.get(id)?.delete(step)
    if ('answer' in outcome) await keepTurn(room, { role: 'assistant', text: outcome.answer, by: { id: bot.id, name: bot.name } })
    else if (outcome.refused !== 'blocked' && outcome.refused !== 'removed') await keepState(room, outcome.refused)
    return outcome
  }

  const serving = new Map<string, Set<Promise<Outcome>>>()
  const serve: Serve = (id, question, waiting, files, bot) => {
    const one = serveOne(id, question, waiting, files, bot)
    serving.set(id, new Set([...serving.get(id) ?? [], one]))
    void one.finally(() => serving.get(id)?.delete(one))
    return one
  }
  const keepFiles = async (files: readonly FriendFile[]): Promise<string[] | undefined> => {
    if (files.length && !deps.files) return undefined
    const kept: string[] = []
    for (const file of files) { const id = await deps.files!.save(file.name, file.bytes).catch(() => undefined); if (!id) return undefined; kept.push(id) }
    return kept
  }
  const serveOne = async (id: string, question: string, waiting: () => void, files: FriendFile[], bot?: string): Promise<Outcome> => {
    const admitted = await admit(id, question, files, await loadBots(deps.paths), bot)
    const kept = 'refused' in admitted ? undefined : await keepFiles(files)
    const seen: Pick<Exchange, 'used' | 'gated'> = {}
    const outcome: Outcome = 'refused' in admitted ? { refused: admitted.refused } : !kept ? { refused: 'file_refused' } : await inLane(id, () => answerFriend(id, admitted.bot.id, question, waiting, kept, seen))
    const friend = admitted.friend
    if (friend) await appendExchange(deps.paths, { at: now().toISOString(), friend: friend.id, name: friend.name, direction: 'answered', question, ...'answer' in outcome ? { answer: outcome.answer } : {}, ...files.length ? { files: sized(files) } : {}, state: 'answer' in outcome ? 'answered' : outcome.refused, ...seen })
    return outcome
  }

  async function halt(id: string, reason: Refusal): Promise<void> {
    for (const step of steps.get(id) ?? []) step.stop(reason)
    await Promise.all([...serving.get(id) ?? []].map(one => one.catch(() => undefined)))
    await new Promise(done => setImmediate(done))
  }
  const book = async () => {
    const read = await readFriends(deps.paths)
    if (read.ranges.join() !== ranges.join()) { ranges = read.ranges; allowed = allowedAddress(ranges, { loopback: deps.loopback }) }
    return read
  }
  const names = async () => ({ person: deps.person ?? '', bot: (await loadBots(deps.paths)).find(one => one.primary)?.name.trim() ?? '' })
  const later = (ms: number, work: () => void) => {
    const timer = setTimeout(() => { timers.delete(timer); work() }, ms)
    timers.add(timer)
    return timer
  }
  const dropPending = (id: string) => write((_friends, all) => {
    const at = all.findIndex(one => (one as Friend).id === id && (one as Friend).status === 'pending')
    if (at >= 0) all.splice(at, 1)
  })

  async function connect(channel: Channel, expected: (id: string) => boolean): Promise<Session | undefined> {
    const me = await identity(deps.secrets, false)
    if (closed || !me || me === 'no_secure_storage') { channel.close(); return undefined }
    const done = await openSession(channel, me, expected, allowed, serve, HELLO_MS, served, heard)
    if (!done || closed) { done?.session.close(); return undefined }
    sessions.get(done.id)?.close()
    sessions.set(done.id, done.session)
    sentCards.delete(done.id)
    void done.session.closed.then(() => {
      if (sessions.get(done.id) !== done.session) return
      sessions.delete(done.id)
      notify()
      if (!closed) later(REACH_AFTER_MS, () => void (async () => {
        const friend = sessions.has(done.id) || closed ? undefined : (await book()).friends.find(one => one.id === done.id && one.status === 'active')
        if (friend) await reach(friend)
      })().catch(() => undefined))
    })
    return done.session
  }

  const cards = new Map<string, FriendCard>()
  const takeCard = (friend: Friend): string[] => {
    const card = cards.get(friend.id)
    if (!card || JSON.stringify(friend.card) === JSON.stringify(card)) return []
    const before = friendBots(friend).map(bot => roomOf(friend, bot))
    friend.card = card
    const after = new Set(friendBots(friend).map(bot => roomOf(friend, bot)))
    return before.filter(room => !after.has(room))
  }
  const settle = (id: string, change: (friend: Friend) => boolean, added?: (friend: Friend) => string) => changeFriends(deps.paths, friends => {
    const friend = friends.find(one => one.id === id)
    if (!friend || !change(friend)) return undefined
    return { gone: takeCard(friend), added: added?.(friend) }
  }).then(done => {
    if (!done) return false
    for (const room of done.gone) deps.answer.left?.(room)
    deps.changed?.(done.added)
    return true
  })

  const noteUp = async (id: string, channel: Channel, joined = false) => {
    const up = await settle(id, friend => {
      if (friend.status === 'blocked') return false
      friend.status = 'active'
      friend.link = transport.next(channel)
      friend.seen = now().toISOString()
      return true
    }, joined ? friend => friend.owner || friend.name : undefined)
    if (up) { void deliver(id).catch(() => undefined); void sendCard(id).catch(() => undefined) }
    return up
  }

  const sentCards = new Map<string, string>()
  const sendCard = async (id: string) => {
    const session = sessions.get(id), friend = (await book()).friends.find(one => one.id === id && one.status === 'active')
    if (!session || !friend) return
    const card = JSON.stringify(cardFor(friend, await loadBots(deps.paths)))
    if (sentCards.get(id) === card || sessions.get(id) !== session) return
    sentCards.set(id, card)
    session.card(JSON.parse(card))
  }
  const sync = async () => { await Promise.all([...sessions.keys()].map(id => sendCard(id).catch(() => undefined))) }
  function heard(id: string, value: unknown): void {
    const read = readFriendCard(value)
    if (!read) return
    const card = { ...read, bots: read.bots.map(({ avatar, ...bot }) => {
      const kept = avatar && 'image' in avatar ? deps.avatar?.(avatar.image) : avatar
      return kept ? { ...bot, avatar: kept } : bot
    }) }
    cards.set(id, card)
    void settle(id, friend => friend.status === 'active' && JSON.stringify(friend.card) !== JSON.stringify(card)).catch(() => undefined)
  }

  const following = new Set<string>()
  const roomTurn = async (entry: OutboxEntry, friend: Friend | undefined, view: { answer?: string; refused?: string } | 'not_delivered') => {
    const name = friend && (friendBots(friend).find(bot => roomOf(friend, bot) === entry.thread)?.name ?? friend.name)
    if (view !== 'not_delivered' && view.answer !== undefined) await keepTurn(entry.thread, { role: 'assistant', text: view.answer, by: { id: entry.thread, name: name ?? '' } })
    else await keepState(entry.thread, view === 'not_delivered' ? 'not_delivered' : (view.refused as RoomState | undefined) ?? 'no_answer')
  }
  const land = (entry: OutboxEntry, view: { answer?: string; refused?: string }): Promise<void> => inLane('land', async () => {
    if (!(await readOutbox(deps.paths)).some(one => one.id === entry.id && isOpen(one))) return
    const change = view.answer !== undefined ? { state: 'answered' as const, answer: view.answer } : { state: 'refused' as const, reason: view.refused ?? 'no_answer' }
    await record({ ...entry, ...change }, view)
    await settleOutbox(deps.paths, entry.id, change)
  })
  async function record(entry: OutboxEntry, view: { answer?: string; refused?: string } | 'not_delivered'): Promise<void> {
    const friend = (await readFriends(deps.paths)).friends.find(one => one.id === entry.friend)
    const state = view === 'not_delivered' ? view : view.answer !== undefined ? 'answered' : view.refused ?? 'no_answer'
    const files = await Promise.all((entry.files ?? []).map(file => deps.files!.bytes(file).then(one => ({ name: one.name, size: one.bytes.length })))).catch(() => [])
    await appendExchange(deps.paths, { at: now().toISOString(), friend: entry.friend, name: friend?.name ?? '', direction: 'asked', question: entry.text, ...view !== 'not_delivered' && view.answer !== undefined ? { answer: view.answer } : {}, ...files.length ? { files } : {}, state })
    if (entry.from === 'person') await roomTurn(entry, friend, view)
    else deps.landed?.(entry)
  }
  const follow = (session: Session, entry: OutboxEntry, task: string) => {
    if (following.has(entry.id)) return
    following.add(entry.id)
    void session.wait(task, () => { if (entry.from === 'person') void keepState(entry.thread, 'waiting') })
      .then(view => land(entry, view), async (error: unknown) => { if (String(error).includes('not found')) await land(entry, { refused: 'no_answer' }) })
      .catch(() => undefined).finally(() => following.delete(entry.id))
  }
  const deliver = (id: string): Promise<void> => inLane(`out:${id}`, async () => {
    const session = sessions.get(id)
    if (!session || closed) return
    await dropEnded()
    const entries = await readOutbox(deps.paths)
    for (const entry of entries.filter(one => one.friend === id && one.state === 'sent' && one.task)) follow(session, entry, entry.task!)
    for (const entry of sendable(entries, id)) {
      if (sessions.get(id) !== session) return
      const files = await Promise.all((entry.files ?? []).map(file => deps.files!.bytes(file))).catch(() => undefined)
      if (!files) { await land(entry, { refused: 'file_refused' }); continue }
      const view = await session.send({ id: entry.id, text: entry.text, files, ...entry.bot ? { bot: entry.bot } : {} }).catch(() => undefined)
      if (!view) return
      await settleOutbox(deps.paths, entry.id, { state: 'sent', task: view.id })
      follow(session, entry, view.id)
    }
  })
  async function queue(entry: Omit<OutboxEntry, 'at' | 'state' | 'id'>): Promise<{ reachable: boolean } | { refused: string }> {
    const made = await queueOutbox(deps.paths, { ...entry, id: randomUUID() }, now())
    if ('refused' in made) return made
    const reachable = sessions.has(entry.friend)
    void deliver(entry.friend).catch(() => undefined)
    return { reachable }
  }
  async function dropEnded(): Promise<void> {
    const tasks = await listTasks(deps.paths)
    await dropOutbox(deps.paths, entry => entry.state === 'queued' && !!entry.job && !friendPartOpen(tasks.find(task => task.id === entry.job), entry.part ?? ''))
  }
  async function expire(): Promise<void> {
    await dropEnded()
    await inLane('land', async () => { for (const entry of await expireOutbox(deps.paths, now())) await record(entry, 'not_delivered') })
  }
  async function tick(): Promise<void> {
    await expire()
    await Promise.all((await book()).friends.filter(one => one.status === 'active' && !sessions.has(one.id)).map(friend => reach(friend).catch(() => undefined)))
  }
  const retry = (n: number) => later(n < RETRY_AT.length ? RETRY_AT[n]! - (RETRY_AT[n - 1] ?? 0) : RETRY_EVERY, () => { if (!closed) retry(n + 1); void tick().catch(() => undefined) })

  const reaching = new Set<string>()
  async function reach(friend: Friend): Promise<void> {
    if (!friend.link || reaching.has(friend.id)) return
    reaching.add(friend.id)
    try {
      const channel = await transport.again(friend.link)
      if (channel !== 'unreachable' && await connect(channel, id => id === friend.id)) await noteUp(friend.id, channel)
    } finally { reaching.delete(friend.id) }
  }

  transport.incoming(channel => void (async () => {
    const active = new Set((await book()).friends.filter(one => one.status === 'active').map(one => one.id))
    const session = await connect(channel, id => active.has(id))
    if (session) await noteUp(session.id, channel)
  })())

  const ready = book().then(async () => {
    for (const task of await listTasks(deps.paths)) if (isRoom(task.botId) && ['queued', 'running', 'waiting'].includes(task.state)) await updateTask(deps.paths, task.id, open => { open.state = 'stopped' })
    await tick()
    retry(0)
  })

  async function invite(only?: Friend): Promise<Record<string, unknown>> {
    await ready
    const me = await identity(deps.secrets, true)
    if (me === 'no_secure_storage' || !me) return NO_KEY
    await book()
    const invitation = await transport.invite()
    const token = newToken(), expires = new Date(now().getTime() + INVITE_MINUTES * 60_000)
    const { person, bot } = await names()
    const link = codeLink(makeCode(me, { kind: 'invite', person, bot, token, expires: expires.toISOString(), wire: invitation.offer }))
    if (invites.size >= INVITES_MAX) {
      const [oldest, first] = invites.entries().next().value!
      first.invitation.drop(); clearTimeout(first.timer); timers.delete(first.timer); invites.delete(oldest)
    }
    invites.set(token, { invitation, ...only ? { only: only.id } : {}, timer: later(INVITE_MINUTES * 60_000, () => { invites.get(token)?.invitation.drop(); invites.delete(token) }) })
    const card = deps.image ? (await saveArtifact(join(deps.paths.cache, 'artifacts'), 'friend-link.png', qrImage(link, deps.image), undefined, true)).markdownLink : undefined
    return { link, expires: expires.toISOString(), validMinutes: INVITE_MINUTES, ...card ? { markdownLink: card } : {}, done: 'Nobody is a friend yet.' }
  }

  async function accept(text: string): Promise<Record<string, unknown>> {
    await ready
    const link = readInvite(text, now())
    if ('refused' in link) return link
    const me = await identity(deps.secrets, true)
    if (me === 'no_secure_storage' || !me) return NO_KEY
    if (link.id === me.id) return { refused: 'This link was made here.', reason: 'own' }
    const known = (await book()).friends.find(one => one.id === link.id)
    if (known?.status === 'blocked') return { refused: 'That friend is blocked.', reason: 'blocked' }
    if (link.kind === 'reply') {
      const invited = invites.get(link.token)
      if (!invited) return used.includes(link.token) ? { refused: 'This reply was already used.', reason: 'used' } : { refused: 'This reply does not answer a friend link made on this computer since the app started.', reason: 'unknown_reply' }
      invites.delete(link.token); clearTimeout(invited.timer); timers.delete(invited.timer); use(link.token)
      if (invited.only && invited.only !== link.id) { invited.invitation.drop(); return { refused: 'This reply comes from another bot than the friend this link was made for.', reason: 'unknown_reply' } }
      const channel = await invited.invitation.open(link.wire).catch(error => { invited.invitation.drop(); throw error })
      if (channel === 'unreachable') return FAR
      if (!await connect(channel, id => id === link.id)) return { refused: 'The bot that answered could not prove it is the one that made this reply, so nobody was added.', reason: 'unreachable' }
      const friend = await keepFriend(deps.paths, { key: link.key, bot: link.bot, owner: link.person }, 'active').catch(error => { sessions.get(link.id)?.close(); throw error })
      if ('refused' in friend) { sessions.get(link.id)?.close(); return friend }
      await noteUp(friend.id, channel, true)
      return { friend: { name: friend.name, owner: friend.owner }, done: 'Friends now, on both sides.' }
    }
    if (used.includes(link.token)) return { refused: 'This friend link was already used.', reason: 'used' }
    use(link.token)
    const answered = await answerInvite(me, link).catch(error => { unuse(link.token); throw error })
    if (!('reply' in answered)) unuse(link.token)
    return answered
  }

  async function answerInvite(me: Identity, link: OpenedLink): Promise<Record<string, unknown>> {
    const accepted = await transport.accept(link.wire)
    if (accepted === 'unreachable') return FAR
    const friend = await keepFriend(deps.paths, { key: link.key, bot: link.bot, owner: link.person }, 'pending')
    if ('refused' in friend) return friend
    const { person, bot } = await names()
    const body = { kind: 'reply' as const, person, bot, token: link.token, expires: link.expires, wire: accepted.answer }
    const reply = link.form ? codeLink(makeCode(me, body)) : makeLink(me, body)
    const wait = later(Math.max(0, Date.parse(link.expires) - now().getTime()), () => void dropPending(link.id))
    void accepted.channel.then(async channel => {
      clearTimeout(wait); timers.delete(wait)
      if (channel !== 'unreachable' && await connect(channel, id => id === link.id)) await noteUp(link.id, channel, true)
      else await dropPending(link.id)
    })
    return { reply, expires: link.expires, from: { name: friend.name, owner: friend.owner }, done: `Not friends yet. This reply link goes back to ${friend.owner || friend.name}.` }
  }

  async function list(): Promise<Record<string, unknown>> {
    const { friends } = await book()
    const of = (status: Friend['status']) => friends.filter(one => one.status === status).map(one => ({ name: one.name, owner: one.owner, ...status === 'active' ? { connected: sessions.has(one.id) } : {} }))
    return { friends: of('active'), waiting: of('pending'), blocked: of('blocked') }
  }

  const roomBot = async (room: string) => {
    for (const friend of (await book()).friends.filter(one => one.status === 'active')) {
      const bot = friendBots(friend).find(one => roomOf(friend, one) === room)
      if (bot) return { friend, bot }
    }
    return undefined
  }

  async function send(room: string, text: string, files: readonly string[] = []): Promise<void> {
    const { friend, bot } = await roomBot(room) ?? {}
    if (!friend || !bot) return keepState(room, (await book()).friends.some(one => one.status === 'active' && room.startsWith(`${roomOf(one)}-`)) ? 'hidden' : 'removed')
    await keepTurn(room, { role: 'user', text, ...files.length ? { attachments: [...files] } : {} })
    const read = files.length && deps.files ? await Promise.all(files.map(id => deps.files!.bytes(id))).catch(() => undefined) : []
    if (!read || (files.length && !deps.files) || fileGuard({}, sized(read), now(), attachmentError)) return keepState(room, 'file_refused')
    const queued = await queue({ friend: friend.id, text, from: 'person', thread: room, ...files.length ? { files: [...files] } : {}, ...bot.lead ? {} : { bot: bot.id } })
    if ('refused' in queued || !queued.reachable) await keepState(room, 'queued')
  }

  async function rooms(): Promise<RoomRow[]> {
    return (await book()).friends.filter(one => one.status === 'active').flatMap(one => friendBots(one).map(bot => ({ room: roomOf(one, bot), friend: one.id, name: bot.name, owner: one.owner, connected: sessions.has(one.id), tells: (one.card?.scopes ?? ['work']).includes('work'), ...bot.avatar ? { avatar: bot.avatar } : {} })))
  }

  async function share(friend: Friend, change: { on?: boolean; shows?: string[] | null }): Promise<void> {
    await write(friends => {
      const found = friends.find(one => one.id === friend.id)
      if (!found) return
      if (change.on !== undefined) found.scopes = change.on ? ['work'] : []
      if (change.shows === null) delete found.shows
      else if (change.shows) found.shows = change.shows
    })
    await sendCard(friend.id)
  }

  async function remove(friend: Friend): Promise<void> {
    await write((_friends, all) => {
      const at = all.findIndex(one => (one as Friend).id === friend.id)
      if (at >= 0) all.splice(at, 1)
    })
    await halt(friend.id, 'removed')
    sessions.get(friend.id)?.close()
    await dropOutbox(deps.paths, entry => entry.friend === friend.id)
    await deps.standing?.forget(friend.id)
    for (const bot of friendBots(friend)) deps.answer.left?.(roomOf(friend, bot))
  }

  async function block(friend: Friend): Promise<void> {
    await write(friends => {
      const found = friends.find(one => one.id === friend.id)
      if (found) { found.status = 'blocked'; delete found.link }
    })
    await halt(friend.id, 'blocked')
    sessions.get(friend.id)?.close()
    await deps.standing?.forget(friend.id)
  }

  async function resend(friend: Friend): Promise<number> {
    for (const entry of await readOutbox(deps.paths)) if (resendable(entry, friend.id) && entry.job && entry.part) await updateTask(deps.paths, entry.job, task => reopenFriendPart(task, entry.part!))
    const count = await resendOutbox(deps.paths, friend.id, now())
    void deliver(friend.id).catch(() => undefined)
    return count
  }

  async function close(): Promise<void> {
    closed = true
    for (const step of [...steps.values()].flatMap(one => [...one])) step.stop('no_answer')
    for (const timer of timers) clearTimeout(timer)
    timers.clear()
    for (const { invitation } of invites.values()) invitation.drop()
    invites.clear()
    for (const session of sessions.values()) session.close()
    await Promise.all([...sessions.values()].map(session => session.closed))
    sessions.clear()
  }

  return { ready, invite, accept, list, remove, block, close, send, rooms, sync, share, queue, resend, connected: id => sessions.has(id), approved: id => deps.standing?.covers(id) ?? Promise.resolve(false), approve: id => deps.standing?.keep(id) ?? Promise.resolve() }
}
