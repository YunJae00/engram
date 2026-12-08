import { mkdtemp } from 'node:fs/promises'
import { resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import { appendBotTurn, createBot, initVault } from 'core'
import { lookAt, readList, roomSeen, seeLanded } from '../src/main/rooms.js'
import { openRoom, setRoomShell } from '../src/main/room-window.js'

const at = (minute: number) => new Date(Date.UTC(2026, 11, 8, 3, minute)).toISOString()

it('a reply that lands in a closed room raises that row\'s unread count, and opening the room clears it', async () => {
  const paths = await initVault(await mkdtemp(resolve('tmp/list-store-')), { git: false })
  const lead = await createBot(paths, { name: '지우', purpose: '  여행 준비 담당 ' }), mate = await createBot(paths, { name: '서연' })
  const seen = roomSeen(new Date(at(0)))
  await appendBotTurn(paths, lead.id, { role: 'user', text: '강릉 바다 물때 봐줘', at: at(1) })
  await lookAt(paths, seen, lead.id)
  const working = await readList(paths, [], [lead.id], seen)
  expect(working.people[0]!.rows.find(row => row.room === lead.id)).toMatchObject({ working: true, unread: 0, mine: true, line: '강릉 바다 물때 봐줘' })
  await appendBotTurn(paths, lead.id, { role: 'assistant', text: '부산은 지금 맑아요.', at: at(3) })
  await appendBotTurn(paths, lead.id, { role: 'assistant', text: '내일은 비 소식이 있어요.', at: at(4) })
  const landed = await readList(paths, [], [], seen)
  expect(landed.people[0]!.rows.find(row => row.room === lead.id)).toMatchObject({ working: false, unread: 2, mine: false, line: '내일은 비 소식이 있어요.', at: at(4) })
  expect(landed.people[0]!.rows.find(row => row.room === mate.id)).toMatchObject({ unread: 0 })
  expect(landed.people[0]!.rows.map(row => row.role)).toEqual(['여행 준비 담당', undefined])
  expect(landed.chats.map(row => row.room)).toEqual([lead.id])
  await lookAt(paths, seen, lead.id)
  expect((await readList(paths, [], [], seen)).people[0]!.rows.find(row => row.room === lead.id)!.unread).toBe(0)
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
  const list = () => readList(paths, [{ room: friend, name: '바다', owner: '하람', connected: true }], [], seen).then(rows => rows.people.flatMap(section => section.rows))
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
  expect((await readList(paths, [], [], seen)).people[0]!.rows[0]!.unread).toBe(1)
  await lookAt(paths, seen, bot.id)
  expect((await readList(paths, [], [], seen)).people[0]!.rows[0]!.unread).toBe(0)
})

it('puts a friend\'s bots in that friend\'s own section with their room turns and reachability', async () => {
  const paths = await initVault(await mkdtemp(resolve('tmp/list-store-')), { git: false })
  await createBot(paths, { name: '지우' })
  const room = 'friend-0123456789abcdef'
  await appendBotTurn(paths, room, { role: 'assistant', text: '이번 주는 배포 준비 중이에요.', at: at(2) })
  const rows = await readList(paths, [{ room, name: '하늘', owner: '하람', connected: false }], [], roomSeen(new Date(at(0))))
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
  const list = () => readList(paths, [{ room: friend, name: '단비', owner: '이슬', connected: true }], [], seen).then(rows => Object.fromEntries(rows.people.flatMap(section => section.rows).map(row => [row.room, row.unread])))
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
