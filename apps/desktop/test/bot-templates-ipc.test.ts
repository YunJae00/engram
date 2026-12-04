import { expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { BUILTIN_TEMPLATES, initVault, loadBots, type Bot, type VaultPaths } from 'core'
import { assignCharacter, ORBS } from 'core/src/bot-character'
import { createFromTemplate } from '../src/main/bot-templates-ipc.js'

async function vault(): Promise<VaultPaths> {
  await mkdir(resolve('tmp'), { recursive: true })
  return initVault(await mkdtemp(resolve('tmp/bot-templates-ipc-')), { git: false })
}

const botsBytes = (p: VaultPaths) => readFile(join(p.cache, 'bots.json')).catch(() => null)

function spy() {
  const calls: Bot[] = []
  return { calls, fn: (b: Bot) => { calls.push(b) } }
}

async function rejectsClean(p: VaultPaths, run: (created: (b: Bot) => void) => Promise<unknown>, message?: RegExp) {
  const before = await botsBytes(p)
  const s = spy()
  if (message) await expect(run(s.fn)).rejects.toThrow(message)
  else await expect(run(s.fn)).rejects.toThrow()
  expect(await botsBytes(p)).toEqual(before)
  expect(s.calls).toEqual([])
}

it('createFromTemplate returns bot with template fields and its assigned character', async () => {
  const paths = await vault()
  await rejectsClean(paths, created => createFromTemplate(paths, 'nope', undefined, created), /no such template/)
  expect(await botsBytes(paths)).toBeNull()
  const s = spy()
  const bot = await createFromTemplate(paths, 'research', undefined, s.fn)
  expect(bot.id).toMatch(/^bot-/)
  expect(bot).toMatchObject({ name: '리서치', label: '자료 조사', templateId: 'research', purpose: BUILTIN_TEMPLATES[1]!.purpose })
  const assigned = assignCharacter(bot.id, undefined)
  expect(ORBS).toContain(assigned)
  expect(bot.avatar).toEqual({ character: assigned })
  expect((await loadBots(paths)).find(b => b.id === bot.id)).toEqual(bot)
  expect(s.calls).toEqual([bot])
  const mine = await createFromTemplate(paths, 'research', { name: '내 리서치' }, () => {})
  expect(mine.name).toBe('내 리서치')
  expect(mine.id).not.toBe(bot.id)
  await rejectsClean(paths, created => createFromTemplate(paths, 'nope', undefined, created), /no such template/)
  await rejectsClean(paths, created => createFromTemplate(paths, 3, undefined, created), /no such template/)
  await rejectsClean(paths, created => createFromTemplate(paths, 'research', { name: '   ' }, created))
  const [a, b] = await Promise.all([createFromTemplate(paths, 'schedule', undefined, () => {}), createFromTemplate(paths, 'schedule', undefined, () => {})])
  expect(a.id).not.toBe(b.id)
  const ids = (await loadBots(paths)).map(x => x.id)
  expect(ids).toContain(a.id)
  expect(ids).toContain(b.id)
})
