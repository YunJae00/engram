import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { changeLinks, inboxFile, invitesIn, listTasks, openItems, readBotTranscript, readFriends, readLinks, readRooms, type Bot, type VaultPaths } from 'core'
import { readdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ask, assign, handBack, jobs, NO_ERROR, peerWorld, room, say, visibleRows, type Turns } from './peer-world.js'
import { dueNow } from './inbox-world.js'
import { killAppTree, windowPng } from './navigation.js'
import { listWindow, roomWindow, shownRoom } from './room-window.mjs'

const SHOTS = fileURLToPath(new URL('../../../tmp/factory/sessions/parity/shots/impl/', import.meta.url))
const apps: ElectronApplication[] = []
test.afterEach(async () => { for (const one of apps.splice(0)) await one.close().catch(() => undefined) })

async function world(prefix: string, names: readonly string[], turns: Turns) {
  const made = await peerWorld(prefix, names, turns)
  return { ...made, start: async (next?: Turns, env?: Record<string, string>) => { const app = await made.launch(next, env); apps.push(app); return app } }
}
const stopApp = async (app: ElectronApplication): Promise<void> => { apps.splice(apps.indexOf(app), 1); await app.close() }
const kinds = async (paths: VaultPaths, bot: Bot): Promise<string[]> => (await openItems(paths, bot.id)).map(item => `${item.kind}:${item.state}`)
const at = (lines: readonly string[], ...marks: string[]): number[] => marks.map(mark => lines.findIndex(line => line.includes(mark)))
const handedAt = async (paths: VaultPaths, sender: Bot): Promise<number> => Date.parse((await jobs(paths, sender))[0]?.team?.members[0]?.finishedAt ?? '')
const saidAt = async (paths: VaultPaths, bot: Bot, text: string): Promise<number> => Date.parse((await readBotTranscript(paths, bot.id)).find(turn => turn.text === text)?.at ?? '')
const inOrder = (places: number[]): boolean => places.every((place, index) => place >= 0 && (index === 0 || place > places[index - 1]!))
async function send(page: Page | Locator, text: string): Promise<void> {
  const input = page.getByTestId('bots-input')
  await input.fill(text)
  await input.press('Enter')
}
const groupLines = async (paths: VaultPaths, id: string): Promise<string[]> => (await readBotTranscript(paths, id)).filter(turn => !turn.progress).map(turn => turn.sent ? `→${turn.sent.to?.name ?? ''}` : turn.event ? `·${turn.event.kind}` : `${turn.role === 'user' ? '나' : turn.by?.name ?? ''}>${turn.text}`)

test('1. work handed from one bot to another is followed in the sender\'s room on the status line and in one merged answer, the receiver\'s room keeps one log line with what it handed back under it, and no throwaway session is made', async () => {
  const w = await world('e2e-reg-handoff', ['하람', '도경'], {
    하람: [[{ say: '도경한테 맡길게요.' }, assign({ who: '도경', brief: '망원시장 칼국숫집 문 여는 시간 찾기' })], [{ say: '도경이 찾아왔어요. 칼국숫집은 아홉 시에 열어요.' }]],
    도경: [[{ say: '칼국숫집 찾아볼게요.' }, { wait: 3000 }, handBack('망원시장 칼국숫집은 아침 아홉 시에 열어요.', 'https://market.example/hours')]],
  })
  const app = await w.start()
  const { 하람: sender, 도경: receiver } = w.bots
  const theirs = await roomWindow(app, receiver!.id)
  const mine = await say(app, sender!, '망원시장 칼국숫집 몇 시에 여는지 도경한테 알아봐 줘')
  await expect(mine.getByTestId('activity-names')).toContainText('도경', { timeout: 20_000 })
  await expect(mine.getByTestId('bots-thread').getByTestId('bots-typing')).toHaveCount(0)
  await expect.poll(() => visibleRows(theirs), { timeout: 20_000 }).toEqual(['기록:하람이 맡긴 일'])
  await expect.poll(() => visibleRows(mine), { timeout: 30_000 }).toEqual(['나:망원시장 칼국숫집 몇 시에 여는지 도경한테 알아봐 줘', '봇:도경한테 맡길게요.', '봇:도경이 찾아왔어요. 칼국숫집은 아홉 시에 열어요.'])
  await expect(mine.getByTestId('job-card')).toHaveCount(0)
  await expect(mine.getByTestId('bots-typing')).toHaveCount(0)
  await expect.poll(() => room(w.paths, sender!), { timeout: 30_000 }).toEqual(['나>망원시장 칼국숫집 몇 시에 여는지 도경한테 알아봐 줘', '도경한테 맡길게요.', '→도경', '도경이 찾아왔어요. 칼국숫집은 아홉 시에 열어요.'])
  await expect.poll(() => room(w.paths, receiver!)).toEqual(['하람>망원시장 칼국숫집 문 여는 시간 찾기'])
  await expect(theirs.getByTestId('request-answer')).toHaveText('망원시장 칼국숫집은 아침 아홉 시에 열어요.')
  expect(await visibleRows(theirs)).toEqual(['기록:하람이 맡긴 일', '봇:망원시장 칼국숫집은 아침 아홉 시에 열어요.'])
  await expect(theirs.getByText('칼국숫집 찾아볼게요.')).toHaveCount(0)
  const job = (await jobs(w.paths, sender!))[0]!
  expect(job.team!.members.map(m => m.sessionKey)).toEqual([''])
  await expect(mine.locator(NO_ERROR)).toHaveCount(0)
  await expect(theirs.locator(NO_ERROR)).toHaveCount(0)
})

test('2. after the handoff the person still talks with the receiver in its own room, below the one log line, and the result stays in the sender\'s room', async () => {
  const w = await world('e2e-reg-continue', ['하람', '도경'], {
    하람: [[{ say: '도경한테 맡길게요.' }, assign({ who: '도경', brief: '익선동 찻집 쉬는 날 찾기' })], [{ say: '도경이 찾아왔어요.' }]],
    도경: [[{ say: '찻집 볼게요.' }, handBack('익선동 찻집은 월요일에 쉬어요.')], [{ say: '월요일 말고는 매일 열어요.' }]],
  })
  const app = await w.start()
  const { 하람: sender, 도경: receiver } = w.bots
  const mine = await say(app, sender!, '익선동 찻집 언제 쉬는지 도경한테 물어봐')
  await expect(mine.getByText('도경이 찾아왔어요.')).toBeVisible({ timeout: 45_000 })
  const theirs = await say(app, receiver!, '그럼 나머지 날은?')
  await expect(theirs.getByText('월요일 말고는 매일 열어요.')).toBeVisible({ timeout: 30_000 })
  await expect.poll(() => room(w.paths, receiver!), { timeout: 20_000 }).toEqual(['하람>익선동 찻집 쉬는 날 찾기', '나>그럼 나머지 날은?', '월요일 말고는 매일 열어요.'])
  await expect.poll(() => visibleRows(theirs)).toEqual(['기록:하람이 맡긴 일', '봇:익선동 찻집은 월요일에 쉬어요.', '나:그럼 나머지 날은?', '봇:월요일 말고는 매일 열어요.'])
  await expect.poll(() => visibleRows(mine), { timeout: 20_000 }).toEqual(['나:익선동 찻집 언제 쉬는지 도경한테 물어봐', '봇:도경한테 맡길게요.', '봇:도경이 찾아왔어요.'])
})

test('3. a bot talking with the person queues another bot\'s request and a schedule that arrive meanwhile and runs both by itself afterwards, the request first', async () => {
  const w = await world('e2e-reg-queue', ['하람', '도경'], {
    하람: [[{ say: '도경한테 맡길게요.' }, assign({ who: '도경', brief: '을지로 공구상 전화번호 찾기' })], [{ say: '도경이 번호를 찾아왔어요.' }]],
    도경: [[{ wait: 9000 }, { say: '보일러 점검은 다음 주예요.' }], [{ say: '번호 볼게요.' }, handBack('공구상 번호는 02-555-0199예요.')], [{ say: '빨래 걷을 시간이에요.' }]],
  })
  const app = await w.start()
  const { 하람: sender, 도경: receiver } = w.bots
  const theirs = await say(app, receiver!, '보일러 점검 언제지?')
  await expect(theirs.locator('.bubble-stop')).toBeVisible()
  await say(app, sender!, '을지로 공구상 번호 도경한테 찾아 달라고 해')
  await expect.poll(() => kinds(w.paths, receiver!), { timeout: 20_000 }).toContain('bot:queued')
  await dueNow(w.paths, receiver!.id, '빨래', '빨래 걷기')
  await expect.poll(async () => (await kinds(w.paths, receiver!)).sort(), { timeout: 30_000 }).toEqual(['bot:queued', 'scheduled:queued', 'user:claimed'])
  await expect.poll(async () => inOrder(at(await room(w.paths, receiver!), '보일러 점검은 다음 주예요.', '빨래 걷을 시간이에요.')), { timeout: 90_000 }).toBe(true)
  const handed = await handedAt(w.paths, sender!)
  await expect.poll(() => saidAt(w.paths, receiver!, '보일러 점검은 다음 주예요.')).toBeLessThan(handed)
  await expect.poll(() => saidAt(w.paths, receiver!, '빨래 걷을 시간이에요.')).toBeGreaterThan(handed)
  await expect.poll(async () => (await room(w.paths, receiver!)).filter(line => line.startsWith('하람>'))).toEqual(['하람>을지로 공구상 전화번호 찾기'])
  expect(await room(w.paths, receiver!)).not.toContain('공구상 번호는 02-555-0199예요.')
  await expect(theirs.locator(NO_ERROR)).toHaveCount(0)
})

test('4. the person writing in a room whose bot works another bot\'s request is taken next, before a schedule that waited', async () => {
  const w = await world('e2e-reg-steer', ['하람', '도경'], {
    하람: [[{ say: '도경한테 맡길게요.' }, assign({ who: '도경', brief: '망원 정육점 마감 시간 찾기' })], [{ say: '도경이 시간을 찾아왔어요.' }]],
    도경: [[{ say: '정육점 볼게요.' }, { wait: 8000 }, handBack('망원 정육점은 저녁 여덟 시에 닫아요.')], [{ say: '네, 토요일 것도 같이 볼게요.' }], [{ say: '분리수거 하는 날이에요.' }]],
  })
  const app = await w.start()
  const { 하람: sender, 도경: receiver } = w.bots
  const mine = await say(app, sender!, '망원 정육점 몇 시에 닫는지 도경한테 물어봐')
  await expect(mine.getByTestId('activity-names')).toContainText('도경', { timeout: 30_000 })
  await dueNow(w.paths, receiver!.id, '분리수거', '분리수거 알림')
  await expect.poll(async () => (await openItems(w.paths, receiver!.id)).filter(item => item.kind === 'scheduled').length, { timeout: 20_000 }).toBe(1)
  const theirs = await say(app, receiver!, '토요일 마감도 같이 봐 줘')
  await expect(theirs.getByTestId('inbox-note')).toHaveText('앞 일 끝나는 대로 읽을게요')
  await expect.poll(async () => inOrder(at(await room(w.paths, receiver!), '하람>망원 정육점 마감 시간 찾기', '나>토요일 마감도 같이 봐 줘', '네, 토요일 것도 같이 볼게요.', '분리수거 하는 날이에요.')), { timeout: 90_000 }).toBe(true)
  const handed = await handedAt(w.paths, sender!)
  await expect.poll(() => saidAt(w.paths, receiver!, '네, 토요일 것도 같이 볼게요.')).toBeGreaterThan(handed)
  await expect.poll(() => saidAt(w.paths, receiver!, '분리수거 하는 날이에요.')).toBeGreaterThan(await saidAt(w.paths, receiver!, '네, 토요일 것도 같이 볼게요.'))
  expect(await room(w.paths, receiver!)).not.toContain('망원 정육점은 저녁 여덟 시에 닫아요.')
  await expect(theirs.locator(NO_ERROR)).toHaveCount(0)
})

test('5a. a request that would close a loop is refused, and a note with no reply expected never starts the other bot', async () => {
  const w = await world('e2e-reg-loop', ['하람', '도경', '은솔'], {
    하람: [[{ say: '도경한테 맡기고 은솔한테 메모 남길게요.' }, assign({ who: '도경', brief: '서촌 서점 찾기' }, { who: '은솔', brief: '내일 회의는 열 시예요', reply: false })], [{ say: '도경이 한 곳 찾았어요.' }]],
    도경: [[{ say: '서점 볼게요.' }, ask('하람', '어느 동네였지?'), handBack('서촌에 작은 서점이 한 곳 있어요.')]],
    은솔: [[{ say: '이 말은 나오면 안 돼요.' }]],
  })
  const app = await w.start()
  const { 하람: sender, 은솔: noted } = w.bots
  const mine = await say(app, sender!, '서촌 서점 도경한테 찾아 달라 하고 은솔한테는 회의 시간 메모만 남겨')
  await expect(mine.getByText('도경이 한 곳 찾았어요.')).toBeVisible({ timeout: 45_000 })
  expect((await readLinks(w.paths)).log.filter(one => one.outcome === 'blocked').map(one => one.reason)).toEqual(['loop'])
  await mine.waitForTimeout(2_000)
  await expect.poll(() => room(w.paths, noted!)).toEqual(['하람>내일 회의는 열 시예요'])
  expect(await jobs(w.paths, noted!)).toEqual([])
})

test('5b. past the hourly limit between two bots the next request is refused and leaves nothing in the other room', async () => {
  const w = await world('e2e-reg-pair', ['하람', '도경', '은솔'], {
    하람: [[{ say: '도경한테 맡길게요.' }, assign({ who: '도경', brief: '선반 일곱 칸 재고를 은솔한테 물어 모으기', make: true })], [{ say: '도경이 여섯 칸을 모아 왔어요.' }]],
    도경: [[{ say: '은솔한테 차례로 물어볼게요.' }, ...Array.from({ length: 7 }, (_, n) => ask('은솔', `${n + 1}번 선반 세기`))], [{ say: '여섯 칸이 맞아요.' }]],
    은솔: Array.from({ length: 7 }, (_, n) => [handBack(`${n + 1}번 선반은 열 개예요.`)]),
  })
  const app = await w.start()
  const { 하람: sender, 도경: middle, 은솔: last } = w.bots
  await say(app, sender!, '선반 재고 도경한테 은솔이랑 같이 세 달라고 해')
  await expect.poll(async () => (await readLinks(w.paths)).log.filter(one => one.from === middle!.id).map(one => one.outcome), { timeout: 60_000 }).toEqual([...Array(6).fill('delivered'), 'blocked'])
  expect((await readLinks(w.paths)).log.at(-1)!.reason).toBe('pair-limit')
  await expect.poll(async () => (await room(w.paths, last!)).filter(line => line.startsWith('도경>')).length, { timeout: 30_000 }).toBe(6)
})

test('6. a receiver killed mid-work is recovered from its inbox after the restart, runs the request again and the sender is told exactly once', async () => {
  const w = await world('e2e-reg-kill', ['하람', '도경'], {
    하람: [[{ say: '도경한테 맡길게요.' }, assign({ who: '도경', brief: '신당동 떡볶이 집 쉬는 날 찾기' })]],
    도경: [[{ say: '쉬는 날 볼게요.' }, { wait: 120_000 }]],
  })
  let app = await w.start()
  const { 하람: sender, 도경: receiver } = w.bots
  const mine = await say(app, sender!, '신당동 떡볶이 집 쉬는 날 도경한테 알아봐 줘')
  await expect(mine.getByTestId('activity-names')).toContainText('도경', { timeout: 30_000 })
  await expect.poll(() => kinds(w.paths, receiver!), { timeout: 30_000 }).toEqual(['bot:claimed'])
  apps.splice(apps.indexOf(app), 1)
  const exited = new Promise(resolve => app.process().once('exit', resolve))
  killAppTree(app.process())
  await exited
  app = await w.start({ 하람: [[{ say: '도경이 쉬는 날을 찾아왔어요.' }], [{ say: '도경이 쉬는 날을 찾아왔어요.' }]], 도경: [[{ say: '이어서 볼게요.' }, handBack('떡볶이 집은 화요일에 쉬어요.')]] })
  await listWindow(app)
  await expect.poll(async () => (await room(w.paths, sender!)).filter(line => line === '도경이 쉬는 날을 찾아왔어요.').length, { timeout: 90_000 }).toBe(1)
  await expect.poll(async () => (await jobs(w.paths, sender!))[0]!.team!.members[0]!.result).toContain('떡볶이 집은 화요일에 쉬어요.')
  await expect.poll(async () => (await openItems(w.paths)).length, { timeout: 30_000 }).toBe(0)
  const theirs = await roomWindow(app, receiver!.id)
  await theirs.waitForTimeout(2_000)
  await expect.poll(async () => (await room(w.paths, sender!)).filter(line => line === '도경이 쉬는 날을 찾아왔어요.')).toHaveLength(1)
  await expect.poll(() => room(w.paths, receiver!)).toEqual(['하람>신당동 떡볶이 집 쉬는 날 찾기'])
  expect(await visibleRows(theirs)).toEqual(['기록:하람이 맡긴 일', '봇:떡볶이 집은 화요일에 쉬어요.'])
  const again = await roomWindow(app, sender!.id)
  await expect.poll(() => visibleRows(again), { timeout: 20_000 }).toEqual(['나:신당동 떡볶이 집 쉬는 날 도경한테 알아봐 줘', '봇:도경한테 맡길게요.', '봇:도경이 쉬는 날을 찾아왔어요.'])
  await expect(theirs.locator(NO_ERROR)).toHaveCount(0)
})

test('7. a bot called again after an hour idle answers in its own room, below the one log line of the work it did earlier', async () => {
  const w = await world('e2e-reg-idle', ['하람', '도경'], {
    하람: [[{ say: '도경한테 맡길게요.' }, assign({ who: '도경', brief: '연희동 빵집 대표 메뉴 찾기' })], [{ say: '도경이 찾아왔어요.' }]],
    도경: [[{ say: '빵집 볼게요.' }, handBack('연희동 빵집은 소금빵이 유명해요.')], [{ say: '아까 그 빵집은 소금빵이 유명해요.' }]],
  })
  const app = await w.start()
  const { 하람: sender, 도경: receiver } = w.bots
  const mine = await say(app, sender!, '연희동 빵집 뭐가 유명한지 도경한테 물어봐')
  await expect(mine.getByText('도경이 찾아왔어요.')).toBeVisible({ timeout: 45_000 })
  await app.evaluate(() => { const real = Date.now.bind(Date); Date.now = () => real() + 61 * 60_000 })
  const theirs = await say(app, receiver!, '아까 그 빵집 뭐가 유명하다고 했지?')
  await expect(theirs.getByText('아까 그 빵집은 소금빵이 유명해요.')).toBeVisible({ timeout: 30_000 })
  await expect.poll(() => room(w.paths, receiver!), { timeout: 20_000 }).toEqual(['하람>연희동 빵집 대표 메뉴 찾기', '나>아까 그 빵집 뭐가 유명하다고 했지?', '아까 그 빵집은 소금빵이 유명해요.'])
  await expect.poll(() => visibleRows(theirs)).toEqual(['기록:하람이 맡긴 일', '봇:연희동 빵집은 소금빵이 유명해요.', '나:아까 그 빵집 뭐가 유명하다고 했지?', '봇:아까 그 빵집은 소금빵이 유명해요.'])
  await expect(theirs.locator(NO_ERROR)).toHaveCount(0)
})

test('8a. asking a friend\'s bot shows the approval card once, and the answer comes back into the asking room', async () => {
  const loop = { ENGRAM_FRIEND_LOOPBACK: '1' }
  const shop = await world('e2e-reg-friend-a', ['하람'], { 하람: [[{ tool: 'friend', args: { invite: true } }, { say: '초대 링크를 만들었어요.' }], [{ say: '도담한테 물어볼게요.' }, { tool: 'ask_peer', args: { who: '도담', question: '공방 몇 시에 닫아요?' } }], [{ say: '도담네 공방은 저녁 일곱 시에 닫아요.' }]] })
  const pal = await world('e2e-reg-friend-b', ['도담'], {})
  const links = async (paths: VaultPaths, bot: Bot): Promise<string[]> => (await readBotTranscript(paths, bot.id)).flatMap(turn => turn.role === 'assistant' ? invitesIn(turn.text) : [])
  const shopApp = await shop.start(undefined, loop)
  const mine = await say(shopApp, shop.bots['하람']!, '친구 초대 링크 만들어 줘')
  await expect.poll(async () => (await links(shop.paths, shop.bots['하람']!)).length, { timeout: 30_000 }).toBeGreaterThan(0)
  const invite = (await links(shop.paths, shop.bots['하람']!))[0]!
  const palApp = await pal.start({ 도담: [[{ tool: 'friend', args: { accept: invite } }, { say: '받았어요.' }], [{ say: '공방 문은 저녁 일곱 시에 닫아요.' }]] }, loop)
  await say(palApp, pal.bots['도담']!, `이 초대 받아 줘 ${invite}`)
  await expect.poll(async () => (await links(pal.paths, pal.bots['도담']!)).length, { timeout: 30_000 }).toBeGreaterThan(0)
  const reply = (await links(pal.paths, pal.bots['도담']!)).at(-1)!
  const list = await listWindow(shopApp)
  await list.getByTestId('list-plus').click()
  await list.getByTestId('list-add-friend').click()
  const sheet = list.getByTestId('add-friend-sheet')
  await sheet.getByTestId('friend-take').click()
  await sheet.getByTestId('friend-paste').fill(reply)
  await sheet.getByTestId('friend-open').click()
  await expect.poll(async () => (await readFriends(shop.paths)).friends.map(one => one.status), { timeout: 30_000 }).toEqual(['active'])
  await send(mine, '도담네 공방 몇 시에 닫는지 물어봐')
  const card = mine.locator('.chat-approval')
  await expect(card).toBeVisible({ timeout: 30_000 })
  await card.locator('button.primary').click()
  await expect(mine.getByText('도담네 공방은 저녁 일곱 시에 닫아요.')).toBeVisible({ timeout: 60_000 })
  await expect(mine.locator('.chat-approval')).toHaveCount(0)
})

test('8a2. a friend\'s bot named with @ in my bot\'s own room is asked by that bot: one item names it with its owner while it answers, opens to the question only and leaves when the answer comes, and the answer lands once in my room and never in my room for that friend\'s bot', async () => {
  const loop = { ENGRAM_FRIEND_LOOPBACK: '1' }
  const shop = await world('e2e-reg-friend-at', ['하람'], { 하람: [[{ tool: 'friend', args: { invite: true } }, { say: '초대 링크를 만들었어요.' }], [{ say: '도담한테 물어볼게요.' }, { tool: 'ask_peer', args: { who: '도담', question: '다음 달 도자기 수업 자리 남았어요?' } }], [{ say: '도담 말로는 다음 달 수업에 두 자리 남았대요.' }], [{ say: '도담한테 물어볼게요.' }, { tool: 'ask_peer', args: { who: '도담', question: '수업 준비물 있어요?' } }]] })
  const pal = await world('e2e-reg-friend-at-b', ['도담'], {})
  const links = async (paths: VaultPaths, bot: Bot): Promise<string[]> => (await readBotTranscript(paths, bot.id)).flatMap(turn => turn.role === 'assistant' ? invitesIn(turn.text) : [])
  const shopApp = await shop.start(undefined, loop)
  const mine = await say(shopApp, shop.bots['하람']!, '친구 초대 링크 만들어 줘')
  await expect.poll(async () => (await links(shop.paths, shop.bots['하람']!)).length, { timeout: 30_000 }).toBeGreaterThan(0)
  const invite = (await links(shop.paths, shop.bots['하람']!))[0]!
  const palApp = await pal.start({ 도담: [[{ tool: 'friend', args: { accept: invite } }, { say: '받았어요.' }], [{ wait: 4000 }, { say: '다음 달 수업은 두 자리 남았어요.' }]] }, loop)
  await say(palApp, pal.bots['도담']!, `이 초대 받아 줘 ${invite}`)
  await expect.poll(async () => (await links(pal.paths, pal.bots['도담']!)).length, { timeout: 30_000 }).toBeGreaterThan(0)
  const reply = (await links(pal.paths, pal.bots['도담']!)).at(-1)!
  const list = await listWindow(shopApp)
  await list.getByTestId('list-plus').click()
  await list.getByTestId('list-add-friend').click()
  const sheet = list.getByTestId('add-friend-sheet')
  await sheet.getByTestId('friend-take').click()
  await sheet.getByTestId('friend-paste').fill(reply)
  await sheet.getByTestId('friend-open').click()
  await expect.poll(async () => (await readFriends(shop.paths)).friends.map(one => one.status), { timeout: 30_000 }).toEqual(['active'])
  const friend = (await readFriends(shop.paths)).friends[0]!, owner = friend.owner.trim() || friend.name
  const before = (await readBotTranscript(shop.paths, shop.bots['하람']!.id)).length
  await send(mine, '@도담 다음 달 도자기 수업 자리 남았는지 알아봐 줘')
  const card = mine.locator('.chat-approval')
  await expect(card).toBeVisible({ timeout: 30_000 })
  await card.locator('button.primary').click()
  const item = mine.getByTestId('job-row')
  await expect(item).toHaveAttribute('data-asked', 'answering', { timeout: 30_000 })
  await expect(item.locator('.job-name')).toHaveText(`${owner}의 도담`)
  await expect(item).not.toContainText('맡겼어요')
  await expect(item).toContainText('답하고 있어요')
  await expect(mine.getByTestId('job-step')).toHaveCount(0)
  await item.locator('.job-chip').click()
  await expect(item.getByTestId('job-brief')).toHaveText('다음 달 도자기 수업 자리 남았어요?')
  await windowPng(shopApp, mine, `${SHOTS}A2-2-item-open-question-only.png`)
  await expect(item).toHaveCount(0, { timeout: 60_000 })
  await expect(mine.getByText('도담 말로는 다음 달 수업에 두 자리 남았대요.')).toHaveCount(1, { timeout: 60_000 })
  const rows = await visibleRows(mine)
  expect(rows.filter(line => line.startsWith('항목:'))).toEqual([])
  expect(rows.slice(rows.indexOf('나:@도담 다음 달 도자기 수업 자리 남았는지 알아봐 줘'))).toEqual(expect.arrayContaining(['봇:도담한테 물어볼게요.', '봇:도담 말로는 다음 달 수업에 두 자리 남았대요.']))
  expect(rows.filter(line => line.startsWith('봇:')).slice(-2)).toEqual(['봇:도담한테 물어볼게요.', '봇:도담 말로는 다음 달 수업에 두 자리 남았대요.'])
  await windowPng(shopApp, mine, `${SHOTS}A2-1-item-answered.png`)
  const theirRoom = (await readBotTranscript(shop.paths, shop.bots['하람']!.id)).slice(before).find(turn => turn.sent)!.sent!.to!.id
  await expect.poll(async () => (await readBotTranscript(shop.paths, theirRoom)).map(turn => [turn.role, turn.text]), { timeout: 20_000 }).toEqual([['user', '다음 달 도자기 수업 자리 남았어요?']])
  await stopApp(palApp)
  await send(mine, '@도담 수업 준비물 있는지도 물어봐 줘')
  await expect(mine.locator('.chat-approval button.primary')).toBeVisible({ timeout: 30_000 })
  await mine.locator('.chat-approval button.primary').click()
  await expect(item).toHaveAttribute('data-asked', 'away', { timeout: 30_000 })
  await expect(item).toContainText('자리에 없어요')
  await expect(item.locator('.job-name')).toHaveText(`${owner}의 도담`)
  await windowPng(shopApp, mine, `${SHOTS}A2-4-away.png`)
})

test('8a3. a friend\'s bot named with @ in a group room, with no member named, is asked by the member who spoke last: its card waits in that member\'s own room, and the item sits in the group while it is asked, with no bubble about what that member is going to do', async () => {
  const loop = { ENGRAM_FRIEND_LOOPBACK: '1' }
  const shop = await world('e2e-reg-friend-group', ['소라', '하람'], {
    하람: [[{ tool: 'friend', args: { invite: true } }, { say: '초대 링크를 만들었어요.' }], [{ say: '하람이에요, 장은 제가 볼게요.' }], [{ say: '도담한테 물어볼게요.' }, { tool: 'ask_peer', args: { who: '도담', question: '이번 주 토요일 공방 열어요?' } }], [{ say: '도담 말로는 토요일에도 공방을 연대요.' }]],
    소라: [[{ say: '소라는 나오면 안 돼요.' }]],
  })
  const pal = await world('e2e-reg-friend-group-b', ['도담'], {})
  const links = async (paths: VaultPaths, bot: Bot): Promise<string[]> => (await readBotTranscript(paths, bot.id)).flatMap(turn => turn.role === 'assistant' ? invitesIn(turn.text) : [])
  const shopApp = await shop.start(undefined, loop)
  const mine = await say(shopApp, shop.bots['하람']!, '친구 초대 링크 만들어 줘')
  await expect.poll(async () => (await links(shop.paths, shop.bots['하람']!)).length, { timeout: 30_000 }).toBeGreaterThan(0)
  const invite = (await links(shop.paths, shop.bots['하람']!))[0]!
  const palApp = await pal.start({ 도담: [[{ tool: 'friend', args: { accept: invite } }, { say: '받았어요.' }], [{ wait: 3000 }, { say: '토요일에도 공방 열어요.' }]] }, loop)
  await say(palApp, pal.bots['도담']!, `이 초대 받아 줘 ${invite}`)
  await expect.poll(async () => (await links(pal.paths, pal.bots['도담']!)).length, { timeout: 30_000 }).toBeGreaterThan(0)
  const reply = (await links(pal.paths, pal.bots['도담']!)).at(-1)!
  const list = await listWindow(shopApp)
  await list.getByTestId('list-plus').click()
  await list.getByTestId('list-add-friend').click()
  const sheet = list.getByTestId('add-friend-sheet')
  await sheet.getByTestId('friend-take').click()
  await sheet.getByTestId('friend-paste').fill(reply)
  await sheet.getByTestId('friend-open').click()
  await expect.poll(async () => (await readFriends(shop.paths)).friends.map(one => one.status), { timeout: 30_000 }).toEqual(['active'])
  const friend = (await readFriends(shop.paths)).friends[0]!, owner = friend.owner.trim() || friend.name
  await list.getByTestId('list-plus').click()
  await list.getByTestId('list-new-group').click()
  for (const name of ['소라', '하람']) await list.getByTestId('group-sheet').getByTestId(`group-pick-${shop.bots[name]!.id}`).click()
  await list.getByTestId('group-create').click()
  await expect.poll(async () => (await readRooms(shop.paths)).length, { timeout: 10_000 }).toBe(1)
  const id = (await readRooms(shop.paths))[0]!.id
  const group = await roomWindow(shopApp, id)
  await send(group, '@하람 이번 주 장보기 누가 해?')
  await expect(group.getByText('하람이에요, 장은 제가 볼게요.')).toBeVisible({ timeout: 30_000 })
  await send(group, '@도담 이번 주 토요일에 공방 여는지 알아봐 줘')
  await expect(mine.locator('.chat-approval')).toBeVisible({ timeout: 30_000 })
  await expect(group.locator('.chat-approval')).toHaveCount(0)
  await mine.locator('.chat-approval button.primary').click()
  const item = group.getByTestId('job-row')
  await expect(item.locator('.job-name')).toHaveText(`${owner}의 도담`, { timeout: 30_000 })
  await expect(item).not.toContainText('맡겼어요')
  await expect(item).toHaveCount(0, { timeout: 60_000 })
  await expect(group.getByText('도담 말로는 토요일에도 공방을 연대요.')).toHaveCount(1, { timeout: 60_000 })
  const asked = '나:@도담 이번 주 토요일에 공방 여는지 알아봐 줘'
  await expect.poll(async () => { const rows = await visibleRows(group); return rows.slice(rows.indexOf(asked)) }, { timeout: 20_000 }).toEqual([asked, '봇:도담 말로는 토요일에도 공방을 연대요.'])
  await expect.poll(async () => (await groupLines(shop.paths, id)).filter(line => line.startsWith('하람>도담') || line.startsWith('소라>')), { timeout: 20_000 }).toEqual(['하람>도담 말로는 토요일에도 공방을 연대요.'])
  await expect(group.getByText('소라는 나오면 안 돼요.')).toHaveCount(0)
  expect((await readRooms(shop.paths))[0]!.members).toEqual([shop.bots['소라']!.id, shop.bots['하람']!.id])
  await windowPng(shopApp, group, `${SHOTS}A2-3-group-asker.png`)
  await expect(group.locator(NO_ERROR)).toHaveCount(0)
})

test('8a4. another person\'s ask to my bot is one log line in that bot\'s own room: its owner card waits there with the bot\'s face waiting, approving turns the line to answered, it opens to the question and the answer sent, and my room for that person\'s bot stays empty', async () => {
  const loop = { ENGRAM_FRIEND_LOOPBACK: '1' }
  const shop = await world('e2e-reg-heard-a', ['하람'], { 하람: [[{ tool: 'friend', args: { invite: true } }, { say: '초대 링크를 만들었어요.' }], [{ say: '도담한테 물어볼게요.' }, { tool: 'ask_peer', args: { who: '도담', question: '이번 주 금요일 저녁에 가마 비어 있어요?' } }], [{ say: '도담 말로는 금요일 저녁 가마는 비어 있대요.' }]] })
  const pal = await world('e2e-reg-heard-b', ['도담'], {})
  const links = async (paths: VaultPaths, bot: Bot): Promise<string[]> => (await readBotTranscript(paths, bot.id)).flatMap(turn => turn.role === 'assistant' ? invitesIn(turn.text) : [])
  const shopApp = await shop.start(undefined, loop)
  const mine = await say(shopApp, shop.bots['하람']!, '친구 초대 링크 만들어 줘')
  await expect.poll(async () => (await links(shop.paths, shop.bots['하람']!)).length, { timeout: 30_000 }).toBeGreaterThan(0)
  const invite = (await links(shop.paths, shop.bots['하람']!))[0]!
  const asked = '이번 주 금요일 저녁에 가마 비어 있어요?', answer = '금요일 저녁 가마는 비어 있어요.'
  const palApp = await pal.start({ 도담: [[{ tool: 'friend', args: { accept: invite } }, { say: '받았어요.' }], [{ tool: 'ask_owner', args: { question: '금요일 저녁 가마 일정을 알려 줘도 될까요?' } }, { say: answer }]] }, loop)
  const bot = pal.bots['도담']!
  const theirs = await say(palApp, bot, `이 초대 받아 줘 ${invite}`)
  await expect.poll(async () => (await links(pal.paths, bot)).length, { timeout: 30_000 }).toBeGreaterThan(0)
  const reply = (await links(pal.paths, bot)).at(-1)!
  const list = await listWindow(shopApp)
  await list.getByTestId('list-plus').click()
  await list.getByTestId('list-add-friend').click()
  const sheet = list.getByTestId('add-friend-sheet')
  await sheet.getByTestId('friend-take').click()
  await sheet.getByTestId('friend-paste').fill(reply)
  await sheet.getByTestId('friend-open').click()
  await expect.poll(async () => (await readFriends(shop.paths)).friends.map(one => one.status), { timeout: 30_000 }).toEqual(['active'])
  await expect.poll(async () => (await readFriends(pal.paths)).friends.map(one => one.status), { timeout: 30_000 }).toEqual(['active'])
  const friend = (await readFriends(pal.paths)).friends[0]!, line = `기록:${friend.name} 님이 물어본 것`
  const before = await visibleRows(theirs)
  await send(mine, '도담한테 금요일 저녁에 가마 비어 있는지 물어봐')
  await expect(mine.locator('.chat-approval')).toBeVisible({ timeout: 30_000 })
  await mine.locator('.chat-approval button.primary').click()
  const heard = theirs.getByTestId('request-line')
  await expect(heard).toHaveAttribute('data-heard', 'waiting', { timeout: 30_000 })
  await expect(heard.getByTestId('heard-state')).toHaveText('확인을 기다려요')
  const card = theirs.locator('.chat-approval')
  await expect(card).toBeVisible()
  const palList = await listWindow(palApp)
  await expect(palList.getByTestId(`list-row-${bot.id}`).locator('.avatar')).toHaveAttribute('data-state', 'waiting')
  await expect(theirs.getByTestId('room-head').locator('.avatar')).toHaveAttribute('data-state', 'waiting')
  await windowPng(palApp, theirs, `${SHOTS}A3-3-owner-card.png`)
  await card.locator('button.primary').click()
  await expect(heard).toHaveAttribute('data-heard', 'answered', { timeout: 30_000 })
  await expect(heard.getByTestId('heard-state')).toHaveText('답했어요')
  await expect(theirs.locator('.chat-approval')).toHaveCount(0)
  await expect(palList.getByTestId(`list-row-${bot.id}`).locator('.avatar')).toHaveAttribute('data-state', 'idle')
  await expect(mine.getByText('도담 말로는 금요일 저녁 가마는 비어 있대요.')).toHaveCount(1, { timeout: 60_000 })
  await expect.poll(() => visibleRows(theirs)).toEqual(expect.arrayContaining([...before, line]))
  expect((await visibleRows(theirs)).filter(row => row === line)).toEqual([line])
  await expect(theirs.locator('.bubble-msg', { hasText: asked })).toHaveCount(0)
  await windowPng(palApp, theirs, `${SHOTS}A3-1-log-line.png`)
  await heard.locator('.request-chip').click()
  await expect(heard.getByTestId('heard-brief')).toContainText(asked)
  await expect(heard.getByTestId('heard-answer')).toHaveText(answer)
  await windowPng(palApp, theirs, `${SHOTS}A3-2-log-open.png`)
  const kept = (await readBotTranscript(pal.paths, bot.id)).filter(turn => turn.heard)
  expect(kept.map(turn => [turn.text, turn.heard!.from, turn.heard!.question, turn.heard!.state, turn.heard!.answer])).toEqual([['', friend.name, asked, 'answered', answer]])
  await expect(theirs.locator(NO_ERROR)).toHaveCount(0)
  const far = `friend-${friend.id.slice(0, 16)}`
  expect(await readBotTranscript(pal.paths, far)).toEqual([])
  const row = palList.getByTestId(`list-row-${far}`).locator('button')
  await row.click()
  const farRoom = await shownRoom(palList, far)
  await expect(farRoom.getByTestId('room-view')).toHaveAttribute('data-kind', 'friend')
  expect(await visibleRows(farRoom.getByTestId('bots-thread'))).toEqual([])
  await windowPng(palApp, farRoom, `${SHOTS}A3-4-friend-room-clean.png`)
})

test('8b. a bot named with @ in another bot\'s 1:1 room is handed the work by that room\'s bot, and the answer comes back there from the room\'s bot', async () => {
  const w = await world('e2e-reg-guest', ['하람', '도경'], { 하람: [[{ say: '도경한테 물어볼게요.' }, assign({ who: '도경', brief: '회의실 층수 확인' })], [{ say: '도경이 알려줬어요. 회의실은 3층이에요.' }]], 도경: [[{ say: '이 말은 나오면 안 돼요.' }, handBack('회의실은 3층이에요.')]] })
  const app = await w.start()
  const page = await say(app, w.bots['하람']!, '@도경 회의실 몇 층이야?')
  await expect.poll(() => visibleRows(page), { timeout: 30_000 }).toEqual(['나:@도경 회의실 몇 층이야?', '봇:도경한테 물어볼게요.', '봇:도경이 알려줬어요. 회의실은 3층이에요.'])
  await expect(page.getByTestId('bubble-speaker')).toHaveText(['하람'])
  await expect(page.getByText('이 말은 나오면 안 돼요.')).toHaveCount(0)
})

test('8c. an approval a receiver needs shows in its own room, not in the room that handed it the work', async () => {
  const w = await world('e2e-reg-card', ['하람', '도경', '은솔'], {
    하람: [[{ say: '도경한테 맡길게요.' }, assign({ who: '도경', brief: '사무실 프린터 토너 남은 양 보기' })], [{ say: '도경이 토너 양을 알아왔어요.' }]],
    도경: [[{ say: '은솔한테 물어볼게요.' }, ask('은솔', '프린터 토너 얼마나 남았어?'), handBack('토너는 절반쯤 남았어요.')]],
    은솔: [[handBack('토너는 절반쯤 남았어요.')]],
  })
  await changeLinks(w.paths, links => { links.rules.push({ from: w.bots['도경']!.id, to: w.bots['은솔']!.id, approve: true }) })
  const app = await w.start()
  const mine = await say(app, w.bots['하람']!, '프린터 토너 남은 양 도경한테 알아봐 달라고 해')
  const theirs = await roomWindow(app, w.bots['도경']!.id)
  const card = theirs.locator('.chat-approval')
  await expect(card).toBeVisible({ timeout: 30_000 })
  await expect(mine.locator('.chat-approval')).toHaveCount(0)
  await card.locator('button.primary').click()
  await expect(mine.getByText('도경이 토너 양을 알아왔어요.')).toBeVisible({ timeout: 60_000 })
})

test('8d. a stop word in the room that handed work out stops the receiver within three seconds with one stop line', async () => {
  const w = await world('e2e-reg-stop', ['하람', '도경'], {
    하람: [[{ say: '도경한테 맡길게요.' }, assign({ who: '도경', brief: '홍대 공연장 일정 보기' })]],
    도경: [[{ say: '일정 볼게요.' }, { wait: 120_000 }]],
  })
  const app = await w.start()
  const mine = await say(app, w.bots['하람']!, '홍대 공연장 일정 도경한테 봐 달라고 해')
  await expect(mine.getByTestId('activity-names')).toContainText('도경', { timeout: 30_000 })
  const stopped = Date.now()
  await send(mine, '멈춰')
  await expect(mine.getByText('멈췄어요.', { exact: true })).toHaveCount(1, { timeout: 3_000 })
  await expect.poll(async () => (await listTasks(w.paths)).every(task => task.state === 'stopped'), { timeout: 3_000 }).toBe(true)
  expect(Date.now() - stopped).toBeLessThan(3_000)
  await expect(mine.getByTestId('bots-typing')).toHaveCount(0)
  await expect(mine.getByTestId('job-card')).toHaveCount(0)
  expect(await visibleRows(mine)).toEqual(['나:홍대 공연장 일정 도경한테 봐 달라고 해', '봇:도경한테 맡길게요.', '나:멈춰', '봇:멈췄어요.'])
  await expect(mine.locator(NO_ERROR)).toHaveCount(0)
})

test('8e. work split between unnamed helpers still comes back as one answer, and the two that ended without a result are the card\'s only rows', async () => {
  const w = await world('e2e-reg-helpers', ['하람'], {
    하람: [[{ say: '둘로 나눠 볼게요.' }, assign({ who: '', brief: '서울 황사 수치 보기' }, { who: '', brief: '부산 황사 수치 보기' })], [{ say: '서울은 보통, 부산은 좋음이에요.' }]],
  })
  const app = await w.start()
  const mine = await say(app, w.bots['하람']!, '서울이랑 부산 황사 둘로 갈라서 봐 줘')
  await expect.poll(async () => (await jobs(w.paths, w.bots['하람']!))[0]?.team?.members.length, { timeout: 30_000 }).toBe(2)
  await expect(mine.getByText('서울은 보통, 부산은 좋음이에요.')).toBeVisible({ timeout: 60_000 })
  await expect(mine.getByTestId('job-card')).toHaveCount(1)
  await expect(mine.getByTestId('job-row').locator('.job-name')).toHaveText(['도우미 1', '도우미 2'])
  await expect(mine.locator('[data-testid=job-row][data-state=failed]')).toHaveCount(2)
  await expect.poll(async () => (await jobs(w.paths, w.bots['하람']!))[0]!.team!.members.every(m => !m.botId)).toBe(true)
  await expect(mine.locator(NO_ERROR)).toHaveCount(0)
})

test('9. a group made from + with three bots opens at once, sits under its section, and keeps every message in order after a restart', async () => {
  const w = await world('e2e-reg-group-make', ['가람', '나린', '다솜'], {
    가람: [[{ say: '가람: 첫 답이에요.' }], [{ say: '가람: 세 번째 답이에요.' }]],
    나린: [[{ say: '나린: 두 번째 답이에요.' }]],
    다솜: [[{ say: '다솜은 나오면 안 돼요.' }]],
  })
  let app = await w.start()
  const list = await listWindow(app)
  await list.getByTestId('list-plus').click()
  await list.getByTestId('list-new-group').click()
  for (const name of ['가람', '나린', '다솜']) await list.getByTestId('group-sheet').getByTestId(`group-pick-${w.bots[name]!.id}`).click()
  await list.getByTestId('group-create').click()
  await expect.poll(async () => (await readRooms(w.paths)).length, { timeout: 10_000 }).toBe(1)
  const id = (await readRooms(w.paths))[0]!.id
  const pane = await shownRoom(list, id)
  await expect(list.getByTestId('list-section-group').getByTestId(`list-row-${id}`)).toBeVisible()
  const shown = [/첫 질문/, /가람: 첫 답이에요/, /두 번째 질문/, /나린: 두 번째 답이에요/, /세 번째 질문/, /가람: 세 번째 답이에요/]
  for (const [question, answer] of [['첫 질문', '가람: 첫 답이에요.'], ['@나린 두 번째 질문', '나린: 두 번째 답이에요.'], ['@가람 세 번째 질문', '가람: 세 번째 답이에요.']] as const) {
    await send(pane, question)
    await expect(pane.getByText(answer)).toBeVisible({ timeout: 20_000 })
    await expect.poll(async () => (await groupLines(w.paths, id)).at(-1), { timeout: 20_000 }).toBe(`${answer.split(':')[0]}>${answer}`)
  }
  await expect(pane.locator('.bubble-msg')).toHaveText(shown)
  await expect(pane.getByText('다솜은 나오면 안 돼요.')).toHaveCount(0)
  const before = await groupLines(w.paths, id)
  await stopApp(app)
  app = await w.start({})
  const page = await roomWindow(app, id)
  await expect(page.locator('.bubble-msg')).toHaveText(shown, { timeout: 20_000 })
  await expect.poll(() => groupLines(w.paths, id)).toEqual(before)
})

test('10. two mentioned members answer one after another as themselves, and with no mention only the member who spoke last answers', async () => {
  const w = await world('e2e-reg-group-round', ['가람', '나린', '다솜'], {
    가람: [[{ say: '가람이에요, 회의는 두 시예요.' }], [{ say: '가람은 또 나오면 안 돼요.' }]],
    나린: [[{ wait: 1500 }, { say: '나린이에요, 저는 세 시에 돼요.' }], [{ say: '나린이 또 답해요: 회의실은 2층이에요.' }]],
    다솜: [[{ say: '다솜은 나오면 안 돼요.' }]],
  })
  const app = await w.start()
  const list = await listWindow(app)
  await list.getByTestId('list-plus').click()
  await list.getByTestId('list-new-group').click()
  for (const name of ['가람', '나린', '다솜']) await list.getByTestId('group-sheet').getByTestId(`group-pick-${w.bots[name]!.id}`).click()
  await list.getByTestId('group-create').click()
  await expect.poll(async () => (await readRooms(w.paths)).length, { timeout: 10_000 }).toBe(1)
  const id = (await readRooms(w.paths))[0]!.id
  const page = await shownRoom(list, id)
  await send(page, '@가람 @나린 회의 언제 돼?')
  await expect(page.getByText('나린이에요, 저는 세 시에 돼요.')).toBeVisible({ timeout: 30_000 })
  await expect.poll(async () => (await groupLines(w.paths, id)).slice(1), { timeout: 20_000 }).toEqual(['가람>가람이에요, 회의는 두 시예요.', '나린>나린이에요, 저는 세 시에 돼요.'])
  await send(page, '회의실은?')
  await expect(page.getByText('나린이 또 답해요: 회의실은 2층이에요.')).toBeVisible({ timeout: 30_000 })
  await list.waitForTimeout(1_500)
  await expect.poll(async () => (await groupLines(w.paths, id)).slice(-2), { timeout: 20_000 }).toEqual(['나>회의실은?', '나린>나린이 또 답해요: 회의실은 2층이에요.'])
  for (const gone of ['다솜은 나오면 안 돼요.', '가람은 또 나오면 안 돼요.']) await expect(page.getByText(gone)).toHaveCount(0)
})

test('11. a member picked with the keyboard under Korean composition answers, a bot from outside joins and answers, and an @ in a one-to-one room has that room\'s bot hand the work over', async () => {
  const w = await world('e2e-reg-picker', ['가람', '나린', '도윤'], {
    가람: [[{ say: '가람: 점심은 국수요.' }], [{ say: '도윤한테 물어볼게요.' }, assign({ who: '도윤', brief: '오후 회의 자료 챙겼는지 확인' })], [{ say: '도윤이 오후 회의 자료 챙겼대요.' }]],
    도윤: [[{ say: '도윤: 저도 국수요.' }], [handBack('도윤: 오후 회의 자료 챙겼어요.')]],
    나린: [[{ say: '나린은 나오면 안 돼요.' }]],
  })
  const app = await w.start()
  const list = await listWindow(app)
  await list.getByTestId('list-plus').click()
  await list.getByTestId('list-new-group').click()
  for (const name of ['가람', '나린']) await list.getByTestId('group-sheet').getByTestId(`group-pick-${w.bots[name]!.id}`).click()
  await list.getByTestId('group-create').click()
  await expect.poll(async () => (await readRooms(w.paths)).length, { timeout: 10_000 }).toBe(1)
  const id = (await readRooms(w.paths))[0]!.id
  const page = await roomWindow(app, id)
  const input = page.getByTestId('bots-input')
  await input.fill('@가')
  await input.evaluate(node => {
    node.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }))
    node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, keyCode: 229, bubbles: true, cancelable: true }))
    node.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '가' }))
  })
  await expect(input).toHaveValue('@가')
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  await page.keyboard.press('Enter')
  await expect(input).toHaveValue('@가람 ')
  await input.pressSequentially('점심 뭐 먹지?')
  await input.press('Enter')
  await expect(page.getByText('가람: 점심은 국수요.')).toBeVisible({ timeout: 20_000 })
  await input.fill('@도')
  await page.getByTestId('mention-option').filter({ hasText: '도윤' }).click()
  await input.pressSequentially('너는?')
  await input.press('Enter')
  await expect(page.getByTestId('room-event')).toContainText('도윤')
  await expect(page.getByText('도윤: 저도 국수요.')).toBeVisible({ timeout: 20_000 })
  expect((await readRooms(w.paths))[0]!.members).toContain(w.bots['도윤']!.id)
  const one = await say(app, w.bots['가람']!, '@도윤 회의 자료 챙겼어?')
  await expect.poll(() => visibleRows(one), { timeout: 30_000 }).toEqual(['나:@도윤 회의 자료 챙겼어?', '봇:도윤한테 물어볼게요.', '봇:도윤이 오후 회의 자료 챙겼대요.'])
  await expect(page.getByText('나린은 나오면 안 돼요.')).toHaveCount(0)
})

test('12. a member asked in a group to hand work over draws no card there and no bubble about what it is going to do, the receiver\'s room keeps one log line, the result comes back into the group, and a stop word ends a round with one line', async () => {
  const w = await world('e2e-reg-group-hand', ['가람', '나린', '라온'], {
    가람: [[{ say: '라온한테 맡길게요.' }, assign({ who: '라온', brief: '동네 세탁소 쉬는 날 찾기' })], [{ say: '라온이 찾아왔어요. 세탁소는 일요일에 쉬어요.' }], [{ say: '일정 볼게요.' }, { wait: 120_000 }]],
    라온: [[{ say: '세탁소 볼게요.' }, handBack('동네 세탁소는 일요일에 쉬어요.')]],
    나린: [[{ say: '나린은 나오면 안 돼요.' }]],
  })
  const app = await w.start()
  const list = await listWindow(app)
  await list.getByTestId('list-plus').click()
  await list.getByTestId('list-new-group').click()
  for (const name of ['가람', '나린']) await list.getByTestId('group-sheet').getByTestId(`group-pick-${w.bots[name]!.id}`).click()
  await list.getByTestId('group-create').click()
  await expect.poll(async () => (await readRooms(w.paths)).length, { timeout: 10_000 }).toBe(1)
  const id = (await readRooms(w.paths))[0]!.id
  const page = await roomWindow(app, id)
  await send(page, '@가람 세탁소 쉬는 날은 라온이 알아봐 줘')
  await expect(page.getByText('라온이 찾아왔어요. 세탁소는 일요일에 쉬어요.')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('job-card')).toHaveCount(0)
  await expect.poll(() => visibleRows(page), { timeout: 20_000 }).toEqual(['나:@가람 세탁소 쉬는 날은 라온이 알아봐 줘', '봇:라온이 찾아왔어요. 세탁소는 일요일에 쉬어요.'])
  await expect.poll(() => room(w.paths, w.bots['라온']!)).toEqual(['가람>동네 세탁소 쉬는 날 찾기'])
  await send(page, '@가람 @나린 다음 주 일정 말해줘')
  await expect(page.getByTestId('activity-names')).toHaveText('가람', { timeout: 20_000 })
  await expect(page.getByTestId('activity-label')).toHaveText('입력 중')
  await send(page, '멈춰')
  await expect(page.getByText('멈췄어요.', { exact: true })).toHaveCount(1, { timeout: 3_000 })
  await page.waitForTimeout(1_500)
  await expect(page.getByText('나린은 나오면 안 돼요.')).toHaveCount(0)
  await expect(page.getByTestId('bots-typing')).toHaveCount(0)
  expect((await visibleRows(page)).slice(0, 3)).toEqual(['나:@가람 세탁소 쉬는 날은 라온이 알아봐 줘', '봇:라온이 찾아왔어요. 세탁소는 일요일에 쉬어요.', '나:@가람 @나린 다음 주 일정 말해줘'])
  await expect(page.locator(NO_ERROR)).toHaveCount(0)
})

const ORDER: Turns = {
  다온: [
    [{ say: '창고 볼게요.' }, assign({ who: '은솔', brief: '창고 열쇠 위치 찾기' }), { wait: 9000 }, { say: '창고 문은 열려 있어요.' }],
    [{ say: '우산은 현관에 있어요.' }],
    [{ say: '은솔이 열쇠를 찾아왔어요.' }],
    [{ say: '택배 볼게요.' }, handBack('택배는 내일 와요.')],
    [{ say: '화분에 물 줄 시간이에요.' }],
  ],
  은솔: [[handBack('열쇠는 신발장 위에 있어요.')]],
  하람: [[{ say: '다온한테 맡길게요.' }, assign({ who: '다온', brief: '택배 도착일 찾기' })], [{ say: '다온이 알려줬어요.' }]],
}
const ORDER_MARKS = ['나>우산 어디 있지?', '우산은 현관에 있어요.', '은솔이 열쇠를 찾아왔어요.', '화분에 물 줄 시간이에요.']

async function queueAll(app: ElectronApplication, w: Awaited<ReturnType<typeof world>>): Promise<Page> {
  const { 다온: bot, 하람: sender } = w.bots
  const theirs = await say(app, bot!, '창고 문 열려 있나 봐 줘')
  await expect.poll(async () => (await openItems(w.paths, bot!.id)).filter(item => item.kind === 'bot_reply' && item.state === 'queued').length, { timeout: 30_000 }).toBe(1)
  await say(app, sender!, '택배 언제 오는지 다온한테 알아봐 줘')
  await expect.poll(() => kinds(w.paths, bot!), { timeout: 20_000 }).toContain('bot:queued')
  await dueNow(w.paths, bot!.id, '화분', '화분 물 주기')
  await expect.poll(() => kinds(w.paths, bot!), { timeout: 30_000 }).toContain('scheduled:queued')
  await send(theirs, '우산 어디 있지?')
  await expect.poll(async () => (await kinds(w.paths, bot!)).sort(), { timeout: 20_000 }).toEqual(['bot:queued', 'bot_reply:queued', 'scheduled:queued', 'user:claimed', 'user:queued'])
  return theirs
}

test('13. with a held step, an owed result, another bot\'s request and a schedule queued, the person\'s message runs first, then the result, the request and the schedule', async () => {
  const w = await world('e2e-reg-order', ['하람', '다온', '은솔'], ORDER)
  const app = await w.start()
  const theirs = await queueAll(app, w)
  await expect.poll(async () => inOrder(at(await room(w.paths, w.bots['다온']!), ...ORDER_MARKS)), { timeout: 90_000 }).toBe(true)
  const handed = await handedAt(w.paths, w.bots['하람']!)
  expect(handed).toBeGreaterThan(await saidAt(w.paths, w.bots['다온']!, '은솔이 열쇠를 찾아왔어요.'))
  expect(handed).toBeLessThan(await saidAt(w.paths, w.bots['다온']!, '화분에 물 줄 시간이에요.'))
  expect(await room(w.paths, w.bots['다온']!)).not.toContain('택배는 내일 와요.')
  await expect(theirs.locator(NO_ERROR)).toHaveCount(0)
})

test('13r. the same order holds when the app restarts in the middle', async () => {
  const w = await world('e2e-reg-order-restart', ['하람', '다온', '은솔'], ORDER)
  let app = await w.start()
  await queueAll(app, w)
  await stopApp(app)
  const [, umbrella, , parcel, plants] = ORDER['다온']!
  app = await w.start({ 다온: [[{ say: '창고 문은 열려 있어요. 열쇠는 신발장 위에 있대요.' }], umbrella!, parcel!, plants!], 하람: [[{ say: '다온이 알려줬어요.' }], [{ say: '다온이 알려줬어요.' }]] })
  await listWindow(app)
  await expect.poll(async () => inOrder(at(await room(w.paths, w.bots['다온']!), '창고 문은 열려 있어요. 열쇠는 신발장 위에 있대요.', '우산은 현관에 있어요.', '화분에 물 줄 시간이에요.')), { timeout: 120_000 }).toBe(true)
  const handed = await handedAt(w.paths, w.bots['하람']!)
  expect(handed).toBeGreaterThan(await saidAt(w.paths, w.bots['다온']!, '우산은 현관에 있어요.'))
  expect(handed).toBeLessThan(await saidAt(w.paths, w.bots['다온']!, '화분에 물 줄 시간이에요.'))
  await expect.poll(async () => (await room(w.paths, w.bots['하람']!)).filter(line => line === '다온이 알려줬어요.').length, { timeout: 30_000 }).toBe(1)
  await expect.poll(async () => (await openItems(w.paths)).length, { timeout: 30_000 }).toBe(0)
})

test('14. an unreadable inbox loses neither the person\'s waiting message nor another bot\'s waiting request: each runs once and the sender is told once', async () => {
  const garbage = Buffer.from('{"items":[{"id":"i-1","botId":\u0000\u0001 not json at all', 'utf8')
  const w = await world('e2e-reg-recover', ['하람', '도경'], {
    하람: [[{ say: '도경한테 맡길게요.' }, assign({ who: '도경', brief: '합정 꽃집 닫는 시간 찾기' })]],
    도경: [[{ say: '아침 정리 볼게요.' }, { wait: 120_000 }]],
  })
  const { 하람: sender, 도경: receiver } = w.bots
  await dueNow(w.paths, receiver!.id, '아침 정리', '아침 일정 세 줄 정리')
  let app = await w.start()
  const theirs = await roomWindow(app, receiver!.id)
  await expect(theirs.getByTestId('bubble-scheduled')).toBeVisible({ timeout: 30_000 })
  await send(theirs, '주차장 몇 시까지 열어?')
  await expect(theirs.getByTestId('inbox-note')).toHaveText('앞 일 끝나는 대로 읽을게요')
  await say(app, sender!, '합정 꽃집 몇 시에 닫는지 도경한테 물어봐')
  await expect.poll(async () => (await kinds(w.paths, receiver!)).sort(), { timeout: 30_000 }).toEqual(['bot:queued', 'scheduled:claimed', 'user:queued'])
  await stopApp(app)
  await writeFile(inboxFile(w.paths, receiver!.id), garbage)
  app = await w.start({
    하람: [[{ say: '도경이 시간을 찾아왔어요.' }], [{ say: '도경이 시간을 찾아왔어요.' }]],
    도경: [[{ say: '주차장은 밤 열 시까지 열어요.' }], [{ say: '꽃집 볼게요.' }, handBack('합정 꽃집은 저녁 여덟 시에 닫아요.')], [{ say: '아침 일정은 세 줄로 정리했어요.' }]],
  })
  const page = await roomWindow(app, receiver!.id)
  await expect(page.locator('.bubble-msg.user', { hasText: '주차장 몇 시까지 열어?' })).toHaveCount(1)
  await expect.poll(async () => (await room(w.paths, receiver!)).filter(line => line === '주차장은 밤 열 시까지 열어요.').length, { timeout: 90_000 }).toBe(1)
  await expect.poll(async () => (await room(w.paths, sender!)).filter(line => line === '도경이 시간을 찾아왔어요.').length, { timeout: 90_000 }).toBe(1)
  await expect.poll(async () => (await jobs(w.paths, sender!))[0]!.team!.members[0]!.result).toContain('합정 꽃집은 저녁 여덟 시에 닫아요.')
  await expect.poll(async () => inOrder(at(await room(w.paths, receiver!), '주차장은 밤 열 시까지 열어요.', '아침 일정은 세 줄로 정리했어요.')), { timeout: 60_000 }).toBe(true)
  const handed = await handedAt(w.paths, sender!)
  expect(handed).toBeGreaterThan(await saidAt(w.paths, receiver!, '주차장은 밤 열 시까지 열어요.'))
  expect(handed).toBeLessThan(await saidAt(w.paths, receiver!, '아침 일정은 세 줄로 정리했어요.'))
  await expect.poll(async () => (await room(w.paths, receiver!)).filter(line => line.startsWith('하람>'))).toEqual(['하람>합정 꽃집 닫는 시간 찾기'])
  expect(await room(w.paths, receiver!)).not.toContain('합정 꽃집은 저녁 여덟 시에 닫아요.')
  await expect.poll(async () => (await openItems(w.paths)).length, { timeout: 30_000 }).toBe(0)
  expect((await readdir(dirname(inboxFile(w.paths, receiver!.id)))).some(name => name.includes('.corrupt-'))).toBe(true)
  await expect(page.locator(NO_ERROR)).toHaveCount(0)
})
