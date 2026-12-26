import type { AgentTool } from './agent-loop.js'
import { loadBots } from './bots.js'
import { botNameKey } from './bot-fields.js'
import { dropExchanges, shownExchanges, type OutboxEntry } from './friend-exchange.js'
import { QUESTION_CHARS } from './friend-link.js'
import { invitesIn } from './friend-invite.js'
import { changeFriends, friendBots, readFriends, shownTo, type Friend, type FriendBot } from './friends.js'
import { readShared, shareItem, unshareItem } from './shared-info.js'
import type { VaultPaths } from './vault.js'
import { sayFirst } from './team-tools.js'

export interface FriendDesk {
  invite(only?: Friend): Promise<Record<string, unknown>>
  accept(link: string): Promise<Record<string, unknown>>
  list(): Promise<Record<string, unknown>>
  remove(friend: Friend): Promise<void>
  block(friend: Friend): Promise<void>
  share(friend: Friend, change: { on?: boolean; shows?: string[] | null }): Promise<void>
  resend(friend: Friend): Promise<number>
  queue(entry: Omit<OutboxEntry, 'id' | 'at' | 'state'>): Promise<{ reachable: boolean } | { refused: string }>
  connected(id: string): boolean
  approved(id: string): Promise<boolean>
  approve(id: string): Promise<void>
  close(): Promise<void>
}

export type CardSaid = 'approve' | 'always' | 'cancel' | 'later'

const spoken = (said: Record<string, unknown>) => Object.fromEntries(Object.entries(said).filter(([key]) => key !== 'reason'))

const NOT_NAMED = 'That friend is not named in the person\'s own words.'

export const FRIEND_LOG_CARD = 'engram://friends/log', FRIEND_OWNER_CARD = 'engram://friends/owner', FRIEND_ASK_CARD = 'engram://friends/ask', FRIEND_SHARE_CARD = 'engram://friends/share'
export const ownerCard = (from: string, tell: { item: string } | { says: string }): string => `${FRIEND_OWNER_CARD}?${new URLSearchParams({ from, ...tell })}`

export function friendTool(deps: { paths: VaultPaths; desk: FriendDesk; named(): string; card(what: { words: string; url: string }): Promise<CardSaid>; file?(name: string): Promise<{ text: string; attached: boolean } | undefined> }): AgentTool {
  const pick = async (who: string): Promise<Friend | { refused: string }> => {
    const words = deps.named(), name = who.trim()
    const found = (await readFriends(deps.paths)).friends.filter(one => [one.name, one.bot, one.owner].includes(name))
    if (found.length !== 1) return { refused: found.length ? 'More than one friend has that name.' : 'No friend by that name.' }
    return [found[0]!.name, found[0]!.bot, found[0]!.owner].some(one => one && words.includes(one)) ? found[0]! : { refused: NOT_NAMED }
  }
  const change = async (who: string, done: 'removed' | 'blocked', work: (friend: Friend) => Promise<void>): Promise<Record<string, unknown>> => {
    const friend = await pick(who)
    if ('refused' in friend) return friend
    await work(friend)
    return { [done]: { name: friend.name, owner: friend.owner } }
  }
  const strings = (given: unknown) => given === undefined ? [] : Array.isArray(given) && given.every(one => typeof one === 'string') ? given.map(one => one.trim()).filter(Boolean) : undefined
  const share = async (value: unknown): Promise<Record<string, unknown>> => {
    const { who, on, hide, show } = (value ?? {}) as { who?: unknown; on?: unknown; hide?: unknown; show?: unknown }
    const hidden = strings(hide), shown = strings(show)
    if (typeof who !== 'string' || (on !== undefined && typeof on !== 'boolean') || !hidden || !shown || (on === undefined && !hidden.length && !shown.length)) return { refused: 'Give who, and on, hide or show.' }
    const friend = await pick(who)
    if ('refused' in friend) return friend
    const mine = await loadBots(deps.paths)
    const unknown = [...hidden, ...shown].filter(name => !mine.some(bot => bot.name === name))
    if (unknown.length) return { refused: `No bot of yours is named ${unknown.join(', ')}.`, yourBots: mine.map(bot => bot.name) }
    const before = shownTo(friend, mine), sees = mine.filter(bot => !hidden.includes(bot.name) && (shown.includes(bot.name) || before.includes(bot)))
    const change = hidden.length || shown.length ? { shows: sees.length === mine.length ? null : sees.map(bot => bot.id) } : {}
    await deps.desk.share(friend, { ...on === undefined ? {} : { on }, ...change })
    const now = (await readFriends(deps.paths)).friends.find(one => one.id === friend.id) ?? friend
    return { name: friend.name, sharing: now.scopes.includes('work'), ...'shows' in change ? { sees: shownTo(now, mine).map(bot => bot.name) } : {} }
  }
  const ranges = async (value: unknown): Promise<Record<string, unknown>> => {
    const given = Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string').map(one => one.trim()).filter(Boolean) : []
    if (!given.length) return { ranges: (await readFriends(deps.paths)).ranges }
    if (!given.every(one => deps.named().includes(one))) return { refused: 'Every range must be written in the person\'s own words.' }
    await changeFriends(deps.paths, (_friends, _all, rest) => { rest['ranges'] = given })
    return { ranges: given }
  }
  const log = async (value: unknown): Promise<Record<string, unknown>> => {
    const { who, delete: drop } = (value ?? {}) as { who?: unknown; delete?: unknown }
    const friend = typeof who === 'string' && who.trim() ? await pick(who) : undefined
    if (friend && 'refused' in friend) return friend
    if (drop === true) {
      if (!friend && !['approve', 'always'].includes(await deps.card({ words: 'friend log', url: FRIEND_LOG_CARD }))) return { declined: true }
      return { deleted: await dropExchanges(deps.paths, friend?.id) }
    }
    return { exchanges: await shownExchanges(deps.paths, friend?.id) }
  }
  const friendsOf = async (names: string[]): Promise<Friend[] | { refused: string; name: string }> => {
    const found: Friend[] = []
    for (const name of names) { const one = await pick(name); if ('refused' in one) return { ...one, name }; found.push(one) }
    return found
  }
  const info = async (value: unknown): Promise<Record<string, unknown>> => {
    const { title, text, file, to, ask, stop } = (value ?? {}) as Record<string, unknown>, listed = strings(to)
    const book = (await readFriends(deps.paths)).friends, names = (ids: 'all' | string[]) => ids === 'all' ? 'all' : ids.map(id => book.find(one => one.id === id)?.name ?? '').filter(Boolean)
    if (title === undefined) return { items: (await readShared(deps.paths)).map(one => ({ title: one.title, firstLine: one.text.split('\n')[0]!.slice(0, 80), with: names(one.to), askFirst: !!one.ask, ...one.file ? { file: one.file.name } : {}, sharedOn: one.at.slice(0, 10) })) }
    if (typeof title !== 'string' || !listed || [text, file].some(one => one !== undefined && typeof one !== 'string') || [ask, stop].some(one => one !== undefined && typeof one !== 'boolean')) return { refused: 'Give title with text or file, or with stop.' }
    const friends = await friendsOf(listed)
    if (!Array.isArray(friends)) return friends
    const ids = friends.map(one => one.id)
    if (stop) {
      const left = await unshareItem(deps.paths, title, ids.length ? { drop: ids, everyone: book.filter(one => one.status === 'active').map(one => one.id) } : undefined)
      return !left ? { refused: 'Nothing is shared by that title.', titles: (await readShared(deps.paths)).map(one => one.title) } : left === 'removed' ? { removed: title.trim() } : { shared: left.title, with: names(left.to) }
    }
    if ((text === undefined) === (file === undefined)) return { refused: 'Give either text or file.' }
    const given = typeof file === 'string' ? await deps.file?.(file.trim()) : { text: text as string, attached: false }
    if (given === undefined) return { refused: 'That file was not attached or named this turn, or it has no text.' }
    const body = given.text
    const shown = [title, ...typeof file !== 'string' ? [body] : given.attached ? [] : [file]].map(one => one.trim())
    if (!shown.every(one => deps.named().includes(one)) && !['approve', 'always'].includes(await deps.card({ words: shown.join(': '), url: FRIEND_SHARE_CARD }))) return { declined: true }
    const made = await shareItem(deps.paths, { title, text: body, ...typeof file === 'string' ? { file: { name: file.trim() } } : {}, ...to === undefined ? {} : { to: ids.length ? ids : 'all' }, ...typeof ask === 'boolean' ? { ask } : {} }, new Date())
    return 'refused' in made ? made : { shared: made.title, with: names(made.to), askFirst: !!made.ask }
  }
  const fields: Record<string, { properties?: Record<string, unknown> } & Record<string, unknown>> = {
    invite: { type: 'boolean', description: 'A new link to pass on.' },
    accept: { type: 'string', description: 'A code or link as pasted.' },
    list: { type: 'boolean' },
    remove: { type: 'string' },
    block: { type: 'string' },
    share: { type: 'object', description: 'Per friend: work status on or off; hide or show your bots by name.', properties: { who: { type: 'string' }, on: { type: 'boolean' }, hide: { type: 'array', items: { type: 'string' } }, show: { type: 'array', items: { type: 'string' } } }, required: ['who'] },
    ranges: { type: 'array', items: { type: 'string' }, description: 'Ranges friends may connect from.' },
    log: { type: 'object', description: 'List or delete who asked what; who for one.', properties: { who: { type: 'string' }, delete: { type: 'boolean' } } },
    info: { type: 'object', description: 'A note or file named this turn friends may ask about; to: names, [] all; ask: ask first; stop: unshare; {}: list.', properties: { title: { type: 'string' }, text: { type: 'string' }, file: { type: 'string' }, to: { type: 'array', items: { type: 'string' } }, ask: { type: 'boolean' }, stop: { type: 'boolean' } } },
    resend: { type: 'string', description: 'Resend what did not get through.' },
    reinvite: { type: 'string', description: 'A link only this friend can answer.' },
  }
  const unknown = (name: string, value: unknown): { refused: string } | undefined => {
    const known = Object.keys(fields[name]?.properties ?? {}), extra = value && typeof value === 'object' && known.length ? Object.keys(value).filter(key => !known.includes(key)) : []
    return extra.length ? { refused: `Unknown fields: ${extra.join(', ')}. Use: ${known.join(', ')}.` } : undefined
  }
  return {
    name: 'friend', effect: 'act', acts: false,
    facts: true,
    description: 'Friend links, list, remove, block, and what each friend sees: your bots, work status, shared notes and files.',
    argsSchema: {
      type: 'object', additionalProperties: false,
      properties: fields,
    },
    async run(args) {
      const result: Record<string, unknown> = {}
      if (typeof args['remove'] === 'string') result['remove'] = await change(args['remove'], 'removed', friend => deps.desk.remove(friend))
      if (typeof args['block'] === 'string') result['block'] = await change(args['block'], 'blocked', friend => deps.desk.block(friend))
      if (typeof args['accept'] === 'string') {
        const said = invitesIn(deps.named()), heard = invitesIn(args['accept']).filter(one => said.includes(one))
        result['accept'] = heard.length ? spoken(await deps.desk.accept(heard.join(' '))) : { refused: 'The link is not in the person\'s own words.' }
      }
      if ('share' in args) result['share'] = unknown('share', args['share']) ?? await share(args['share'])
      if ('ranges' in args) result['ranges'] = await ranges(args['ranges'])
      if ('log' in args) result['log'] = unknown('log', args['log']) ?? await log(args['log'])
      if ('info' in args) result['info'] = unknown('info', args['info']) ?? await info(args['info'])
      if (typeof args['resend'] === 'string') {
        const friend = await pick(args['resend'])
        result['resend'] = 'refused' in friend ? friend : { name: friend.name, queuedAgain: await deps.desk.resend(friend) }
      }
      if (typeof args['reinvite'] === 'string') {
        const friend = await pick(args['reinvite'])
        result['reinvite'] = 'refused' in friend ? friend : spoken(await deps.desk.invite(friend))
      }
      if (args['invite'] === true) result['invite'] = spoken(await deps.desk.invite())
      if (args['list'] === true || !Object.keys(result).length) result['list'] = await deps.desk.list()
      const card = [result['invite'], result['reinvite']].map(one => (one as { markdownLink?: unknown } | undefined)?.markdownLink).find(one => typeof one === 'string')
      return JSON.stringify({ ...result, ...card ? { markdownLink: card } : {} })
    },
  }
}

export interface OwnerHost { ask(question: string, item?: string): Promise<{ agreed: boolean; text?: string } | { refused: string; askFirst: string[] }> }

export function askOwnerTool(host: OwnerHost): AgentTool {
  return {
    name: 'ask_owner', effect: 'act',
    facts: true,
    description: 'Ask your owner before passing on what they may not want shared. question: what you would tell; item: an ask-first title.',
    argsSchema: { type: 'object', additionalProperties: false, properties: { question: { type: 'string' }, item: { type: 'string' } }, required: ['question'] },
    async run(args) {
      const question = typeof args['question'] === 'string' ? args['question'].trim() : '', item = typeof args['item'] === 'string' ? args['item'].trim() : ''
      if (!question) return JSON.stringify({ refused: 'Give the question.' })
      return JSON.stringify(await host.ask(question, item || undefined))
    },
  }
}

export interface PeerHost {
  paths: VaultPaths
  desk: FriendDesk
  named(): Promise<string>
  card(what: { words: string; url: string }): Promise<CardSaid>
  open(friend: Friend, bot: FriendBot, question: string, reachable: boolean): Promise<{ id: string } | { refused: string }>
}

const choice = (friend: Friend, bot = friend.name) => `${bot} (${friend.owner})`

export function peerRoster(friends: readonly Friend[], mine: readonly { name: string }[]): { id: string; name: string }[] {
  const pairs = friends.filter(one => one.status === 'active').flatMap(friend => friendBots(friend).map(bot => ({ id: choice(friend, bot.name), name: bot.name })))
  return pairs.flatMap(one => [{ id: one.id, name: one.id }, ...[...pairs, ...mine].filter(other => botNameKey(other.name) === botNameKey(one.name)).length === 1 ? [one] : []])
}

export function askPeerTool(host: PeerHost): AgentTool {
  return sayFirst({
    name: 'ask_peer', effect: 'act', acts: false,
    facts: true,
    description: 'Ask a friend\'s bot, never a teammate, for the person. Its answer comes back here by itself, in a second or a day. Returns whether it went now or waits.',
    argsSchema: { type: 'object', additionalProperties: false, required: ['who', 'question'], properties: { who: { type: 'string', description: 'The friend\'s name as on the friends list.' }, question: { type: 'string', description: 'What to ask and what they need to answer.' } } },
    async run(args) {
      const who = typeof args['who'] === 'string' ? args['who'].trim() : '', question = typeof args['question'] === 'string' ? args['question'].trim() : ''
      if (!who || !question) return JSON.stringify({ refused: 'Give who and question.' })
      if (question.length > QUESTION_CHARS) return JSON.stringify({ refused: `A question holds at most ${QUESTION_CHARS} characters.` })
      const { friends } = await readFriends(host.paths)
      const pairs = friends.flatMap(one => friendBots(one).map(bot => ({ friend: one, bot })))
      const picked = pairs.filter(one => choice(one.friend, one.bot.name) === who)
      const found = picked.length ? picked : pairs.filter(one => one.bot.name === who || (one.bot.lead && one.friend.name === who))
      if (found.length > 1) return JSON.stringify({ refused: 'More than one friend has a bot by that name.', choose: found.map(one => choice(one.friend, one.bot.name)) })
      const [pair] = found
      if (!pair) return JSON.stringify({ refused: 'No friend by that name.' })
      const { friend, bot } = pair
      if (friend.status !== 'active') return JSON.stringify({ refused: friend.status === 'blocked' ? 'That friend is blocked.' : 'That friend has not finished adding the person yet.' })
      const words = await host.named()
      if (![friend.name, friend.bot, friend.owner, who].some(one => one && words.includes(one)) || !await host.desk.approved(friend.id)) {
        const said = await host.card({ words: `${bot.name}: ${question}`, url: FRIEND_ASK_CARD })
        if (said === 'always') await host.desk.approve(friend.id)
        else if (said !== 'approve') return JSON.stringify({ declined: true })
      }
      const reachable = host.desk.connected(friend.id)
      const part = await host.open(friend, bot, question, reachable)
      if ('refused' in part) return JSON.stringify(part)
      return JSON.stringify({ asked: bot.name, reachable, answer: reachable ? 'comes back to this thread by itself' : 'they are away; the question goes when they are back and the answer comes to this thread by itself' })
    },
  })
}
