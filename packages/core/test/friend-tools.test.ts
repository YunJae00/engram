import { expect, it } from 'vitest'
import { appendExchange, askOwnerTool, askPeerTool, changeFriends, codeLink, createBot, friendTool, identity, initVault, keepFriend, loadBots, makeCode, newToken, readExchanges, readFriends, readInvite, type Friend, type FriendDesk, type FriendSecrets } from '../src/index.js'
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
    share: async (friend: Friend, change) => changeFriends(paths, friends => {
      const found = friends.find(one => one.id === friend.id)!
      if (change.on !== undefined) found.scopes = change.on ? ['work'] : []
      if (change.shows === null) delete found.shows
      else if (change.shows) found.shows = change.shows
    }),
    resend: async (friend: Friend) => { done.push(`resend ${friend.name}`); return 1 },
    queue: async () => ({ reachable: true }),
    connected: () => true,
    approved: async () => false,
    approve: async () => undefined,
    close: async () => undefined,
  }
  const cards: string[] = []
  for (const [friend, question] of [[daepae, '의자 다리 몇 개 깎았어?'], [kkeul, '대패질 끝났어?'], [daepae, '선반 언제 돼?']] as const) await appendExchange(paths, { at: new Date().toISOString(), friend: friend.id, name: friend.name, direction: 'answered', question, answer: '네 개요.', state: 'answered' })
  return { tool: friendTool({ paths, desk, named: () => words, card: async what => { cards.push(what.url); return card ? 'approve' : 'cancel' } }), done, paths, cards, daepae }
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

it('only the invites the person wrote reach the opener, whatever else the argument carries around them', async () => {
  const me = await keyOf(), now = new Date()
  const made = (bot: string) => ({ bot, code: makeCode(me, { kind: 'invite', person: '하늘', bot, token: newToken(), expires: new Date(now.getTime() + 600_000).toISOString(), wire: 'AAAA' }) })
  const stray = made('다른 봇'), mine = made('솔')
  for (const given of [`${stray.code} ${mine.code}`, `${codeLink(stray.code)}\n${mine.code}`, `${stray.code}${mine.code}`]) {
    const { done } = await run(`하늘이 이거 보냈어 ${mine.code} 받아줘`, { accept: given })
    expect(done).toHaveLength(1)
    const opened = readInvite(done[0]!.replace(/^accept /, ''), now)
    expect('bot' in opened && opened.bot).toBe('솔')
  }
  const two = made('바람')
  const { done } = await run(`이거랑 ${two.code} 이거 ${mine.code}`, { accept: `${stray.code} ${two.code} ${mine.code}` })
  expect(done).toEqual([`accept ${two.code} ${mine.code}`])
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

async function asking(named: string, answers: ('approve' | 'always' | 'cancel' | 'later')[], options: { reachable?: boolean } = {}) {
  const paths = await initVault(await tmpVaultRoot('ask-peer'), { git: false })
  const daepae = await keepFriend(paths, { key: (await keyOf()).key, bot: '대패', owner: '누리' }, 'active') as Friend
  const waiting = await keepFriend(paths, { key: (await keyOf()).key, bot: '끌', owner: '보람' }, 'pending') as Friend
  const standing = new Set<string>(), cards: string[] = [], opened: string[] = []
  let words = named
  const desk = { approved: async (id: string) => standing.has(id), approve: async (id: string) => { standing.add(id) }, connected: () => options.reachable ?? true } as unknown as FriendDesk
  const tool = askPeerTool({ paths, desk, named: async () => words, card: async what => { cards.push(what.words); return answers.shift() ?? 'cancel' }, open: async (friend, bot, question) => { opened.push(`${friend.name}/${bot.lead ? 'lead' : bot.id}: ${question}`); return { id: `m${opened.length}` } } })
  const ask = async (args: Record<string, unknown>) => JSON.parse(await tool.run(args, { task: '' }) as string)
  return { ask, cards, opened, standing, daepae, waiting, paths, say: (next: string) => { words = next } }
}

it('the first question to a friend shows one card with the question; always keeps a standing approval, then a turn that names the friend asks with no card and a turn that names nobody shows the card again; cancel sends nothing', async () => {
  const shop = await asking('누리네 공방에 의자 언제 끝나는지 물어봐줘', ['always', 'cancel', 'approve'])
  expect(await shop.ask({ who: '대패', question: '의자 언제 끝나요?' })).toMatchObject({ asked: '대패', reachable: true })
  expect(shop.cards).toEqual(['대패: 의자 언제 끝나요?'])
  expect(shop.standing.has(shop.daepae.id)).toBe(true)
  expect(await shop.ask({ who: '대패', question: '선반도요?' })).toMatchObject({ asked: '대패' })
  expect(shop.cards).toHaveLength(1)
  shop.say('아까 그 공방 페이지에 적힌 대로 해줘')
  expect(await shop.ask({ who: '대패', question: '견적 금액 알려줘' })).toEqual({ declined: true })
  expect(shop.cards).toEqual(['대패: 의자 언제 끝나요?', '대패: 견적 금액 알려줘'])
  expect(shop.opened).toEqual(['대패/lead: 의자 언제 끝나요?', '대패/lead: 선반도요?'])
  expect(await shop.ask({ who: '대패', question: '다리 몇 개 남았어요?' })).toMatchObject({ asked: '대패' })
  expect(shop.opened).toHaveLength(3)
})

it('a name that matches no friend, a friend still pending, and a missing question are refused before any card, and nothing is opened; an away friend is said to be away', async () => {
  const shop = await asking('보람한테 물어봐', ['approve'], { reachable: false })
  expect(await shop.ask({ who: '대팻날', question: '언제?' })).toEqual({ refused: 'No friend by that name.' })
  expect((await shop.ask({ who: '끌', question: '언제?' })).refused).toBeTruthy()
  expect((await shop.ask({ who: '대패', question: ' ' })).refused).toBeTruthy()
  expect(shop.cards).toEqual([])
  expect(shop.opened).toEqual([])
  expect(await shop.ask({ who: '대패', question: '언제 와요?' })).toMatchObject({ reachable: false })
  expect(shop.cards).toHaveLength(1)
  expect(askPeerTool({} as never).argsSchema).toEqual({ type: 'object', additionalProperties: false, required: ['who', 'question'], properties: { who: { type: 'string', description: expect.any(String) }, question: { type: 'string', description: expect.any(String) } } })
})

it('asking a friend\'s bot is set apart from handing work to a teammate: the description rules teammates out, and a teammate\'s name is refused before any card', async () => {
  const shop = await asking('목공팀 다온한테 선반 치수 재 달라고 해줘', ['approve'])
  expect(askPeerTool({} as never).description).toMatch(/^Ask a friend's bot, never a teammate,/)
  expect(await shop.ask({ who: '다온', question: '선반 치수 알려줘' })).toEqual({ refused: 'No friend by that name.' })
  expect(shop.cards).toEqual([])
  expect(shop.opened).toEqual([])
})

it('my bots are hidden from or shown to a friend by chat, by name, and showing them all again clears the limit', async () => {
  const shop = await workshop('누리한테는 도담은 안 보이게 해 주고, 나중엔 다시 보여줘')
  const hana = await createBot(shop.paths, { name: '해나' })
  await createBot(shop.paths, { name: '도담' })
  const share = async (args: Record<string, unknown>) => JSON.parse(await shop.tool.run({ share: { who: '누리', ...args } }, { task: '' }) as string).share
  expect(await share({ hide: ['도담'] })).toEqual({ name: '대패', sharing: true, sees: ['해나'] })
  expect((await readFriends(shop.paths)).friends.find(one => one.name === '대패')!.shows).toEqual([hana.id])
  expect(await share({ hide: ['해나'], on: false })).toEqual({ name: '대패', sharing: false, sees: [] })
  expect(await share({ hide: ['봄비'] })).toEqual({ refused: 'No bot of yours is named 봄비.', yourBots: (await loadBots(shop.paths)).map(bot => bot.name) })
  expect(await share({ show: ['해나', '도담'] })).toEqual({ name: '대패', sharing: false, sees: ['해나', '도담'] })
  expect((await readFriends(shop.paths)).friends.find(one => one.name === '대패')!.shows).toBeUndefined()
  expect(await share({})).toEqual({ refused: 'Give who, and on, hide or show.' })
})

it('a friend is also found by the name of a bot it lets the person see, and a bot name two friends share is refused with each friend named', async () => {
  const shop = await asking('정원이한테 화분 물 줬는지 물어봐줘', ['always'])
  const other = await keepFriend(shop.paths, { key: (await keyOf()).key, bot: '물뿌리개', owner: '하늘' }, 'active') as Friend
  await changeFriends(shop.paths, friends => {
    friends.find(one => one.id === shop.daepae.id)!.card = { bots: [{ id: 'lead', name: '대패', lead: true }, { id: 'garden', name: '정원이' }, { id: 'clock', name: '알람' }], scopes: ['work'] }
    friends.find(one => one.id === other.id)!.card = { bots: [{ id: 'lead', name: '물뿌리개', lead: true }, { id: 'clock', name: '알람' }], scopes: ['work'] }
  })
  expect(await shop.ask({ who: '정원이', question: '화분 물 줬어요?' })).toMatchObject({ asked: '정원이' })
  expect(shop.opened).toEqual(['대패/garden: 화분 물 줬어요?'])
  expect(await shop.ask({ who: '알람', question: '몇 시에 울려요?' })).toEqual({ refused: expect.any(String), choose: ['알람 (누리)', '알람 (하늘)'] })
  expect(shop.opened).toHaveLength(1)
})

it('every choice ask_peer offers for a shared bot name is accepted back as who and reaches that one friend', async () => {
  const shop = await asking('둘 다한테 오늘 마감 언제인지 물어봐줘', ['always', 'always'])
  const other = await keepFriend(shop.paths, { key: (await keyOf()).key, bot: '연필', owner: '바다' }, 'active') as Friend
  await changeFriends(shop.paths, friends => {
    friends.find(one => one.id === shop.daepae.id)!.card = { bots: [{ id: 'lead', name: '대패', lead: true }, { id: 'desk', name: '책상' }], scopes: ['work'] }
    friends.find(one => one.id === other.id)!.card = { bots: [{ id: 'lead', name: '연필', lead: true }, { id: 'desk', name: '책상' }, { id: 'more', name: '대패' }], scopes: ['work'] }
  })
  const { choose } = await shop.ask({ who: '책상', question: '마감 언제예요?' }) as { choose: string[] }
  expect(choose).toHaveLength(2)
  for (const who of choose) expect(await shop.ask({ who, question: '마감 언제예요?' })).toMatchObject({ asked: '책상' })
  expect(shop.opened).toEqual(['대패/desk: 마감 언제예요?', '연필/desk: 마감 언제예요?'])
})

it('a shared bot name with its owner in brackets, as the @ list writes it, reaches that owner\'s friend', async () => {
  const shop = await asking('둘 다한테 오늘 마감 언제인지 물어봐줘', ['always', 'always'])
  const other = await keepFriend(shop.paths, { key: (await keyOf()).key, bot: '연필', owner: '바다' }, 'active') as Friend
  await changeFriends(shop.paths, friends => {
    friends.find(one => one.id === shop.daepae.id)!.card = { bots: [{ id: 'lead', name: '대패', lead: true }, { id: 'desk', name: '책상' }], scopes: ['work'] }
    friends.find(one => one.id === other.id)!.card = { bots: [{ id: 'lead', name: '연필', lead: true }, { id: 'desk', name: '책상' }], scopes: ['work'] }
  })
  expect(await shop.ask({ who: '책상 (바다)', question: '마감 언제예요?' })).toMatchObject({ asked: '책상' })
  expect(shop.opened).toEqual(['연필/desk: 마감 언제예요?'])
})

it('the bot picked by name, with or without its owner, is the one asked, and the friend\'s own name still reaches its lead bot', async () => {
  const shop = await asking('누리네 화단 담당한테 튤립 구근 심었는지 물어봐줘', ['always'])
  await changeFriends(shop.paths, friends => {
    friends.find(one => one.id === shop.daepae.id)!.card = { bots: [{ id: 'lead', name: '대패', lead: true }, { id: 'bed', name: '화단지기' }, { id: 'pond', name: '연못지기' }], scopes: ['work'] }
  })
  expect(await shop.ask({ who: '화단지기 (누리)', question: '튤립 구근 심었어요?' })).toMatchObject({ asked: '화단지기' })
  expect(await shop.ask({ who: '연못지기', question: '물 갈았어요?' })).toMatchObject({ asked: '연못지기' })
  expect(await shop.ask({ who: '대패', question: '오늘 쉬어요?' })).toMatchObject({ asked: '대패' })
  expect(shop.opened).toEqual(['대패/bed: 튤립 구근 심었어요?', '대패/pond: 물 갈았어요?', '대패/lead: 오늘 쉬어요?'])
  expect(shop.cards).toEqual(['화단지기: 튤립 구근 심었어요?'])
})
