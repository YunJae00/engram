import { expect, it } from 'vitest'
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { appendBotTurn, keptTurn, readBotTranscript, replaceBotTurn, type BotTurn } from '../src/bots.js'
import { readBotTranscriptPage } from '../src/bot-transcript.js'
import { initVault, type VaultPaths } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'

const turn = (i: number, extra: Partial<BotTurn> = {}) => JSON.stringify({ role: i % 2 ? 'user' : 'assistant', text: `t${i}`, at: '2026-11-01', ...extra })
const range = (from: number, to: number) => {
  const out: string[] = []
  for (let i = from; i <= to; i++) out.push(`t${i}`)
  return out
}
const texts = (rows: BotTurn[]) => rows.map(row => row.text)

async function vault(name: string): Promise<{ paths: VaultPaths; dir: string }> {
  const paths = await initVault(await tmpVaultRoot(name), { git: false })
  const dir = join(paths.cache, 'bot-chats')
  await mkdir(dir, { recursive: true })
  return { paths, dir }
}

it('before cursor returns older page', async () => {
  const { paths, dir } = await vault('page-before')
  const lines: string[] = []
  for (let i = 1; i <= 30; i++) {
    lines.push(turn(i, i === 7 ? { progress: true } : {}))
    if (i === 5 || i === 18) lines.push('')
    if (i === 12) lines.push('{broken')
    if (i === 22) lines.push(JSON.stringify({ role: 'system', text: 'sys', at: '2026-11-01' }))
  }
  await writeFile(join(dir, 'b.jsonl'), `${lines.join('\n')}\n`)
  expect(texts(await readBotTranscriptPage(paths, 'b', 10, 10))).toEqual(range(11, 20))
  expect(texts(await readBotTranscriptPage(paths, 'b', 0, 10))).toEqual(range(21, 30))
  const oldest = await readBotTranscriptPage(paths, 'b', 25, 10)
  expect(texts(oldest)).toEqual(range(1, 5))
  expect(texts(await readBotTranscriptPage(paths, 'b', 20, 10))).toEqual(range(1, 10))
  expect((await readBotTranscriptPage(paths, 'b', 20, 10))[6]?.progress).toBe(true)
  expect(await readBotTranscriptPage(paths, 'b', 30, 10)).toEqual([])
  expect(await readBotTranscriptPage(paths, 'nobody', 0, 10)).toEqual([])
})

it('turns beyond 400 reachable', async () => {
  const { paths, dir } = await vault('page-beyond')
  const lines: string[] = []
  for (let i = 1; i <= 450; i++) lines.push(turn(i))
  const file = join(dir, 'b.jsonl')
  await writeFile(file, `${lines.join('\n')}\n`)
  expect(texts(await readBotTranscript(paths, 'b'))).toEqual(range(51, 450))
  expect(texts(await readBotTranscriptPage(paths, 'b', 0, 400))).toEqual(range(51, 450))
  expect(texts(await readBotTranscriptPage(paths, 'b', 400, 400))).toEqual(range(1, 50))
  expect(await readBotTranscriptPage(paths, 'b', 450, 400)).toEqual([])
  const held = await readBotTranscriptPage(paths, 'b', 0, 10)
  await appendFile(file, `${turn(451)}\n`)
  expect(texts(await readBotTranscriptPage(paths, 'b', held.length + 1, 10))).toEqual(range(431, 440))
})

it('the writer gives every stored turn its own id, also for the same words at the same time', async () => {
  const { paths, dir } = await vault('turn-ids')
  const same = { role: 'assistant' as const, text: 'Which day?', options: ['Sat', 'Sun'], at: '2026-12-14T09:00:00.000Z' }
  for (let i = 0; i < 3; i++) await appendBotTurn(paths, 'b1', same)
  await appendBotTurn(paths, 'b1', { ...same, id: 'given-by-the-caller' })
  const ids = (await readBotTranscript(paths, 'b1')).map(row => row.id)
  expect(ids.every(id => typeof id === 'string' && id.length > 0)).toBe(true)
  expect(new Set(ids).size).toBe(4)
  expect(ids[3]).toBe('given-by-the-caller')
  expect((await readFile(join(dir, 'b1.jsonl'), 'utf8')).trim().split('\n').map(line => (JSON.parse(line) as BotTurn).id)).toEqual(ids)
  expect((await readBotTranscript(paths, 'b1')).map(row => row.id)).toEqual(ids)
})

it('a turn stored without an id is named by its line, and keeps that name when its row or the rows around it are rewritten', async () => {
  const { paths, dir } = await vault('turn-ids-old')
  await writeFile(join(dir, 'b1.jsonl'), `${turn(1)}\n\n{broken\n${turn(2, { key: 'k2' })}\n${turn(3)}\n`)
  const ids = (await readBotTranscript(paths, 'b1')).map(row => row.id)
  expect(new Set(ids).size).toBe(3)
  expect((await readBotTranscript(paths, 'b1', 1)).map(row => row.id)).toEqual(ids.slice(2))
  expect((await readBotTranscriptPage(paths, 'b1', 1)).map(row => row.id)).toEqual(ids.slice(0, 2))
  expect((await keptTurn(paths, 'b1', 'k2'))?.id).toBe(ids[1])
  await replaceBotTurn(paths, 'b1', 'k2', { role: 'assistant', text: 'rewritten', at: '2026-11-02', key: 'k2' })
  await appendBotTurn(paths, 'b1', { role: 'user', text: 'new', at: '2026-11-03' })
  const after = await readBotTranscript(paths, 'b1')
  expect(after.map(row => row.text)).toEqual(['t1', 'rewritten', 't3', 'new'])
  expect(after.slice(0, 3).map(row => row.id)).toEqual(ids)
  expect(ids).not.toContain(after[3]!.id)
})

it('a reply is stored above the person messages sent after its words first showed, and below everything before', async () => {
  const { paths, dir } = await vault('shown-order')
  const row = (role: 'user' | 'assistant', text: string, at: string): BotTurn => ({ role, text, at: `2026-12-21T10:00:0${at}.000Z` })
  await appendBotTurn(paths, 'g1', row('user', 'Plan the picnic', '0'))
  await appendBotTurn(paths, 'g1', row('assistant', 'Saturday at the lake.', '1'))
  await appendBotTurn(paths, 'g1', row('user', 'And the snacks?', '3'))
  await appendBotTurn(paths, 'g1', row('user', 'Fruit is fine', '4'))
  await appendBotTurn(paths, 'g1', row('assistant', 'Bring a blanket too.', '2'))
  await appendBotTurn(paths, 'g1', row('user', 'Earlier stamp, sent last', '1'))
  await appendBotTurn(paths, 'g1', row('assistant', 'Grapes and crackers.', '5'))
  const order = ['Plan the picnic', 'Saturday at the lake.', 'Bring a blanket too.', 'And the snacks?', 'Fruit is fine', 'Earlier stamp, sent last', 'Grapes and crackers.']
  expect(texts(await readBotTranscript(paths, 'g1'))).toEqual(order)
  expect((await readFile(join(dir, 'g1.jsonl'), 'utf8')).trim().split('\n').map(line => (JSON.parse(line) as BotTurn).text)).toEqual(order)
})

it('in a group room a reply that finishes late is stored above every row stored after its words showed, a member reply that landed first included', async () => {
  const { paths, dir } = await vault('shown-order-group')
  const row = (text: string, at: string, by?: string): BotTurn => ({ role: by ? 'assistant' : 'user', text, at: `2026-12-21T11:00:${at}.000Z`, ...(by ? { by: { id: by, name: by } } : {}) })
  await appendBotTurn(paths, 'room-g', row('Where should we eat on Friday?', '00'))
  await appendBotTurn(paths, 'room-g', row('Make it near the station', '03'))
  await appendBotTurn(paths, 'room-g', row('The noodle bar by exit 2.', '04', 'b'))
  await appendBotTurn(paths, 'room-g', row('Same time as last week works.', '04', 'c'))
  await appendBotTurn(paths, 'room-g', row('A booth for four is free at 7.', '01', 'a'))
  await appendBotTurn(paths, 'room-g', row('They also take walk-ins.', '02', 'd'))
  const order = ['Where should we eat on Friday?', 'A booth for four is free at 7.', 'They also take walk-ins.', 'Make it near the station', 'The noodle bar by exit 2.', 'Same time as last week works.']
  expect(texts(await readBotTranscript(paths, 'room-g'))).toEqual(order)
  expect((await readFile(join(dir, 'room-g.jsonl'), 'utf8')).trim().split('\n').map(line => (JSON.parse(line) as BotTurn).text)).toEqual(order)
  expect(new Set((await readBotTranscript(paths, 'room-g')).map(one => one.id)).size).toBe(order.length)
})
