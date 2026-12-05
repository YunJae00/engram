import { beforeAll, describe, expect, it } from 'vitest'
import { createNote, readNote, recordRecall } from '../src/notes.js'
import { initVault, type VaultPaths } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'

const NOW = new Date('2026-07-20T09:00:00Z')
let paths: VaultPaths

beforeAll(async () => {
  paths = await initVault(await tmpVaultRoot('recall'), { git: false })
})

describe('recordRecall (last_recalled)', () => {
  it('stamps last_recalled and leaves updated untouched', async () => {
    const note = await createNote(paths, { body: '# PG 결정\n\n수수료 때문에 A사로.' }, NOW)
    const at = new Date('2026-07-20T12:00:00Z')
    expect(await recordRecall(paths, note.front.id, at)).toBe(true)
    const reread = await readNote(paths, note.front.id)
    expect(reread.front.last_recalled).toBe(at.toISOString())
    expect(reread.front.updated).toBe(note.front.updated)
  })

  it('throttles: a recall within the hour is a no-op', async () => {
    const note = await createNote(paths, { body: '# 백업 정책' }, NOW)
    const first = new Date('2026-07-20T12:00:00Z')
    await recordRecall(paths, note.front.id, first)
    expect(await recordRecall(paths, note.front.id, new Date('2026-07-20T12:30:00Z'))).toBe(false)
    const reread = await readNote(paths, note.front.id)
    expect(reread.front.last_recalled).toBe(first.toISOString())
    const later = new Date('2026-07-20T13:30:00Z')
    expect(await recordRecall(paths, note.front.id, later)).toBe(true)
    expect((await readNote(paths, note.front.id)).front.last_recalled).toBe(later.toISOString())
  })
})
