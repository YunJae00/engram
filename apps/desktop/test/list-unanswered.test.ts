import { mkdtemp } from 'node:fs/promises'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { appendBotTurn, createBot, enqueue, initVault, INBOX_PRIORITY, type InboxKind } from 'core'
import { readList, roomSeen } from '../src/main/rooms.js'

const KINDS = Object.keys(INBOX_PRIORITY) as InboxKind[]
const at = (minute: number) => new Date(Date.UTC(2026, 11, 14, 2, minute)).toISOString()

it.each([40, 400])('a row still says its message was not answered when %i newer turns came after it, and counts waiting items of every kind', async depth => {
  const paths = await initVault(await mkdtemp(resolve('tmp/list-unanswered-')), { git: false })
  const bot = await createBot(paths, { name: '가람' }), calm = await createBot(paths, { name: '누리' })
  await appendBotTurn(paths, bot.id, { role: 'user', text: '현관 비밀번호 바꾼 날 적어 둬', at: at(0), unresolved: true, key: 'inbox:i-lost' })
  for (const room of [bot.id, calm.id]) for (let n = 0; n < depth + 3; n++) await appendBotTurn(paths, room, { role: n % 2 ? 'assistant' : 'user', text: `나중에 나눈 말 ${n}`, at: at(1) })
  for (const kind of KINDS) await enqueue(paths, { botId: bot.id, kind, text: `${kind} 대기`, ...(kind === 'bot' ? { thread: { root: 'j-far', job: 'j-far', part: 'm1', hop: 1, path: ['b-far'] } } : {}) })
  const rows = (await readList(paths, [], [], [], roomSeen(new Date(at(0))), () => 0)).people[0]!.rows
  expect(rows.map(row => [row.room, row.failed, row.queued, row.line])).toEqual([[bot.id, true, KINDS.length, `나중에 나눈 말 ${depth + 2}`], [calm.id, undefined, undefined, `나중에 나눈 말 ${depth + 2}`]])
  expect(rows.map(row => row.unread)).toEqual([20, 20])
})
