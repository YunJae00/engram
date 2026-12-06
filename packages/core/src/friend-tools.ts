import type { AgentTool } from './agent-loop.js'
import { dropExchanges, readExchanges } from './friend-exchange.js'
import { changeFriends, readFriends, type Friend } from './friends.js'
import type { VaultPaths } from './vault.js'

export interface FriendDesk {
  invite(): Promise<Record<string, unknown>>
  accept(link: string): Promise<Record<string, unknown>>
  list(): Promise<Record<string, unknown>>
  remove(friend: Friend): Promise<void>
  block(friend: Friend): Promise<void>
  close(): Promise<void>
}

const NOT_NAMED = 'That friend is not named in the person\'s own words.'

export const FRIEND_LOG_CARD = 'engram://friends/log', FRIEND_OWNER_CARD = 'engram://friends/owner'

export function friendTool(deps: { paths: VaultPaths; desk: FriendDesk; named(): string; card(what: { words: string; url: string }): Promise<boolean> }): AgentTool {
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
  const share = async (value: unknown): Promise<Record<string, unknown>> => {
    const { who, on } = (value ?? {}) as { who?: unknown; on?: unknown }
    if (typeof who !== 'string' || typeof on !== 'boolean') return { refused: 'Give who and on.' }
    const friend = await pick(who)
    if ('refused' in friend) return friend
    await changeFriends(deps.paths, friends => { const found = friends.find(one => one.id === friend.id); if (found) found.scopes = on ? ['work'] : [] })
    return { name: friend.name, sharing: on }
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
      if (!friend && !await deps.card({ words: 'friend log', url: FRIEND_LOG_CARD })) return { declined: true }
      return { deleted: await dropExchanges(deps.paths, friend?.id) }
    }
    return { exchanges: (await readExchanges(deps.paths, friend?.id)).map(({ at, name, direction, question, answer, state }) => ({ at, name, direction, question, ...answer === undefined ? {} : { answer }, state })) }
  }
  return {
    name: 'friend',
    facts: true,
    description: 'Make a friend link for another person\'s bot, open a friend or reply link the person pasted this turn, list friends, or remove or block one the person names. Returns what was done or why not.',
    argsSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        invite: { type: 'boolean', description: 'Make a new friend link for the person to give to someone.' },
        accept: { type: 'string', description: 'A friend link or reply link, copied exactly from the person\'s message.' },
        list: { type: 'boolean', description: 'List friends.' },
        remove: { type: 'string', description: 'Name of a friend\'s bot or its owner, to remove.' },
        block: { type: 'string', description: 'Name of a friend\'s bot or its owner, to block.' },
        share: { type: 'object', description: 'Turn sharing your team\'s work status with a named friend on or off.', properties: { who: { type: 'string' }, on: { type: 'boolean' } }, required: ['who', 'on'] },
        ranges: { type: 'array', items: { type: 'string' }, description: 'Network ranges friends may connect from, as the person wrote them.' },
        log: { type: 'object', description: 'List what was exchanged with friends\' bots, or delete it; who for one friend.', properties: { who: { type: 'string' }, delete: { type: 'boolean' } } },
      },
    },
    async run(args) {
      const result: Record<string, unknown> = {}
      if (typeof args['remove'] === 'string') result['remove'] = await change(args['remove'], 'removed', friend => deps.desk.remove(friend))
      if (typeof args['block'] === 'string') result['block'] = await change(args['block'], 'blocked', friend => deps.desk.block(friend))
      if (typeof args['accept'] === 'string') {
        const link = args['accept'].trim()
        result['accept'] = link && deps.named().includes(link) ? await deps.desk.accept(link) : { refused: 'The link is not in the person\'s own words.' }
      }
      if ('share' in args) result['share'] = await share(args['share'])
      if ('ranges' in args) result['ranges'] = await ranges(args['ranges'])
      if ('log' in args) result['log'] = await log(args['log'])
      if (args['invite'] === true) result['invite'] = await deps.desk.invite()
      if (args['list'] === true || !Object.keys(result).length) result['list'] = await deps.desk.list()
      return JSON.stringify(result)
    },
  }
}

export interface OwnerHost { ask(question: string): Promise<boolean> }

export function askOwnerTool(host: OwnerHost): AgentTool {
  return {
    name: 'ask_owner',
    facts: true,
    description: 'Ask your owner before you pass on something they may not want shared. question: what you would tell, in a few words. Returns whether they agreed.',
    argsSchema: { type: 'object', additionalProperties: false, properties: { question: { type: 'string' } }, required: ['question'] },
    async run(args) {
      const question = typeof args['question'] === 'string' ? args['question'].trim() : ''
      if (!question) return JSON.stringify({ refused: 'Give the question.' })
      return JSON.stringify({ agreed: await host.ask(question) })
    },
  }
}
