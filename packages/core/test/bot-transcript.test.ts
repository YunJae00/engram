import { expect, it } from 'vitest'
import { appendFile, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readBotTranscript, type BotTurn } from '../src/bots.js'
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
