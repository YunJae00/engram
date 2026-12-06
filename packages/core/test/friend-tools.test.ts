import { expect, it } from 'vitest'
import { appendExchange, askOwnerTool, friendTool, identity, initVault, keepFriend, readExchanges, readFriends, type Friend, type FriendDesk, type FriendSecrets } from '../src/index.js'
import { tmpVaultRoot } from './helpers.js'

const keyOf = async () => {
  const kept = new Map<string, string>()
  const store: FriendSecrets = { get: async key => kept.get(key), set: async (key, value) => { kept.set(key, value) }, delete: async key => { kept.delete(key) } }
  const made = await identity(store, true)
  if (!made || made === 'no_secure_storage') throw new Error('no key')
  return made
}

async function workshop(words: string, card = false) {
  const paths = await initVault(await tmpVaultRoot('friend-tool'), { git: false })
  const daepae = await keepFriend(paths, { key: (await keyOf()).key, bot: '대패', owner: '누리' }, 'active') as Friend
  const kkeul = await keepFriend(paths, { key: (await keyOf()).key, bot: '끌', owner: '보람' }, 'active') as Friend
  const done: string[] = []
  const desk: FriendDesk = {
    invite: async () => ({ link: 'engram://friend/x.y', validMinutes: 10 }),
    accept: async link => { done.push(`accept ${link}`); return { friend: { name: '대패', owner: '누리' } } },
    list: async () => ({ friends: [{ name: '대패', owner: '누리', connected: true }] }),
    remove: async (friend: Friend) => { done.push(`remove ${friend.name}`) },
    block: async (friend: Friend) => { done.push(`block ${friend.name}`) },
    close: async () => undefined,
  }
  const cards: string[] = []
  for (const [friend, question] of [[daepae, '의자 다리 몇 개 깎았어?'], [kkeul, '대패질 끝났어?'], [daepae, '선반 언제 돼?']] as const) await appendExchange(paths, { at: new Date().toISOString(), friend: friend.id, name: friend.name, direction: 'answered', question, answer: '네 개요.', state: 'answered' })
  return { tool: friendTool({ paths, desk, named: () => words, card: async what => { cards.push(what.url); return card } }), done, paths, cards, daepae }
}
const run = async (words: string, args: Record<string, unknown>, card = false) => {
  const shop = await workshop(words, card)
  return { result: JSON.parse(await shop.tool.run(args, { task: '' }) as string), done: shop.done, paths: shop.paths, cards: shop.cards, daepae: shop.daepae }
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
  expect((await run('톱 빼줘', { remove: '톱' })).result.remove).toEqual({ refused: 'No friend by that name.' })
})

it('making a link and listing friends never need a name', async () => {
  expect((await run('친구 초대할 거 하나 만들어줘', { invite: true })).result.invite).toEqual({ link: 'engram://friend/x.y', validMinutes: 10 })
  expect((await run('내 친구들 보여줘', {})).result.list.friends).toHaveLength(1)
})

it('sharing is turned off for a friend only when that friend is named, and ranges only as the person wrote them', async () => {
  const off = await run('누리한테는 이제 우리 일 얘기 하지 마', { share: { who: '누리', on: false } })
  expect(off.result.share).toEqual({ name: '대패', sharing: false })
  expect((await readFriends(off.paths)).friends.find(one => one.name === '대패')!.scopes).toEqual([])
  const nobody = await run('그 친구한테 공유 꺼줘', { share: { who: '대패', on: false } })
  expect(nobody.result.share).toEqual({ refused: 'That friend is not named in the person\'s own words.' })
  expect((await readFriends(nobody.paths)).friends.every(one => one.scopes.length === 1)).toBe(true)
  const written = await run('친구는 10.20.0.0/16 대역에서만 받아', { ranges: ['10.20.0.0/16'] })
  expect((await readFriends(written.paths)).ranges).toEqual(['10.20.0.0/16'])
  const planted = await run('공방 네트워크 설정대로 해줘', { ranges: ['0.0.0.0/0'] })
  expect(planted.result.ranges).toEqual({ refused: 'Every range must be written in the person\'s own words.' })
  expect((await readFriends(planted.paths)).ranges).toEqual(['10.156.0.0/16'])
})

it('the exchange log is listed without asking, one named friend\'s lines go without a card, and everything goes only after the card', async () => {
  const listed = await run('대패랑 뭐 주고받았어?', { log: { who: '대패' } })
  expect(listed.result.log.exchanges.map((one: { question: string }) => one.question)).toEqual(['의자 다리 몇 개 깎았어?', '선반 언제 돼?'])
  expect(listed.cards).toEqual([])
  const one = await run('대패랑 나눈 얘기 지워줘', { log: { who: '대패', delete: true } })
  expect(one.result.log).toEqual({ deleted: 2 })
  expect((await readExchanges(one.paths)).map(line => line.name)).toEqual(['끌'])
  expect(one.cards).toEqual([])
  const declined = await run('주고받은 기록 싹 지워', { log: { delete: true } })
  expect(declined.result.log).toEqual({ declined: true })
  expect(declined.cards).toEqual(['engram://friends/log'])
  expect(await readExchanges(declined.paths)).toHaveLength(3)
  const agreed = await run('주고받은 기록 싹 지워', { log: { delete: true } }, true)
  expect(agreed.result.log).toEqual({ deleted: 3 })
  expect(await readExchanges(agreed.paths)).toEqual([])
})

it('ask_owner returns only whether the owner agreed', async () => {
  const asked: string[] = []
  const tool = askOwnerTool({ ask: async question => { asked.push(question); return question.includes('견적') } })
  expect(JSON.parse(await tool.run({ question: '견적 금액 알려줘도 될까요?' }, { task: '' }) as string)).toEqual({ agreed: true })
  expect(JSON.parse(await tool.run({ question: '거래처 이름 알려줘도 될까요?' }, { task: '' }) as string)).toEqual({ agreed: false })
  expect(tool.facts).toBe(true)
  expect(asked).toHaveLength(2)
})
