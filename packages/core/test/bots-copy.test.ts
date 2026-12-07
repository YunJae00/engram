import { copyFile, readFile, writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { addBotTask, BOTS_COPY, createBot, loadBots, loadBotsStrict, markBotTask, renameBot } from '../src/bots.js'
import { initVault } from '../src/vault.js'
import { copyRefused, tmpVaultRoot } from './helpers.js'

vi.mock('node:fs/promises', async real => { const fs = await real<typeof import('node:fs/promises')>(); return { ...fs, copyFile: vi.fn(fs.copyFile) } })

const OLD = JSON.stringify({ bots: [{ id: 'bot-1', name: '라온', purpose: '', createdAt: '2026-01-01T00:00:00.000Z', primary: true, tasks: [{ id: 'task-1', name: '빵', goal: '식빵 굽는 시간 알려줘', schedule: { days: [1], hour: 6, minute: 0 }, chat: 'bot-1', paused: true }] }], dismissed: [] }) + '\n'

it('the first write keeps the old bots file byte for byte beside it, a second write leaves that copy, and old records still read', async () => {
  const paths = await initVault(await tmpVaultRoot('bots-copy'), { git: false })
  await mkdir(paths.cache, { recursive: true })
  await writeFile(join(paths.cache, 'bots.json'), OLD)
  expect((await loadBots(paths))[0]!.tasks![0]).toMatchObject({ chat: 'bot-1', paused: true })
  await markBotTask(paths, 'bot-1', 'task-1', { since: '2026-12-06T00:00:00.000Z' })
  expect(await readFile(join(paths.cache, BOTS_COPY), 'utf8')).toBe(OLD)
  await renameBot(paths, 'bot-1', '라온이')
  expect(await readFile(join(paths.cache, BOTS_COPY), 'utf8')).toBe(OLD)
  expect((await loadBots(paths))[0]!.tasks![0]).toMatchObject({ since: '2026-12-06T00:00:00.000Z', chat: 'bot-1', paused: true })
})

it('when the copy cannot be made the write is refused and the bots file is unchanged', async () => {
  const paths = await initVault(await tmpVaultRoot('bots-copy-fails'), { git: false })
  await mkdir(paths.cache, { recursive: true })
  await writeFile(join(paths.cache, 'bots.json'), OLD)
  vi.mocked(copyFile).mockRejectedValueOnce(copyRefused())
  await expect(renameBot(paths, 'bot-1', '다른 이름')).rejects.toThrow()
  expect(await readFile(join(paths.cache, 'bots.json'), 'utf8')).toBe(OLD)
})

it('a new task carries when it was kept; the strict read refuses half a file and reads a missing one as empty', async () => {
  const paths = await initVault(await tmpVaultRoot('bots-strict'), { git: false })
  expect(await loadBotsStrict(paths)).toEqual([])
  const bot = await createBot(paths, { name: '라온' })
  const task = await addBotTask(paths, bot.id, { name: '재고', goal: '목요일 재고 세기', schedule: { days: [4], hour: 10, minute: 0 } }, new Date('2026-12-03T01:00:00.000Z'))
  expect(task.since).toBe('2026-12-03T00:59:59.999Z')
  const whole = await readFile(join(paths.cache, 'bots.json'), 'utf8')
  await writeFile(join(paths.cache, 'bots.json'), whole.slice(0, 40))
  await expect(loadBotsStrict(paths)).rejects.toThrow('could not be read')
  expect(await loadBots(paths)).toEqual([])
})
