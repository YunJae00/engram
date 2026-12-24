import { describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { appendBotTurn, createBot, initVault, loadBots } from 'core'
import { pillBounds, quickPrimary } from '../src/main/quick-bot.js'

async function twoBots() {
  await mkdir(resolve('tmp'), { recursive: true })
  const paths = await initVault(await mkdtemp(resolve('tmp/quick-primary-')), { git: false })
  const a = await createBot(paths, { name: 'Openus' })
  await createBot(paths, { name: 'Other' })
  return { paths, a, file: join(paths.cache, 'bots.json') }
}

describe('voice pill placement', () => {
  it('opens at the top centre of the work area', () => {
    expect(pillBounds({ x: 0, y: 25, width: 1920, height: 1055 })).toEqual({ x: 750, y: 37, width: 420, height: 96 })
  })
  it('stays on the pointer monitor, including negative coordinates', () => {
    expect(pillBounds({ x: -1920, y: 0, width: 1920, height: 1040 })).toEqual({ x: -1170, y: 12, width: 420, height: 96 })
  })
  it('fits smaller displays', () => {
    expect(pillBounds({ x: 0, y: 0, width: 400, height: 100 })).toEqual({ x: 12, y: 12, width: 376, height: 76 })
  })
})

describe('quick Bot primary', () => {
  it('a pill request goes to the primary channel and creates no bot', async () => {
    const { paths, a, file } = await twoBots()
    await appendBotTurn(paths, a.id, { role: 'user', text: 'hi', at: '2026-01-01T00:00:00Z' })
    await appendBotTurn(paths, a.id, { role: 'assistant', text: 'hello', at: '2026-01-01T00:00:01Z' })
    await appendBotTurn(paths, a.id, { role: 'assistant', text: 'working', at: '2026-01-01T00:00:02Z', progress: true })
    const before = await readFile(file)
    const r = await quickPrimary(paths)
    expect(r.bot.id).toBe(a.id)
    expect(r.channel).toBe(`bot-${a.id}`)
    expect(r.history.map(({ role, text, at }) => ({ role, text, at }))).toEqual([
      { role: 'user', text: 'hi', at: '2026-01-01T00:00:00Z' },
      { role: 'assistant', text: 'hello', at: '2026-01-01T00:00:01Z' },
    ])
    expect(await loadBots(paths)).toHaveLength(2)
    expect((await readFile(file)).equals(before)).toBe(true)
  })
  it('the pill takes a busy primary without refusing, and refuses a missing primary without writing', async () => {
    const { paths, a, file } = await twoBots()
    const before = await readFile(file)
    await expect(quickPrimary(paths)).resolves.toMatchObject({ bot: { id: a.id }, channel: `bot-${a.id}` })
    expect((await readFile(file)).equals(before)).toBe(true)
    const stored = JSON.parse(before.toString('utf8'))
    for (const bot of stored.bots) delete bot.primary
    await writeFile(file, JSON.stringify(stored))
    const unmarked = await readFile(file)
    await expect(quickPrimary(paths)).rejects.toThrow(/^No primary bot to send to\. Make one bot primary first\.$/)
    expect((await readFile(file)).equals(unmarked)).toBe(true)
  })
})
