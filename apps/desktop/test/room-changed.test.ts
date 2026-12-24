import { mkdtemp } from 'node:fs/promises'
import { resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import { appendBotTurn, createBot, initVault, replaceBotTurn } from 'core'
import { readList, roomSeen, seeLanded } from '../src/main/rooms.js'

const at = (minute: number) => new Date(Date.UTC(2026, 11, 9, 5, minute)).toISOString()

it('every stored change to a room tells its open views, also an earlier turn rewritten in place and a room not in front, without marking it read', async () => {
  const paths = await initVault(await mkdtemp(resolve('tmp/room-changed-')), { git: false })
  const desk = await createBot(paths, { name: '바다' }), helper = await createBot(paths, { name: '솔' })
  const seen = roomSeen(new Date(at(0))), changed: string[] = []
  seeLanded(paths, seen, room => changed.push(room))
  const note = { role: 'assistant' as const, text: '', at: at(1), key: 'sent:k1:helper', sent: { job: 'k1', parts: ['a'], state: 'running' as const, to: { id: helper.id, name: '솔' } } }
  await appendBotTurn(paths, desk.id, note)
  await appendBotTurn(paths, desk.id, { role: 'assistant', text: '솔한테 장보기 목록 맡겼어요.', at: at(2) })
  await appendBotTurn(paths, helper.id, { role: 'user', text: '장보기 목록 정리', at: at(2), by: { id: desk.id, name: '바다' } })
  await vi.waitFor(() => expect(changed).toEqual([desk.id, desk.id, helper.id]))
  await replaceBotTurn(paths, desk.id, note.key, { ...note, sent: { ...note.sent, parts: ['a', 'b'] } })
  await vi.waitFor(() => expect(changed).toEqual([desk.id, desk.id, helper.id, desk.id]))
  const rows = await readList(paths, [], [], [], seen, () => 0)
  expect(Object.fromEntries(rows.people[0]!.rows.map(row => [row.room, row.unread]))).toEqual({ [desk.id]: 1, [helper.id]: 0 })
})
