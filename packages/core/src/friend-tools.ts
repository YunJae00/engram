import type { AgentTool } from './agent-loop.js'
import { readFriends, type Friend } from './friends.js'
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

export function friendTool(deps: { paths: VaultPaths; desk: FriendDesk; named(): string }): AgentTool {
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
      if (args['invite'] === true) result['invite'] = await deps.desk.invite()
      if (args['list'] === true || !Object.keys(result).length) result['list'] = await deps.desk.list()
      return JSON.stringify(result)
    },
  }
}
