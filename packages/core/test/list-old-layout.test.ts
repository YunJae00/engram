import { expect, it } from 'vitest'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { initVault } from '../src/vault.js'
import { createBot, loadBots, updateBot } from '../src/bots.js'
import { listRows } from '../src/list-rows.js'
import { tmpVaultRoot } from './helpers.js'

it('lists every bot of an old store once, whatever its saved folders, pins or hidden flags, and leaves the old layout file as it was', async () => {
  const paths = await initVault(await tmpVaultRoot('list-old-layout'), { git: false })
  const lead = await createBot(paths, { name: '지우' })
  const filed = await createBot(paths, { name: '서연' }), pinned = await createBot(paths, { name: '도윤' }), tucked = await createBot(paths, { name: '하린' })
  await updateBot(paths, tucked.id, { hidden: true })
  const layout = JSON.stringify({
    chat: { folders: [{ id: 'work', name: 'Work', collapsed: true }], items: [{ id: filed.id, folder: 'work' }, { id: pinned.id, folder: null, pinned: true }, { id: filed.id, folder: null }, { id: 'gone', folder: 'work' }] },
    routine: { folders: [], items: [] },
  })
  const file = join(paths.cache, 'sidebar-layout.json')
  await writeFile(file, layout)
  const bots = await loadBots(paths)
  const rows = listRows({ bots: bots.map(bot => ({ ...bot, turns: [] })), friends: [], circle: [], working: [], seen: {}, since: new Date().toISOString() })
  expect(rows.people).toHaveLength(1)
  expect(rows.people[0]!.rows.map(row => row.room)).toEqual([lead.id, filed.id, pinned.id, tucked.id])
  expect(await readFile(file, 'utf8')).toBe(layout)
})
