import { mkdtemp } from 'node:fs/promises'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { appendBotTurn, createBot, initVault } from 'core'
import { readList, roomSeen } from '../src/main/rooms.js'

it('a row shows live work only while that bot\'s lane runs, read fresh on every list read, and keeps its last line afterwards', async () => {
  const paths = await initVault(await mkdtemp(resolve('tmp/team-live-')), { git: false })
  const lead = await createBot(paths, { name: '지우' }), mate = await createBot(paths, { name: '서연' })
  await appendBotTurn(paths, mate.id, { role: 'assistant', text: '회의록 요약 끝냈어요.', at: new Date().toISOString() })
  const seen = roomSeen()
  const state = async (working: string[]) => Object.fromEntries((await readList(paths, [], [], working, seen, () => 0)).people[0]!.rows.map(row => [row.name, row.working]))
  expect(await state([mate.id])).toEqual({ 지우: false, 서연: true })
  expect(await state([lead.id, mate.id])).toEqual({ 지우: true, 서연: true })
  expect(await state([])).toEqual({ 지우: false, 서연: false })
  expect((await readList(paths, [], [], [], seen, () => 0)).people[0]!.rows.find(row => row.room === mate.id)!.line).toBe('회의록 요약 끝냈어요.')
})
