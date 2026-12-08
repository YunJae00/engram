import { mkdtemp } from 'node:fs/promises'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { appendBotTurn, createBot, initVault } from 'core'
import { lookAt, readList, roomSeen } from '../src/main/rooms.js'

const at = (minute: number) => new Date(Date.UTC(2026, 11, 8, 3, minute)).toISOString()

it('a reply that lands in a closed room raises that row\'s unread count, and opening the room clears it', async () => {
  const paths = await initVault(await mkdtemp(resolve('tmp/list-store-')), { git: false })
  const lead = await createBot(paths, { name: '지우', purpose: '  여행 준비 담당 ' }), mate = await createBot(paths, { name: '서연' })
  const seen = roomSeen(new Date(at(0)))
  await appendBotTurn(paths, lead.id, { role: 'user', text: '강릉 바다 물때 봐줘', at: at(1) })
  await lookAt(paths, seen, lead.id, () => true)
  const working = await readList(paths, [], [lead.id], seen)
  expect(working.people[0]!.rows.find(row => row.room === lead.id)).toMatchObject({ working: true, unread: 0, mine: true, line: '강릉 바다 물때 봐줘' })
  await appendBotTurn(paths, lead.id, { role: 'assistant', text: '부산은 지금 맑아요.', at: at(3) })
  await appendBotTurn(paths, lead.id, { role: 'assistant', text: '내일은 비 소식이 있어요.', at: at(4) })
  const landed = await readList(paths, [], [], seen)
  expect(landed.people[0]!.rows.find(row => row.room === lead.id)).toMatchObject({ working: false, unread: 2, mine: false, line: '내일은 비 소식이 있어요.', at: at(4) })
  expect(landed.people[0]!.rows.find(row => row.room === mate.id)).toMatchObject({ unread: 0 })
  expect(landed.people[0]!.rows.map(row => row.role)).toEqual(['여행 준비 담당', undefined])
  expect(landed.chats.map(row => row.room)).toEqual([lead.id])
  await lookAt(paths, seen, lead.id, () => true)
  expect((await readList(paths, [], [], seen)).people[0]!.rows.find(row => row.room === lead.id)!.unread).toBe(0)
})

it('a reply that started streaming while its room was open but finished after it closed stays unread, in every room kind', async () => {
  const paths = await initVault(await mkdtemp(resolve('tmp/list-store-')), { git: false })
  const own = await createBot(paths, { name: '도윤' }), friend = 'friend-fedcba9876543210'
  const seen = roomSeen(new Date(at(0)))
  let open = true
  for (const room of [own.id, friend]) {
    await appendBotTurn(paths, room, { role: 'user', text: '제주 렌터카 가격 비교해줘', at: at(1) })
    await lookAt(paths, seen, room, () => open)
  }
  open = false
  for (const room of [own.id, friend]) {
    expect(await lookAt(paths, seen, room, () => open)).toBe(false)
    await appendBotTurn(paths, room, { role: 'assistant', text: '세 곳 비교해 봤어요.', at: at(2) })
    expect(await lookAt(paths, seen, room, () => open)).toBe(false)
  }
  const rows = (await readList(paths, [{ room: friend, name: '바다', owner: '하람', connected: true }], [], seen)).people.flatMap(section => section.rows)
  expect(rows.map(row => [row.room, row.unread])).toEqual([[own.id, 1], [friend, 1]])
  open = true
  for (const room of [own.id, friend]) expect(await lookAt(paths, seen, room, () => open)).toBe(true)
  expect((await readList(paths, [{ room: friend, name: '바다', owner: '하람', connected: true }], [], seen)).people.flatMap(section => section.rows).map(row => row.unread)).toEqual([0, 0])
})

it('a reply finished while its room is focused is seen even when its first token is older than the last look', async () => {
  const paths = await initVault(await mkdtemp(resolve('tmp/list-store-')), { git: false })
  const bot = await createBot(paths, { name: '서연' })
  const seen = roomSeen(new Date(at(0)))
  await appendBotTurn(paths, bot.id, { role: 'user', text: '내일 회의 몇 시야?', at: at(5) })
  await lookAt(paths, seen, bot.id, () => true)
  await appendBotTurn(paths, bot.id, { role: 'assistant', text: '오후 3시예요.', at: at(4) })
  expect((await readList(paths, [], [], seen)).people[0]!.rows[0]!.unread).toBe(1)
  await lookAt(paths, seen, bot.id, () => true)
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
