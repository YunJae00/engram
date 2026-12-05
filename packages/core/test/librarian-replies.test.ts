import { readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { listCards } from '../src/cards.js'
import { MockEngine } from '../src/engine/mock.js'
import { buildJ1, buildJ3, buildJ5, buildJ6, buildJ7 } from '../src/jobs/librarian.js'
import { JobRunner } from '../src/jobs/runner.js'
import { createNote, loadNotes, readNote } from '../src/notes.js'
import { initVault, type VaultPaths } from '../src/vault.js'
import { asNote, tmpVaultRoot } from './helpers.js'

const NOW = new Date('2026-10-04T00:00:00Z')
let paths: VaultPaths

beforeEach(async () => {
  paths = await initVault(await tmpVaultRoot('replies'), { git: false })
})

describe('a filing reply is read only through its schema', () => {
  it('a note reply in the schema files the note with its fields', async () => {
    await writeFile(join(paths.inbox, 'tea.md'), 'Order oolong for the studio before the 20th.')
    const job = buildJ1(paths, '', 'tea.md', 'Order oolong for the studio before the 20th.', NOW)
    await job.apply(asNote(JSON.stringify({ body: '# Oolong order', open_loop: true, due_at: '2026-10-20', triggers: ['tea order'] })))
    const [note] = await loadNotes(paths)
    expect(note!.front.open_loop).toBe(true)
    expect(note!.front.due_at).toBe('2026-10-20')
    expect(note!.front.triggers).toEqual(['tea order'])
  })

  it('a note reply missing a field fails the job, files nothing and leaves the capture in the inbox', async () => {
    await writeFile(join(paths.inbox, 'tea.md'), 'Order oolong.')
    const broken = JSON.stringify({ type: 'note', body: '# Oolong order' })
    const report = await new JobRunner(paths, [new MockEngine({ J1: broken }, { gapMs: 0 })], { retryDelayMs: 0 }).runAll([buildJ1(paths, '', 'tea.md', 'Order oolong.', NOW)])
    expect(report.failed).toHaveLength(1)
    expect(await loadNotes(paths)).toEqual([])
    expect(await readdir(paths.inbox)).toEqual(['tea.md'])
  })

  it('a card of the wrong kind, an unknown field or a missing alias list fails the job and raises no card', async () => {
    const a = await createNote(paths, { body: '# Studio kettle\n\nThe kettle holds 1.7 litres.' }, NOW)
    const b = await createNote(paths, { body: '# Studio kettle size\n\nThe same kettle holds 1.2 litres.' }, NOW)
    const card = { targets: [a.front.id, b.front.id], rationale: 'two volumes', proposed: '# Studio kettle\n\nIt holds 1.7 litres, measured.' }
    await expect(buildJ3(paths, '', [a], [a, b], NOW).apply(JSON.stringify({ cards: [{ ...card, cardType: 'merge' }] }))).rejects.toThrow(/schema/)
    await expect(buildJ5(paths, '', [a], NOW).apply(JSON.stringify({ cards: [{ ...card, cardType: 'stale', mood: 'sure' }] }))).rejects.toThrow(/schema/)
    await expect(buildJ7(paths, '', [[a, b]], NOW).apply(JSON.stringify({ cards: [{ ...card, cardType: 'merge' }] }))).rejects.toThrow(/schema/)
    expect(await listCards(paths)).toEqual([])
    expect((await readNote(paths, a.front.id)).front.status).toBe('current')
  })

  it('a date given as a number fails the dating job and leaves the note undated', async () => {
    const note = await createNote(paths, { body: '# Pottery fair\n\nWe went on 3 May 2026.' }, NOW)
    await expect(buildJ6(paths, '', [note], NOW).apply(JSON.stringify({ estimates: [{ id: note.front.id, happened_at: 20260503 }] }))).rejects.toThrow(/schema/)
    expect((await readNote(paths, note.front.id)).front.happened_at).toBeUndefined()
  })
})
