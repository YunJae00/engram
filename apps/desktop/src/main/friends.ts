import { allowedAddress, changeFriends, DEFAULT_RANGES, identity, INVITE_MINUTES, keepFriend, LINK_CHARS, loadBots, makeLink, newToken, openLink, openSession, readFriends, type Channel, type Friend, type FriendDesk, type Identity, type OpenedLink, type FriendSecrets, type Invitation, type Outcome, type Session, type Transport, type VaultPaths } from 'core'

export const INVITES_MAX = 3
const NO_KEY = { refused: 'This computer has no secure place to keep a friend key, so nothing was made.' }
const FAR = { refused: 'The other bot could not be reached from this computer.' }

export interface FriendDeskDeps {
  paths: VaultPaths
  secrets: FriendSecrets
  transport(allowed: (address: string) => boolean): Transport
  person?: string
  loopback?: boolean
  now?(): Date
}

export function friendDesk(deps: FriendDeskDeps): FriendDesk & { ready: Promise<void> } {
  const now = deps.now ?? (() => new Date())
  let ranges = DEFAULT_RANGES, closed = false
  let allowed = allowedAddress(ranges, { loopback: deps.loopback })
  const transport = deps.transport(address => allowed(address))
  const invites = new Map<string, { invitation: Invitation; timer: NodeJS.Timeout }>()
  const opened = new Set<string>(), timers = new Set<NodeJS.Timeout>()
  const sessions = new Map<string, Session>()
  const serve = async (): Promise<Outcome> => ({ refused: 'not_shared' })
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
  const dropPending = (id: string) => changeFriends(deps.paths, (_friends, all) => {
    const at = all.findIndex(one => (one as Friend).id === id && (one as Friend).status === 'pending')
    if (at >= 0) all.splice(at, 1)
  })

  async function connect(channel: Channel, expected: (id: string) => boolean): Promise<Session | undefined> {
    const me = await identity(deps.secrets, false)
    if (closed || !me || me === 'no_secure_storage') { channel.close(); return undefined }
    const done = await openSession(channel, me, expected, allowed, serve)
    if (!done || closed) { done?.session.close(); return undefined }
    sessions.get(done.id)?.close()
    sessions.set(done.id, done.session)
    void done.session.closed.then(() => { if (sessions.get(done.id) === done.session) sessions.delete(done.id) })
    return done.session
  }

  const noteUp = (id: string, channel: Channel) => changeFriends(deps.paths, friends => {
    const friend = friends.find(one => one.id === id)
    if (!friend || friend.status === 'blocked') return false
    friend.status = 'active'
    friend.link = transport.next(channel)
    friend.seen = now().toISOString()
    return true
  })

  async function reach(friend: Friend): Promise<void> {
    if (!friend.link) return
    const channel = await transport.again(friend.link)
    if (channel === 'unreachable') return
    if (await connect(channel, id => id === friend.id)) await noteUp(friend.id, channel)
  }

  transport.incoming(channel => void (async () => {
    const active = new Set((await book()).friends.filter(one => one.status === 'active').map(one => one.id))
    const session = await connect(channel, id => active.has(id))
    if (session) await noteUp(session.id, channel)
  })())

  const ready = book().then(async read => { await Promise.all(read.friends.filter(one => one.status === 'active').map(friend => reach(friend).catch(() => undefined))) })

  async function invite(): Promise<Record<string, unknown>> {
    await ready
    const me = await identity(deps.secrets, true)
    if (me === 'no_secure_storage' || !me) return NO_KEY
    await book()
    const invitation = await transport.invite()
    const token = newToken(), expires = new Date(now().getTime() + INVITE_MINUTES * 60_000)
    const { person, bot } = await names()
    const link = makeLink(me, { kind: 'invite', person, bot, token, expires: expires.toISOString(), wire: invitation.offer })
    if (link.length > LINK_CHARS) { invitation.drop(); return { refused: 'This computer has too many network addresses for a friend link.' } }
    if (invites.size >= INVITES_MAX) {
      const [oldest, first] = invites.entries().next().value!
      first.invitation.drop(); clearTimeout(first.timer); timers.delete(first.timer); invites.delete(oldest)
    }
    invites.set(token, { invitation, timer: later(INVITE_MINUTES * 60_000, () => { invites.get(token)?.invitation.drop(); invites.delete(token) }) })
    return { link, validMinutes: INVITE_MINUTES, done: 'Nobody is a friend yet. The person gives this link to the other person; friends only after the other bot answers with a reply link and the person opens it here.' }
  }

  async function accept(text: string): Promise<Record<string, unknown>> {
    await ready
    const link = openLink(text, now())
    if ('refused' in link) return link
    const me = await identity(deps.secrets, true)
    if (me === 'no_secure_storage' || !me) return NO_KEY
    if (link.id === me.id) return { refused: 'This link was made here.' }
    const known = (await book()).friends.find(one => one.id === link.id)
    if (known?.status === 'blocked') return { refused: 'That friend is blocked.' }
    if (link.kind === 'reply') {
      const invited = invites.get(link.token)
      if (!invited) return { refused: 'This reply does not answer a friend link made here, or it was already used.' }
      invites.delete(link.token); clearTimeout(invited.timer); timers.delete(invited.timer)
      const channel = await invited.invitation.open(link.wire).catch(error => { invited.invitation.drop(); throw error })
      if (channel === 'unreachable') return FAR
      if (!await connect(channel, id => id === link.id)) return { refused: 'The bot that answered could not prove it is the one that made this reply, so nobody was added.' }
      const friend = await keepFriend(deps.paths, { key: link.key, bot: link.bot, owner: link.person }, 'active').catch(error => { sessions.get(link.id)?.close(); throw error })
      if ('refused' in friend) { sessions.get(link.id)?.close(); return friend }
      await noteUp(friend.id, channel)
      return { friend: { name: friend.name, owner: friend.owner }, done: 'Friends now, on both sides.' }
    }
    if (known?.status === 'active') return { already: { name: known.name, owner: known.owner } }
    if (opened.has(link.token)) return { refused: 'This friend link was already opened.' }
    opened.add(link.token)
    const answered = await answerInvite(me, link).catch(error => { opened.delete(link.token); throw error })
    if (!('reply' in answered)) opened.delete(link.token)
    return answered
  }

  async function answerInvite(me: Identity, link: OpenedLink): Promise<Record<string, unknown>> {
    const accepted = await transport.accept(link.wire)
    if (accepted === 'unreachable') return FAR
    const friend = await keepFriend(deps.paths, { key: link.key, bot: link.bot, owner: link.person }, 'pending')
    if ('refused' in friend) return friend
    const { person, bot } = await names()
    const reply = makeLink(me, { kind: 'reply', person, bot, token: link.token, expires: link.expires, wire: accepted.answer })
    const wait = later(Math.max(0, Date.parse(link.expires) - now().getTime()), () => void dropPending(link.id))
    void accepted.channel.then(async channel => {
      clearTimeout(wait); timers.delete(wait)
      if (channel !== 'unreachable' && await connect(channel, id => id === link.id)) await noteUp(link.id, channel)
      else await dropPending(link.id)
    })
    return { reply, from: { name: friend.name, owner: friend.owner }, done: `Not friends yet. The person must send this reply link back to ${friend.owner || friend.name}; friends only once they open it on their side.` }
  }

  async function list(): Promise<Record<string, unknown>> {
    const { friends } = await book()
    const of = (status: Friend['status']) => friends.filter(one => one.status === status).map(one => ({ name: one.name, owner: one.owner, ...status === 'active' ? { connected: sessions.has(one.id) } : {} }))
    return { friends: of('active'), waiting: of('pending'), blocked: of('blocked') }
  }

  async function remove(friend: Friend): Promise<void> {
    sessions.get(friend.id)?.close()
    await changeFriends(deps.paths, (_friends, all) => {
      const at = all.findIndex(one => (one as Friend).id === friend.id)
      if (at >= 0) all.splice(at, 1)
    })
  }

  async function block(friend: Friend): Promise<void> {
    sessions.get(friend.id)?.close()
    await changeFriends(deps.paths, friends => {
      const found = friends.find(one => one.id === friend.id)
      if (found) { found.status = 'blocked'; delete found.link }
    })
  }

  async function close(): Promise<void> {
    closed = true
    for (const timer of timers) clearTimeout(timer)
    timers.clear()
    for (const { invitation } of invites.values()) invitation.drop()
    invites.clear()
    for (const session of sessions.values()) session.close()
    await Promise.all([...sessions.values()].map(session => session.closed))
    sessions.clear()
  }

  return { ready, invite, accept, list, remove, block, close }
}
