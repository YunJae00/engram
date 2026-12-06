import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createBot, readBotTranscript } from '../src/bots.js'
import { conversation, historyFor } from '../src/agent-history.js'
import { initVault } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'

const FIXTURE = join(import.meta.dirname, 'fixtures', 'transcript-before-step5.jsonl')

describe('a transcript stored before step 5', () => {
  it('reads every stored row with exactly its stored fields and the model sees the bullets as text', async () => {
    const paths = await initVault(await tmpVaultRoot('before-step5'), { git: false })
    const bot = await createBot(paths, { name: '다온' })
    const raw = await readFile(FIXTURE, 'utf8')
    await mkdir(join(paths.cache, 'bot-chats'), { recursive: true })
    await writeFile(join(paths.cache, 'bot-chats', `${bot.id}.jsonl`), raw)
    const turns = await readBotTranscript(paths, bot.id)
    expect(turns).toEqual(raw.trim().split('\n').map(line => JSON.parse(line)))
    const shown = conversation(historyFor(turns.filter(turn => !turn.progress && !turn.error), bot.id)).join('\n')
    expect(shown).toContain('You: 어느 지점 일정이 먼저 필요하세요?\n\n- 성수점\n- 연남점')
    expect(shown).not.toContain('```replies')
    expect(await readFile(join(paths.cache, 'bot-chats', `${bot.id}.jsonl`), 'utf8')).toBe(raw)
  })
})
