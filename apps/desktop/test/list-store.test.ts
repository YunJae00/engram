import { mkdtemp } from 'node:fs/promises'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { appendBotTurn, createBot, initVault } from 'core'
import { lookAt, readList, roomSeen } from '../src/main/rooms.js'

const at = (minute: number) => new Date(Date.UTC(2026, 11, 8, 3, minute)).toISOString()

it('a reply that lands in a closed room raises that row\'s unread count, and opening the room clears it', async () => {
  const paths = await initVault(await mkdtemp(resolve('tmp/list-store-')), { git: false })
  const lead = await createBot(paths, { name: '지우' }), mate = await createBot(paths, { name: '서연' })
  const seen = roomSeen(new Date(at(0)))
  await appendBotTurn(paths, lead.id, { role: 'user', text: '강릉 바다 물때 봐줘', at: at(1) })
  lookAt(seen, lead.id, new Date(at(1)))
  const working = await readList(paths, [], [lead.id], seen)
  expect(working.people[0]!.rows.find(row => row.room === lead.id)).toMatchObject({ working: true, unread: 0, mine: true, line: '강릉 바다 물때 봐줘' })
  await appendBotTurn(paths, lead.id, { role: 'assistant', text: '부산은 지금 맑아요.', at: at(3) })
  await appendBotTurn(paths, lead.id, { role: 'assistant', text: '내일은 비 소식이 있어요.', at: at(4) })
  const landed = await readList(paths, [], [], seen)
  expect(landed.people[0]!.rows.find(row => row.room === lead.id)).toMatchObject({ working: false, unread: 2, mine: false, line: '내일은 비 소식이 있어요.', at: at(4) })
  expect(landed.people[0]!.rows.find(row => row.room === mate.id)!.unread).toBe(0)
  expect(landed.chats.map(row => row.room)).toEqual([lead.id])
  lookAt(seen, lead.id, new Date(at(5)))
  expect((await readList(paths, [], [], seen)).people[0]!.rows.find(row => row.room === lead.id)!.unread).toBe(0)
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
