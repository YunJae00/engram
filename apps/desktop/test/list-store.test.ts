import { readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import { appendBotTurn, changeRooms, createBot, initVault, newRoom, readBotTranscript } from 'core'
import { lookAt, readList, roomSeen, seeLanded, storedSeen, type RoomSeen } from '../src/main/rooms.js'
import { mainRoomFocus, onRoomFocus, onRoomWindows, openRoom, roomFocused, setRoomShell, showInMain } from '../src/main/room-window.js'

const at = (minute: number) => new Date(Date.UTC(2026, 11, 8, 3, minute)).toISOString()

it('a reply that lands in a closed room raises that row\'s unread count, and opening the room clears it', async () => {
  const paths = await initVault(await mkdtemp(resolve('tmp/list-store-')), { git: false })
  const lead = await createBot(paths, { name: '지우', purpose: '  여행 준비 담당 ' }), mate = await createBot(paths, { name: '서연' })
  const seen = roomSeen(new Date(at(0)))
  await appendBotTurn(paths, lead.id, { role: 'user', text: '강릉 바다 물때 봐줘', at: at(1) })
  await lookAt(paths, seen, lead.id)
  const working = await readList(paths, [], [], [lead.id], seen, () => 0)
  expect(working.people[0]!.rows.find(row => row.room === lead.id)).toMatchObject({ working: true, unread: 0, mine: true, line: '강릉 바다 물때 봐줘' })
  await appendBotTurn(paths, lead.id, { role: 'assistant', text: '부산은 지금 맑아요.', at: at(3) })
  await appendBotTurn(paths, lead.id, { role: 'assistant', text: '내일은 비 소식이 있어요.', at: at(4) })
  const landed = await readList(paths, [], [], [], seen, () => 0)
  expect(landed.people[0]!.rows.find(row => row.room === lead.id)).toMatchObject({ working: false, unread: 2, mine: false, line: '내일은 비 소식이 있어요.', at: at(4) })
  expect(landed.people[0]!.rows.find(row => row.room === mate.id)).toMatchObject({ unread: 0 })
  expect(landed.people[0]!.rows.map(row => row.role)).toEqual(['여행 준비 담당', undefined])
  expect(landed.chats.map(row => row.room)).toEqual([lead.id])
  await lookAt(paths, seen, lead.id)
  expect((await readList(paths, [], [], [], seen, () => 0)).people[0]!.rows.find(row => row.room === lead.id)!.unread).toBe(0)
})

it('a reply that started streaming while its room was open but finished after it closed stays unread, in every room kind', async () => {
  const paths = await initVault(await mkdtemp(resolve('tmp/list-store-')), { git: false })
  const own = await createBot(paths, { name: '도윤' }), friend = 'friend-fedcba9876543210'
  const seen = roomSeen(new Date(at(0)))
  for (const room of [own.id, friend]) {
    await appendBotTurn(paths, room, { role: 'user', text: '렌터카 업체 세 곳 알아봐 줄래요', at: at(1) })
    await lookAt(paths, seen, room)
    expect(await lookAt(paths, seen, room)).toBe(false)
    await appendBotTurn(paths, room, { role: 'assistant', text: '세 곳 찾아 놨어요.', at: at(2) })
  }
  const list = () => readList(paths, [{ friend: 'f', owner: '하람', connected: true }], [{ room: friend, friend: 'f', name: '바다', owner: '하람', connected: true, tells: true }], [], seen, () => 0).then(rows => rows.people.flatMap(section => section.rows))
  expect((await list()).map(row => [row.room, row.unread])).toEqual([[own.id, 1], [friend, 1]])
  for (const room of [own.id, friend]) expect(await lookAt(paths, seen, room)).toBe(true)
  expect((await list()).map(row => row.unread)).toEqual([0, 0])
})

it('a reply finished while its room is focused is seen even when its first token is older than the last look', async () => {
  const paths = await initVault(await mkdtemp(resolve('tmp/list-store-')), { git: false })
  const bot = await createBot(paths, { name: '서연' })
  const seen = roomSeen(new Date(at(0)))
  await appendBotTurn(paths, bot.id, { role: 'user', text: '내일 회의 몇 시야?', at: at(5) })
  await lookAt(paths, seen, bot.id)
  await appendBotTurn(paths, bot.id, { role: 'assistant', text: '오후 3시예요.', at: at(4) })
  expect((await readList(paths, [], [], [], seen, () => 0)).people[0]!.rows[0]!.unread).toBe(1)
  await lookAt(paths, seen, bot.id)
  expect((await readList(paths, [], [], [], seen, () => 0)).people[0]!.rows[0]!.unread).toBe(0)
})

it('a reply stored above a message the person sent after it showed still counts as unread once the room was left', async () => {
  const paths = await initVault(await mkdtemp(resolve('tmp/list-store-')), { git: false })
  const bot = await createBot(paths, { name: '하린' })
  const seen = roomSeen(new Date(at(0)))
  await appendBotTurn(paths, bot.id, { role: 'user', text: '주말에 볼 영화 골라줘', at: at(1) })
  await appendBotTurn(paths, bot.id, { role: 'assistant', text: '몇 편 볼게요.', at: at(2) })
  await lookAt(paths, seen, bot.id)
  await appendBotTurn(paths, bot.id, { role: 'user', text: '가족 영화로', at: at(4) })
  await lookAt(paths, seen, bot.id)
  await appendBotTurn(paths, bot.id, { role: 'assistant', text: '코코 어때요?', at: at(3) })
  const row = (await readList(paths, [], [], [], seen, () => 0)).people[0]!.rows[0]!
  expect(row).toMatchObject({ unread: 1, mine: true, line: '가족 영화로' })
  await lookAt(paths, seen, bot.id)
  expect((await readList(paths, [], [], [], seen, () => 0)).people[0]!.rows[0]!.unread).toBe(0)
})

it('in a group room a member reply stored above a later message and a later member reply is unread after the room was left, and seen once looked at', async () => {
  const paths = await initVault(await mkdtemp(resolve('tmp/list-store-')), { git: false })
  const [jiu, seoyeon] = [await createBot(paths, { name: '지우' }), await createBot(paths, { name: '서연' })]
  const made = await changeRooms(paths, (rooms, bots) => { const one = newRoom([jiu.id, seoyeon.id], bots); rooms.push(one); return one.id })
  if (!made.ok) throw new Error(made.reason)
  const room = made.value, seen = roomSeen(new Date(at(0)))
  await appendBotTurn(paths, room, { role: 'user', text: '금요일 저녁 어디서 먹을까', at: at(1) })
  await appendBotTurn(paths, room, { role: 'user', text: '역 근처로', at: at(3) })
  await appendBotTurn(paths, room, { role: 'assistant', text: '2번 출구 국숫집 어때요?', at: at(4), by: { id: seoyeon.id, name: '서연' } })
  await lookAt(paths, seen, room)
  await appendBotTurn(paths, room, { role: 'assistant', text: '7시에 네 명 자리 있어요.', at: at(2), by: { id: jiu.id, name: '지우' } })
  const unread = async () => (await readList(paths, [], [], [], seen, () => 0)).chats.find(row => row.room === room)?.unread
  expect((await readBotTranscript(paths, room)).map(one => one.text)).toEqual(['금요일 저녁 어디서 먹을까', '7시에 네 명 자리 있어요.', '역 근처로', '2번 출구 국숫집 어때요?'])
  expect(await unread()).toBe(1)
  expect(await lookAt(paths, seen, room)).toBe(true)
  expect(await unread()).toBe(0)
  expect(await lookAt(paths, seen, room)).toBe(false)
})

it('puts a friend\'s bots in that friend\'s own section with their room turns and reachability', async () => {
  const paths = await initVault(await mkdtemp(resolve('tmp/list-store-')), { git: false })
  await createBot(paths, { name: '지우' })
  const room = 'friend-0123456789abcdef'
  await appendBotTurn(paths, room, { role: 'assistant', text: '이번 주는 배포 준비 중이에요.', at: at(2) })
  const rows = await readList(paths, [{ friend: 'f', owner: '하람', connected: false }], [{ room, friend: 'f', name: '하늘', owner: '하람', connected: false, tells: true }], [], roomSeen(new Date(at(0))), () => 0)
  expect(rows.people.map(section => section.owner)).toEqual([undefined, '하람'])
  expect(rows.people[1]!.rows[0]).toMatchObject({ room, kind: 'friend', name: '하늘', owner: '하람', connected: false, unread: 1, line: '이번 주는 배포 준비 중이에요.' })
})

it('any turn stored in the room the person has in front counts as seen, in an own room and a friend room alike, and a room left behind counts it', async () => {
  const paths = await initVault(await mkdtemp(resolve('tmp/list-store-')), { git: false })
  const own = await createBot(paths, { name: '하늘' }), friend = 'friend-0a1b2c3d4e5f6a7b', other = await createBot(paths, { name: '보리' })
  const seen = roomSeen(new Date(at(0))), changed: string[] = []
  const blur: Record<string, () => void> = {}
  let making = ''
  setRoomShell({ make: () => { const room = making; return { on: (name: string, run: () => void) => { if (name === 'blur') blur[room] = run }, isDestroyed: () => false } as never }, load: async () => undefined, hidden: true })
  seeLanded(paths, seen, room => changed.push(room))
  const list = () => readList(paths, [{ friend: 'f', owner: '이슬', connected: true }], [{ room: friend, friend: 'f', name: '단비', owner: '이슬', connected: true, tells: true }], [], seen, () => 0).then(rows => Object.fromEntries(rows.people.flatMap(section => section.rows).map(row => [row.room, row.unread])))
  for (const room of [own.id, friend]) {
    making = room
    await openRoom(room)
    await appendBotTurn(paths, room, { role: 'user', text: '주말 캠핑장 자리 남았는지 봐줄래요', at: at(1) })
    await appendBotTurn(paths, room, { role: 'assistant', text: '두 군데 자리 있어요.', at: at(2) })
    await appendBotTurn(paths, other.id, { role: 'assistant', text: '장보기 목록 정리했어요.', at: at(2) })
    await vi.waitFor(async () => expect((await list())[room]).toBe(0))
    blur[room]!()
  }
  await appendBotTurn(paths, friend, { role: 'assistant', text: '한 군데 더 찾았어요.', at: at(3) })
  expect(await list()).toEqual({ [own.id]: 0, [friend]: 1, [other.id]: 2 })
  expect(changed).toContain(own.id)
  expect(changed).toContain(friend)
})

it('unread counts are kept on disk: a restart reads them back, a looked-at room stays read, an unreadable file is read from the state before it, and an install with no state starts all-read', async () => {
  const paths = await initVault(await mkdtemp(resolve('tmp/list-store-')), { git: false })
  const file = resolve(await mkdtemp(resolve('tmp/list-seen-')), 'rooms-seen.json')
  const read = await createBot(paths, { name: '나래' }), left = await createBot(paths, { name: '미르' })
  await appendBotTurn(paths, left.id, { role: 'assistant', text: '지난주에 드린 답이에요.', at: at(1) })
  const first = storedSeen(file, new Date(at(2)))
  const counts = (seen: RoomSeen) => readList(paths, [], [], [], seen, () => 0).then(rows => Object.fromEntries(rows.people[0]!.rows.map(row => [row.room, row.unread])))
  expect(await counts(first)).toEqual({ [read.id]: 0, [left.id]: 0 })
  for (const room of [read.id, left.id]) await appendBotTurn(paths, room, { role: 'assistant', text: '세탁소는 7시에 닫아요.', at: at(3) })
  await lookAt(paths, first, read.id)
  await vi.waitFor(() => expect(JSON.parse(readFileSync(file, 'utf8')).seen[read.id]).toBeTruthy())
  const again = storedSeen(file, new Date(at(30)))
  expect(again.since).toBe(first.since)
  expect(await counts(again)).toEqual({ [read.id]: 0, [left.id]: 1 })
  writeFileSync(file, '{broken')
  const before = storedSeen(file, new Date(at(40)))
  expect(before.since).toBe(first.since)
  expect(await counts(before)).toEqual({ [read.id]: 1, [left.id]: 1 })
  for (const one of [file, `${file}.bak`]) writeFileSync(one, '{broken')
  expect(await counts(storedSeen(file, new Date(at(40))))).toEqual({ [read.id]: 0, [left.id]: 0 })
})

it('the room shown in the main window is seen only while that window has the person\'s eyes, and a room in its own window is never shown there too', async () => {
  const paths = await initVault(await mkdtemp(resolve('tmp/list-store-')), { git: false })
  const shownBot = await createBot(paths, { name: '가람' }), other = await createBot(paths, { name: '누리' })
  const seen = roomSeen(new Date(at(0))), focused: string[] = [], windows: string[][] = []
  const closed: Record<string, () => void> = {}
  let making = ''
  setRoomShell({ make: () => { const room = making; return { on: (name: string, run: () => void) => { if (name === 'closed') closed[room] = run }, isDestroyed: () => false, isMinimized: () => false, show: () => undefined, focus: () => undefined } as never }, load: async () => undefined })
  seeLanded(paths, seen, () => undefined)
  onRoomFocus(room => focused.push(room))
  onRoomWindows(rooms => windows.push(rooms))
  const unread = () => readList(paths, [], [], [], seen, () => 0).then(rows => Object.fromEntries(rows.people[0]!.rows.map(row => [row.room, row.unread])))
  mainRoomFocus(false)
  expect(showInMain(shownBot.id)).toBe(true)
  await appendBotTurn(paths, shownBot.id, { role: 'assistant', text: '택배는 내일 와요.', at: at(1) })
  expect(roomFocused(shownBot.id)).toBe(false)
  expect(await unread()).toEqual({ [shownBot.id]: 1, [other.id]: 0 })
  mainRoomFocus(true)
  expect(focused.at(-1)).toBe(shownBot.id)
  await lookAt(paths, seen, shownBot.id)
  await appendBotTurn(paths, shownBot.id, { role: 'assistant', text: '오후 2시쯤이래요.', at: at(2) })
  await appendBotTurn(paths, other.id, { role: 'assistant', text: '우산 챙기세요.', at: at(2) })
  await vi.waitFor(async () => expect(await unread()).toEqual({ [shownBot.id]: 0, [other.id]: 1 }))
  making = other.id
  await openRoom(other.id)
  expect(windows).toHaveLength(1)
  expect(windows[0]).toContain(other.id)
  expect(showInMain(other.id)).toBe(false)
  expect(roomFocused(shownBot.id)).toBe(true)
  making = shownBot.id
  await openRoom(shownBot.id)
  mainRoomFocus(true)
  expect(focused.at(-1)).not.toBe(undefined)
  closed[shownBot.id]!()
  expect(windows.at(-1)).toContain(other.id)
  expect(windows.at(-1)).not.toContain(shownBot.id)
  expect(showInMain(shownBot.id)).toBe(true)
  expect(showInMain(null)).toBe(true)
  expect(roomFocused(shownBot.id)).toBe(false)
})

it('rooms looked at in the same moment are all kept across a restart, and a seen file that turns unreadable falls back to the state before it', async () => {
  const paths = await initVault(await mkdtemp(resolve('tmp/list-store-')), { git: false })
  const file = resolve(paths.cache, 'rooms-seen.json')
  const names = ['라온', '다솜', '가람', '마루', '나래', '보람', '새론', '아름']
  const bots = await Promise.all(names.map(name => createBot(paths, { name })))
  const seen = storedSeen(file, new Date(at(0)))
  for (const [index, bot] of bots.entries()) await appendBotTurn(paths, bot.id, { role: 'assistant', text: `${'장바구니 목록이에요. '.repeat((names.length - index) * 200)}`, at: at(index + 1) })
  await Promise.all(bots.map(bot => lookAt(paths, seen, bot.id)))
  expect([...storedSeen(file).seen.keys()].sort()).toEqual(bots.map(bot => bot.id).sort())
  await appendBotTurn(paths, bots[0]!.id, { role: 'assistant', text: '우유는 빼 뒀어요.', at: at(20) })
  await lookAt(paths, seen, bots[0]!.id)
  writeFileSync(file, readFileSync(file, 'utf8').slice(0, 30))
  const back = storedSeen(file, new Date(at(40)))
  expect(back.since).toBe(at(0))
  expect(back.seen.size).toBe(names.length)
  const unread = (await readList(paths, [], [], [], back, () => 0)).people[0]!.rows.map(row => row.unread)
  expect(unread.reduce((sum, count) => sum + count, 0)).toBe(1)
})
