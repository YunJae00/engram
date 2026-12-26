import { expect, it } from 'vitest'
import { appendExchange, askOwnerTool, friendPartState, mentions, peerRoster, askPeerTool, changeFriends, codeLink, createBot, friendTool, identity, initVault, keepFriend, loadBots, makeCode, newToken, readExchanges, readFriends, readInvite, type Exchange, type Friend, type FriendDesk, type FriendSecrets } from '../src/index.js'
import { tmpVaultRoot } from './helpers.js'

const keyOf = async () => {
  const kept = new Map<string, string>()
  const store: FriendSecrets = { get: async key => kept.get(key), set: async (key, value) => { kept.set(key, value) }, delete: async key => { kept.delete(key) } }
  const made = await identity(store, true)
  if (!made || made === 'no_secure_storage') throw new Error('no key')
  return made
}

async function workshop(words: string, card = false, files: Record<string, { text: string; attached: boolean }> = {}) {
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
  for (const [friend, question, extra] of [[daepae, '의자 다리 몇 개 깎았어?', {}], [kkeul, '대패질 끝났어?', {}], [daepae, '선반 언제 돼?', { used: ['납품 일정'], gated: { title: '단가표', agreed: true } }]] satisfies [Friend, string, Pick<Exchange, 'used' | 'gated'>][]) await appendExchange(paths, { at: new Date().toISOString(), friend: friend.id, name: friend.name, direction: 'answered', question, answer: '네 개요.', state: 'answered', ...extra })
  return { tool: friendTool({ paths, desk, named: () => words, card: async what => { cards.push(what.url); return card ? 'approve' : 'cancel' }, file: async name => files[name] }), done, paths, cards, daepae }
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

it('the exchange log is listed newest first without asking, with what each answer drew on and whether an ask-first item was approved, one named friend\'s lines go without a card, and everything goes only after the card', async () => {
  const listed = await run('대패랑 뭐 주고받았어?', { log: { who: '대패' } })
  expect(listed.result.log.exchanges.map((one: { question: string }) => one.question)).toEqual(['선반 언제 돼?', '의자 다리 몇 개 깎았어?'])
  expect(listed.result.log.exchanges[0]).toMatchObject({ used: ['납품 일정'], gated: { title: '단가표', agreed: true } })
  const everyone = await run('친구들이 누가 뭐 물어봤어?', { log: {} })
  expect(everyone.result.log.exchanges.map((one: { name: string }) => one.name)).toEqual(['대패', '끌', '대패'])
  expect(everyone.result.log.exchanges.every((one: object) => !('friend' in one))).toBe(true)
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
  const tool = askOwnerTool({ ask: async question => { asked.push(question); return { agreed: question.includes('견적') } } })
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
  expect(askPeerTool({} as never).argsSchema).toEqual({ type: 'object', additionalProperties: false, required: ['say', 'who', 'question'], properties: { say: { type: 'string' }, who: { type: 'string', description: expect.any(String) }, question: { type: 'string', description: expect.any(String) } } })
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

it('shared notes and files are kept by chat for the friends the person named, a file only when it was given this turn, and listed and narrowed by title', async () => {
  const shop = await workshop('작업대 치수 파일은 누리한테만 알려줘도 돼, 휴무일은 다들 알아도 되고', true, { '작업대.md': { text: '가로 180 세로 75', attached: true } })
  const call = async (args: Record<string, unknown>) => JSON.parse(await shop.tool.run({ info: args }, { task: '' }) as string).info
  expect(await call({ title: '작업대 치수', file: '작업대.md', to: ['누리'] })).toEqual({ shared: '작업대 치수', with: ['대패'], askFirst: false })
  expect(await call({ title: '휴무일', text: '매주 월요일' })).toEqual({ shared: '휴무일', with: 'all', askFirst: false })
  expect(await call({ title: '선반 도면', file: '선반.pdf' })).toEqual({ refused: 'That file was not attached or named this turn, or it has no text.' })
  expect(await call({ title: '작업대 치수', text: '다른 값', file: '작업대.md' })).toEqual({ refused: 'Give either text or file.' })
  expect(await call({})).toEqual({ items: [
    { title: '작업대 치수', firstLine: '가로 180 세로 75', with: ['대패'], askFirst: false, file: '작업대.md', sharedOn: expect.any(String) },
    { title: '휴무일', firstLine: '매주 월요일', with: 'all', askFirst: false, sharedOn: expect.any(String) },
  ] })
  expect(await call({ title: '휴무일', stop: true, to: ['누리'] })).toEqual({ shared: '휴무일', with: ['끌'] })
  expect(await call({ title: '작업대 치수', stop: true })).toEqual({ removed: '작업대 치수' })
  expect(await call({ title: '없는 것', stop: true })).toEqual({ refused: 'Nothing is shared by that title.', titles: ['휴무일'] })
})

it('a nested object the tool does not know is refused with the fields it takes, never read as a list or a change', async () => {
  const shop = await workshop('공방 여는 시간 다들 알아도 돼', true)
  const run = async (args: Record<string, unknown>) => JSON.parse(await shop.tool.run(args, { task: '' }) as string)
  expect((await run({ info: { add: { title: '여는 시간', text: '열 시부터' } } })).info).toEqual({ refused: 'Unknown fields: add. Use: title, text, file, to, ask, stop.' })
  expect((await run({ info: { title: '여는 시간', text: '열 시부터', audience: 'all' } })).info).toEqual({ refused: 'Unknown fields: audience. Use: title, text, file, to, ask, stop.' })
  expect((await run({ share: { who: '누리', visible: false } })).share).toEqual({ refused: 'Unknown fields: visible. Use: who, on, hide, show.' })
  expect((await run({ log: { erase: true } })).log).toEqual({ refused: 'Unknown fields: erase. Use: who, delete.' })
  expect((await run({ info: {} })).info).toEqual({ items: [] })
})

it('a shared item goes only to friends named in the person\'s own words, and an ask-first item is kept as such', async () => {
  const shop = await workshop('목재 단가는 물어보면 나한테 먼저 확인해', true)
  const call = async (args: Record<string, unknown>) => JSON.parse(await shop.tool.run({ info: args }, { task: '' }) as string).info
  expect(await call({ title: '목재 단가', text: '참나무 한 장 4만 원', to: ['누리'] })).toEqual({ refused: 'That friend is not named in the person\'s own words.', name: '누리' })
  expect(await call({ title: '목재 단가', text: '참나무 한 장 4만 원', ask: true })).toEqual({ shared: '목재 단가', with: 'all', askFirst: true })
})

it('updating a narrow ask-first item by title with only new text does not widen it or drop its gate', async () => {
  const shop = await workshop('누리한테만 납품처 연락처 알려주되 물어보면 먼저 나한테 확인하고, 내용은 새 번호로 고쳐줘', true)
  const call = async (args: Record<string, unknown>) => JSON.parse(await shop.tool.run({ info: args }, { task: '' }) as string).info
  expect(await call({ title: '납품처 연락처', text: '옛 번호', to: ['누리'], ask: true })).toEqual({ shared: '납품처 연락처', with: ['대패'], askFirst: true })
  expect(await call({ title: '납품처 연락처', text: '새 번호' })).toEqual({ shared: '납품처 연락처', with: ['대패'], askFirst: true })
})

it('an ask-first item can be opened up again by chat, and an open one gated, without sharing it anew', async () => {
  const shop = await workshop('화분 물 주는 날은 이제 그냥 알려줘도 돼, 대신 열쇠 위치는 먼저 물어보고', true)
  const call = async (args: Record<string, unknown>) => JSON.parse(await shop.tool.run({ info: args }, { task: '' }) as string).info
  expect(await call({ title: '화분 물 주는 날', text: '수요일', ask: true })).toMatchObject({ askFirst: true })
  expect(await call({ title: '화분 물 주는 날', text: '수요일', ask: false })).toEqual({ shared: '화분 물 주는 날', with: 'all', askFirst: false })
  expect(await call({ title: '열쇠 위치', text: '현관 화분 아래' })).toMatchObject({ askFirst: false })
  expect(await call({ title: '열쇠 위치', text: '현관 화분 아래', ask: true })).toMatchObject({ askFirst: true })
})

it('a note friends may read is kept without a card only when its title and text are the person\'s own words; anything the bot wrote itself shows the card first, and cancel keeps nothing', async () => {
  const words = '친구들한테 "택배 맡기는 곳" 이라고 해서 "경비실 옆 무인함" 알려줘'
  const own = await workshop(words)
  const call = async (args: Record<string, unknown>) => JSON.parse(await own.tool.run({ info: args }, { task: '' }) as string).info
  expect(await call({ title: '택배 맡기는 곳', text: '경비실 옆 무인함' })).toEqual({ shared: '택배 맡기는 곳', with: 'all', askFirst: false })
  expect(own.cards).toEqual([])
  expect(await call({ title: '택배 맡기는 곳', text: '경비실 옆 무인함, 비밀번호 4812' })).toEqual({ declined: true })
  expect(await call({ title: '집 비는 날', text: '경비실 옆 무인함' })).toEqual({ declined: true })
  expect(own.cards).toEqual(['engram://friends/share', 'engram://friends/share'])
  expect((await call({})).items.map((one: { firstLine: string }) => one.firstLine)).toEqual(['경비실 옆 무인함'])
  const agreed = await workshop(words, true)
  expect(JSON.parse(await agreed.tool.run({ info: { title: '집 비는 날', text: '금요일 저녁' } }, { task: '' }) as string).info).toEqual({ shared: '집 비는 날', with: 'all', askFirst: false })
})

it('a title narrowed to one friend can be shared with everyone again by an empty list, while leaving the list out keeps the narrow audience', async () => {
  const shop = await workshop('주차 자리 안내는 누리한테만 보여주다가 이제 다 같이 봐도 돼', true)
  const call = async (args: Record<string, unknown>) => JSON.parse(await shop.tool.run({ info: args }, { task: '' }) as string).info
  expect(await call({ title: '주차 자리', text: 'B2 14번', to: ['누리'] })).toMatchObject({ with: ['대패'] })
  expect(await call({ title: '주차 자리', text: 'B2 15번' })).toMatchObject({ with: ['대패'] })
  expect(await call({ title: '주차 자리', text: 'B2 15번', to: [] })).toMatchObject({ with: 'all' })
})

it('a file is shared without a card only when the person attached it this turn or named it in their own words; an earlier output picked by the bot shows the card first', async () => {
  const words = '"봄 시장 메뉴"는 친구들이 봐도 돼'
  const files = { '봄 메뉴 초안.docx': { text: '쑥떡 3천 원', attached: false }, '봄 시장 메뉴.pdf': { text: '쑥떡 3천 원', attached: false }, '사진설명.txt': { text: '좌판 배치', attached: true } }
  const own = await workshop(words, false, files)
  const call = async (args: Record<string, unknown>) => JSON.parse(await own.tool.run({ info: args }, { task: '' }) as string).info
  expect(await call({ title: '봄 시장 메뉴', file: '봄 메뉴 초안.docx' })).toEqual({ declined: true })
  expect(own.cards).toEqual(['engram://friends/share'])
  expect(await call({ title: '봄 시장 메뉴', file: '사진설명.txt' })).toEqual({ shared: '봄 시장 메뉴', with: 'all', askFirst: false })
  expect(own.cards).toHaveLength(1)
  const named = await workshop('"봄 시장 메뉴" 제목으로 봄 시장 메뉴.pdf 친구들한테 공유해', false, files)
  expect(JSON.parse(await named.tool.run({ info: { title: '봄 시장 메뉴', file: '봄 시장 메뉴.pdf' } }, { task: '' }) as string).info).toMatchObject({ shared: '봄 시장 메뉴' })
  expect(named.cards).toEqual([])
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

it('a friend\'s bot named with @ is read by code: two friends with a bot of the same name are told apart only by owner, a unique name is enough, and a name one of my bots also has needs the owner', () => {
  const friend = (name: string, bot: string, status: Friend['status'] = 'active') => ({ id: name, key: name, name, bot, owner: name, status, scopes: ['work'], addedAt: '2026-12-01T00:00:00.000Z' }) as Friend
  const roster = peerRoster([friend('하윤', '별이'), friend('도담', '별이'), friend('시우', '구름'), friend('나래', '바람'), friend('은호', '노을', 'pending')], [{ name: '바람' }])
  expect(mentions('@별이 내일 몇 시야?', roster)).toEqual([])
  expect(mentions('@별이 (도담) 내일 몇 시야?', roster)).toEqual(['별이 (도담)'])
  expect(mentions('@구름 주말에 시간 돼?', roster)).toEqual(['구름 (시우)'])
  expect(mentions('@바람 주말에 시간 돼?', roster)).toEqual([])
  expect(mentions('@바람 (나래) 주말에 시간 돼?', roster)).toEqual(['바람 (나래)'])
  expect(mentions('@노을 안녕', roster)).toEqual([])
})

it('the state of a question my bot asked a friend\'s bot comes from its outbox entry alone: a delivery that found them away, and their owner being asked, are stored on it', () => {
  const states = (['queued', 'sent', 'answered', 'refused', 'undelivered'] as const).flatMap(state => [false, true].flatMap(owner => [false, true].map(away => `${state}${owner ? '+owner' : ''}${away ? '+away' : ''} → ${friendPartState({ state, away, ...owner ? { owner: true as const } : {} })}`)))
  expect(states).toEqual([
    'queued → sending', 'queued+away → away', 'queued+owner → sending', 'queued+owner+away → away',
    'sent → answering', 'sent+away → answering', 'sent+owner → owner', 'sent+owner+away → owner',
    'answered → answered', 'answered+away → answered', 'answered+owner → answered', 'answered+owner+away → answered',
    'refused → refused', 'refused+away → refused', 'refused+owner → refused', 'refused+owner+away → refused',
    'undelivered → undelivered', 'undelivered+away → undelivered', 'undelivered+owner → undelivered', 'undelivered+owner+away → undelivered',
  ])
})
