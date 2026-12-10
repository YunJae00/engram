import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import jsQR from 'jsqr'
import qrcode from 'qrcode-generator'
import { ruleCovers, ruleFor, saveArtifact, fileGuard, type FriendFile, allowedAddress, appendBotTurn, appendExchange, isOpen, changeFriends, dropOutbox, envelopeId, expireOutbox, friendPartOpen, presence, queueOutbox, readOutbox, reopenFriendPart, resendable, resendOutbox, sealed, sendable, settleOutbox, verified, type OutboxEntry, DEFAULT_RANGES, cardFor, readFriendCard, friendBots, type FriendBot, type FriendCard, identity, INVITE_MINUTES, keepFriend, listTasks, loadBots, codeLink, makeCode, makeLink, newToken, readInvite, readFriends, updateTask, type BotTurn, type Envelope, type Friend, type FriendDesk, type Here, type Identity, type OpenedLink, type FriendSecrets, type Pairing, type Presence, type Routes, type Session, type Transport, type VaultPaths } from 'core'
import { FRIEND_ROOM, isRoom, type RoomState } from '../shared/rooms.js'
import type { ApprovalsStore } from './approvals.js'
import { attachmentError } from '../shared/attachments.js'
import { friendAnswer, sized, type AnswerPorts } from './friend-answer.js'
import { lanRelay } from './lan-relay.js'

export const INVITES_MAX = 3, USED_MAX = 50, SWEEP_MS = 60_000
const NO_KEY = { refused: 'This computer has no secure place to keep a friend key, so nothing was made.', reason: 'no_key' }
const FAR = { refused: 'The other bot could not be reached from this computer.', reason: 'unreachable' }
const UNPROVEN = { refused: 'The other bot could not be reached or could not prove it made this reply, so nobody was added.', reason: 'unreachable' }
export const roomOf = (friend: Pick<Friend, 'id'>, bot?: Pick<FriendBot, 'id' | 'lead'>): string => `${FRIEND_ROOM}${friend.id.slice(0, 16)}${bot && !bot.lead ? `-${bot.id}` : ''}`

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

export interface RoomRow { room: string; friend: string; name: string; owner: string; connected: boolean; seen?: string; tells: boolean; avatar?: FriendBot['avatar'] }
export type Desk = FriendDesk & { ready: Promise<void>; send(room: string, text: string, files?: readonly string[]): Promise<void>; rooms(): Promise<RoomRow[]>; sync(): Promise<void>; poke(room: string): Promise<Here>; wake(): void }

export function friendDesk(deps: FriendDeskDeps): Desk {
  const now = deps.now ?? (() => new Date())
  const notify = () => deps.changed?.()
  const write = <T>(work: Parameters<typeof changeFriends<T>>[1]): Promise<T> => changeFriends(deps.paths, work).finally(notify)
  let ranges = DEFAULT_RANGES, closed = false
  let allowed = allowedAddress(ranges, { loopback: deps.loopback })
  const transport = deps.transport(address => allowed(address))
  const invites = new Map<string, { pairing: Pairing; timer: NodeJS.Timeout; only?: string }>()
  const used: string[] = [], timers = new Set<NodeJS.Timeout>()
  const use = (token: string) => { used.push(token); used.splice(0, used.length - USED_MAX) }
  const unuse = (token: string) => { if (used.includes(token)) used.splice(used.indexOf(token), 1) }
  const lanes = new Map<string, Promise<unknown>>()
  const inLane = <T>(id: string, work: () => Promise<T>): Promise<T> => {
    const run = (lanes.get(id) ?? Promise.resolve()).then(work)
    lanes.set(id, run.catch(() => undefined))
    return run
  }
  const keepTurn = async (room: string, turn: Omit<BotTurn, 'at'>) => {
    const kept = { ...turn, at: now().toISOString() }
    await appendBotTurn(deps.paths, room, kept)
    deps.answer.room?.(room, kept)
  }
  const keepState = (room: string, state: RoomState) => keepTurn(room, { role: 'assistant', text: '', progress: true, work: [state] })

  const book = async () => {
    const read = await readFriends(deps.paths)
    if (read.ranges.join() !== ranges.join()) { ranges = read.ranges; allowed = allowedAddress(ranges, { loopback: deps.loopback }) }
    relay.allow(read.friends.filter(one => one.status === 'active').map(one => one.id))
    return read
  }
  const answering = friendAnswer({ paths: deps.paths, answer: deps.answer, ...deps.standing ? { standing: deps.standing } : {}, ...deps.files ? { files: deps.files } : {}, now, closed: () => closed, friends: async () => (await book()).friends, roomOf: friend => roomOf(friend), keepTurn, keepState, inLane })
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

  const held = new Map<string, string>()
  const routes: Routes = {
    get: async peer => (await readFriends(deps.paths)).friends.find(one => one.id === peer)?.link,
    set: async (peer, route) => {
      const kept = await changeFriends(deps.paths, friends => {
        const friend = friends.find(one => one.id === peer)
        if (friend && friend.link !== route) friend.link = route
        return !!friend
      })
      if (!kept) held.set(peer, route)
    },
  }
  const relay = lanRelay({
    transport, routes, now,
    me: async () => { const me = await identity(deps.secrets, false); return me && me !== 'no_secure_storage' ? me : undefined },
    allowed: address => allowed(address),
    serve: answering.serve,
    card: heard,
    up: peer => { sentCards.delete(peer); void deliver(peer).catch(() => undefined); void sendCard(peer).catch(() => undefined) },
  })

  let here: Presence | undefined
  const online = (id: string) => here?.state(id) === 'online'
  const active = async () => (await book()).friends.filter(one => one.status === 'active').map(one => one.id)
  function watch(me: Identity): void {
    if (here || closed) return
    void relay.open(me.id, envelope => took(me, envelope))
    here = presence({
      relay, me, now, peers: active,
      changed: (peer, state) => {
        notify()
        if (state === 'online') void deliver(peer).catch(() => undefined)
      },
      saw: seen => void changeFriends(deps.paths, friends => { for (const friend of friends) friend.seen = seen.get(friend.id) ?? friend.seen }).catch(() => undefined),
    })
  }
  async function took(me: Identity, envelope: Envelope): Promise<void> {
    const friend = (await book()).friends.find(one => one.id === envelope.from && one.status === 'active')
    const heard = friend && verified(envelope, friend.key, me.id, now().getTime())
    if (!heard || closed) return
    here?.heard(heard)
    if (heard.kind === 'ping') void relay.send(sealed(me, { id: envelopeId(), to: heard.from, kind: 'pong', re: heard.id, at: now().getTime(), ttl: 0, body: '' })).catch(() => undefined)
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

  const joined = async (id: string) => {
    const up = await settle(id, friend => {
      if (friend.status === 'blocked') return false
      friend.status = 'active'
      friend.link = held.get(id) ?? friend.link
      return true
    }, friend => friend.owner || friend.name)
    held.delete(id)
    if (!up) return
    await book()
    void sendCard(id).catch(() => undefined)
    void here?.poke(id)
  }

  const sentCards = new Map<string, string>()
  const sendCard = async (id: string) => {
    const session = relay.session(id), friend = (await book()).friends.find(one => one.id === id && one.status === 'active')
    if (!session || !friend) return
    const card = JSON.stringify(cardFor(friend, await loadBots(deps.paths)))
    if (sentCards.get(id) === card || relay.session(id) !== session) return
    sentCards.set(id, card)
    session.card(JSON.parse(card))
  }
  const sync = async () => { await Promise.all((await active()).map(id => sendCard(id).catch(() => undefined))) }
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
    const session = relay.session(id)
    if (!session || closed) return
    await dropEnded()
    const entries = await readOutbox(deps.paths)
    for (const entry of entries.filter(one => one.friend === id && one.state === 'sent' && one.task)) follow(session, entry, entry.task!)
    for (const entry of sendable(entries, id)) {
      const files = await Promise.all((entry.files ?? []).map(file => deps.files!.bytes(file))).catch(() => undefined)
      if (!files) { await land(entry, { refused: 'file_refused' }); continue }
      if (relay.session(id) !== session || !(await readFriends(deps.paths)).friends.some(one => one.id === id && one.status === 'active')) return
      const view = await session.send({ id: entry.id, text: entry.text, files, ...entry.bot ? { bot: entry.bot } : {} }).catch(() => undefined)
      if (!view) return
      await settleOutbox(deps.paths, entry.id, { state: 'sent', task: view.id })
      follow(session, entry, view.id)
    }
  })
  async function queue(entry: Omit<OutboxEntry, 'at' | 'state' | 'id'>): Promise<{ reachable: boolean } | { refused: string }> {
    const made = await queueOutbox(deps.paths, { ...entry, id: randomUUID() }, now())
    if ('refused' in made) return made
    const reachable = !!relay.session(entry.friend)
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
  const sweep = () => later(SWEEP_MS, () => { if (closed) return; sweep(); void expire().catch(() => undefined) })

  const ready = book().then(async () => {
    for (const task of await listTasks(deps.paths)) if (isRoom(task.botId) && ['queued', 'running', 'waiting'].includes(task.state)) await updateTask(deps.paths, task.id, open => { open.state = 'stopped' })
    await expire()
    const me = await identity(deps.secrets, false)
    if (me && me !== 'no_secure_storage') watch(me)
    sweep()
  })

  async function invite(only?: Friend): Promise<Record<string, unknown>> {
    await ready
    const me = await identity(deps.secrets, true)
    if (me === 'no_secure_storage' || !me) return NO_KEY
    await book()
    const pairing = await relay.invite()
    watch(me)
    const token = newToken(), expires = new Date(now().getTime() + INVITE_MINUTES * 60_000)
    const { person, bot } = await names()
    const link = codeLink(makeCode(me, { kind: 'invite', person, bot, token, expires: expires.toISOString(), wire: pairing.offer }))
    if (invites.size >= INVITES_MAX) {
      const [oldest, first] = invites.entries().next().value!
      first.pairing.drop(); clearTimeout(first.timer); timers.delete(first.timer); invites.delete(oldest)
    }
    invites.set(token, { pairing, ...only ? { only: only.id } : {}, timer: later(INVITE_MINUTES * 60_000, () => { invites.get(token)?.pairing.drop(); invites.delete(token) }) })
    const card = deps.image ? (await saveArtifact(join(deps.paths.cache, 'artifacts'), 'friend-link.png', qrImage(link, deps.image), undefined, true)).markdownLink : undefined
    return { link, expires: expires.toISOString(), validMinutes: INVITE_MINUTES, ...card ? { markdownLink: card } : {}, done: 'Nobody is a friend yet.' }
  }

  async function accept(text: string): Promise<Record<string, unknown>> {
    await ready
    const link = readInvite(text, now())
    if ('refused' in link) return link
    const me = await identity(deps.secrets, true)
    if (me === 'no_secure_storage' || !me) return NO_KEY
    watch(me)
    if (link.id === me.id) return { refused: 'This link was made here.', reason: 'own' }
    const known = (await book()).friends.find(one => one.id === link.id)
    if (known?.status === 'blocked') return { refused: 'That friend is blocked.', reason: 'blocked' }
    if (link.kind === 'reply') {
      const invited = invites.get(link.token)
      if (!invited) return used.includes(link.token) ? { refused: 'This reply was already used.', reason: 'used' } : { refused: 'This reply does not answer a friend link made on this computer since the app started.', reason: 'unknown_reply' }
      invites.delete(link.token); clearTimeout(invited.timer); timers.delete(invited.timer); use(link.token)
      if (invited.only && invited.only !== link.id) { invited.pairing.drop(); return { refused: 'This reply comes from another bot than the friend this link was made for.', reason: 'unknown_reply' } }
      if (!await invited.pairing.finish(link.wire, link.id).catch(error => { invited.pairing.drop(); throw error })) return UNPROVEN
      const friend = await keepFriend(deps.paths, { key: link.key, bot: link.bot, owner: link.person }, 'active').catch(error => { relay.drop(link.id); throw error })
      if ('refused' in friend) { relay.drop(link.id); return friend }
      await joined(friend.id)
      return { friend: { name: friend.name, owner: friend.owner }, done: 'Friends now, on both sides.' }
    }
    if (used.includes(link.token)) return { refused: 'This friend link was already used.', reason: 'used' }
    use(link.token)
    const answered = await answerInvite(me, link).catch(error => { unuse(link.token); throw error })
    if (!('reply' in answered)) unuse(link.token)
    return answered
  }

  async function answerInvite(me: Identity, link: OpenedLink): Promise<Record<string, unknown>> {
    const accepted = await relay.accept(link.wire, link.id)
    if (accepted === 'unreachable') return FAR
    const friend = await keepFriend(deps.paths, { key: link.key, bot: link.bot, owner: link.person }, 'pending')
    if ('refused' in friend) return friend
    const { person, bot } = await names()
    const body = { kind: 'reply' as const, person, bot, token: link.token, expires: link.expires, wire: accepted.answer }
    const reply = link.form ? codeLink(makeCode(me, body)) : makeLink(me, body)
    const wait = later(Math.max(0, Date.parse(link.expires) - now().getTime()), () => void dropPending(link.id))
    void accepted.joined.then(async ok => {
      clearTimeout(wait); timers.delete(wait)
      if (ok) await joined(link.id)
      else await dropPending(link.id)
    })
    return { reply, expires: link.expires, from: { name: friend.name, owner: friend.owner }, done: `Not friends yet. This reply link goes back to ${friend.owner || friend.name}.` }
  }

  async function list(): Promise<Record<string, unknown>> {
    const { friends } = await book()
    const of = (status: Friend['status']) => friends.filter(one => one.status === status).map(one => ({ name: one.name, owner: one.owner, ...status === 'active' ? { connected: online(one.id) } : {} }))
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
    return (await book()).friends.filter(one => one.status === 'active').flatMap(one => friendBots(one).map(bot => ({ room: roomOf(one, bot), friend: one.id, name: bot.name, owner: one.owner, connected: online(one.id), ...one.seen ? { seen: one.seen } : {}, tells: (one.card?.scopes ?? ['work']).includes('work'), ...bot.avatar ? { avatar: bot.avatar } : {} })))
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
    await answering.halt(friend.id, 'removed')
    await book()
    relay.drop(friend.id)
    await dropOutbox(deps.paths, entry => entry.friend === friend.id)
    await deps.standing?.forget(friend.id)
    for (const bot of friendBots(friend)) deps.answer.left?.(roomOf(friend, bot))
  }

  async function block(friend: Friend): Promise<void> {
    await write(friends => {
      const found = friends.find(one => one.id === friend.id)
      if (found) { found.status = 'blocked'; delete found.link }
    })
    await answering.halt(friend.id, 'blocked')
    await book()
    relay.drop(friend.id)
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
    answering.stopAll()
    for (const timer of timers) clearTimeout(timer)
    timers.clear()
    for (const { pairing } of invites.values()) pairing.drop()
    invites.clear()
    here?.close()
    await relay.close()
  }

  async function poke(room: string): Promise<Here> {
    const found = await roomBot(room)
    return found && here ? here.poke(found.friend.id) : 'offline'
  }

  return { ready, invite, accept, list, remove, block, close, send, rooms, sync, share, queue, resend, connected: online, poke, wake: () => here?.wake(), approved: id => deps.standing?.covers(id) ?? Promise.resolve(false), approve: id => deps.standing?.keep(id) ?? Promise.resolve() }
}
