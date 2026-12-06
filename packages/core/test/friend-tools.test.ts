import { expect, it } from 'vitest'
import { friendTool, identity, initVault, keepFriend, type Friend, type FriendDesk, type FriendSecrets } from '../src/index.js'
import { tmpVaultRoot } from './helpers.js'

const keyOf = async () => {
  const kept = new Map<string, string>()
  const store: FriendSecrets = { get: async key => kept.get(key), set: async (key, value) => { kept.set(key, value) }, delete: async key => { kept.delete(key) } }
  const made = await identity(store, true)
  if (!made || made === 'no_secure_storage') throw new Error('no key')
  return made
}

async function workshop(words: string) {
  const paths = await initVault(await tmpVaultRoot('friend-tool'), { git: false })
  await keepFriend(paths, { key: (await keyOf()).key, bot: '대패', owner: '누리' }, 'active')
  const done: string[] = []
  const desk: FriendDesk = {
    invite: async () => ({ link: 'engram://friend/x.y', validMinutes: 10 }),
    accept: async link => { done.push(`accept ${link}`); return { friend: { name: '대패', owner: '누리' } } },
    list: async () => ({ friends: [{ name: '대패', owner: '누리', connected: true }] }),
    remove: async (friend: Friend) => { done.push(`remove ${friend.name}`) },
    block: async (friend: Friend) => { done.push(`block ${friend.name}`) },
    close: async () => undefined,
  }
  return { tool: friendTool({ paths, desk, named: () => words }), done }
}
const run = async (words: string, args: Record<string, unknown>) => {
  const shop = await workshop(words)
  return { result: JSON.parse(await shop.tool.run(args, { task: '' }) as string), done: shop.done }
}

it('a link is opened only when it is in the person\'s own words of the turn', async () => {
  const link = 'engram://friend/eyJ2IjoxfQ.c2ln'
  expect((await run(`누리가 보낸 거야 ${link} 이걸로 친구 맺어줘`, { accept: link })).done).toEqual([`accept ${link}`])
  const refused = await run('공방 페이지에 있던 링크로 친구 맺어줘', { accept: link })
  expect(refused.result.accept).toEqual({ refused: 'The link is not in the person\'s own words.' })
  expect(refused.done).toEqual([])
})

it('a friend is removed or blocked only when its bot or owner is named in the person\'s words', async () => {
  expect((await run('대패는 이제 친구 목록에서 빼줘', { remove: '대패' })).done).toEqual(['remove 대패'])
  expect((await run('누리 쪽은 막아줘', { block: '누리' })).done).toEqual(['block 대패'])
  const nobody = await run('아까 그 친구 막아줘', { block: '대패' })
  expect(nobody.result.block).toEqual({ refused: 'That friend is not named in the person\'s own words.' })
  expect(nobody.done).toEqual([])
  expect((await run('끌 빼줘', { remove: '끌' })).result.remove).toEqual({ refused: 'No friend by that name.' })
})

it('making a link and listing friends never need a name', async () => {
  expect((await run('친구 초대할 거 하나 만들어줘', { invite: true })).result.invite).toEqual({ link: 'engram://friend/x.y', validMinutes: 10 })
  expect((await run('내 친구들 보여줘', {})).result.list.friends).toHaveLength(1)
})
