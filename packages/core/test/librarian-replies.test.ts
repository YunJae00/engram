import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { createCard, listCards } from '../src/cards.js'
import { MockEngine } from '../src/engine/mock.js'
import type { Engine } from '../src/engine/types.js'
import { buildJ1, buildJ3, buildJ4, buildJ5, buildJ6, buildJ7 } from '../src/jobs/librarian.js'
import { buildJ13 } from '../src/jobs/closure.js'
import { buildJ12, resolvableCards } from '../src/jobs/resolve.js'
import { JobRunner } from '../src/jobs/runner.js'
import { buildJ11 } from '../src/jobs/session-harvest.js'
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

describe('the settling, closing and harvest replies are read through their schemas too', () => {
  it('a harvested correction is marked by its corrects field, with the title as the model wrote it', async () => {
    const job = buildJ11(paths, '', 'workbench', [{ role: 'user', text: 'the glaze fires at 1240, not 1260', at: '2026-10-03T10:00:00Z' }], ['Glaze fires at 1260'])
    const effects = await job.apply(JSON.stringify({ notes: [{ title: 'Glaze firing temperature', body: 'It is 1240; the kept 1260 was a misread label.', corrects: true }] }))
    expect(effects[0]).toMatch(/^correction from session: Glaze firing temperature → inbox\//)
    const [file] = await readdir(paths.inbox)
    expect(await readFile(join(paths.inbox, file!), 'utf8')).toContain('# Glaze firing temperature\n')
  })

  it('a verdict outside its three choices fails the settling job and leaves the card as it was', async () => {
    const a = await createNote(paths, { body: '# Bench height\n\nThe bench is 90 cm.', origin: 'session' }, NOW)
    const b = await createNote(paths, { body: '# Bench height again\n\nThe bench is 85 cm.', origin: 'session' }, NOW)
    await createCard(paths, { cardType: 'conflict', targets: [a.front.id, b.front.id], rationale: 'two heights', proposed: '' }, NOW)
    const [entry] = await resolvableCards(paths)
    await expect(buildJ12(paths, '', entry!, NOW).apply(JSON.stringify({ verdict: 'maybe', winner: null, reason: 'unsure' }))).rejects.toThrow(/schema/)
    const [card] = await listCards(paths)
    expect(card!.status).toBe('proposed')
    expect(card!.held).toBeUndefined()
  })

  it('a closure missing its reason fails the closing job and closes nothing', async () => {
    const loop = await createNote(paths, { body: '# Return the drill\n\nGive the drill back to the neighbour.', open_loop: true, origin: 'session' }, NOW)
    const done = await createNote(paths, { body: '# Drill returned\n\nThe drill went back on Sunday.', origin: 'session' }, new Date('2026-10-05T00:00:00Z'))
    await expect(buildJ13(paths, '', { loops: [loop], conclusions: [done] }, NOW).apply(JSON.stringify({ closures: [{ loop: loop.front.id, closed_by: done.front.id }] }))).rejects.toThrow(/schema/)
    expect((await readNote(paths, loop.front.id)).front.open_loop).toBe(true)
  })
})

describe('a note field that does not apply', () => {
  it('comes back null and is left off the note, triggers included', async () => {
    await writeFile(join(paths.inbox, 'shelf.md'), 'The hall shelf holds the spare bulbs.')
    const job = buildJ1(paths, '', 'shelf.md', 'The hall shelf holds the spare bulbs.', NOW)
    await job.apply(asNote(JSON.stringify({ body: '# Spare bulbs', type: 'fact', decay: 'evergreen', triggers: null })))
    const [note] = await loadNotes(paths)
    expect(note!.front.triggers).toBeUndefined()
    expect(note!.front.due_at).toBeUndefined()
    expect(note!.front.open_loop).toBeUndefined()
  })
})

describe('the replacement card names only what it retires', () => {
  it('the engine receives a supersede schema whose targets say they are the old notes, and a card on the old note alone is raised', async () => {
    const before = await createNote(paths, { body: '# Choir rehearsal room\n\nRehearsals are in room 4.' }, NOW)
    const after = await createNote(paths, { body: '# Choir rehearsal room moved\n\nFrom November rehearsals are in the chapel.' }, new Date('2026-10-05T00:00:00Z'))
    const seen: unknown[] = []
    const engine = {
      id: 'mock',
      detect: async () => ({ installed: true, loggedIn: true }),
      run: async function* (job: { jsonSchema?: unknown }) {
        seen.push(job.jsonSchema)
        yield { type: 'result', text: JSON.stringify({ cards: [{ cardType: 'supersede', targets: [before.front.id], rationale: 'moved to the chapel', proposed: '# Choir rehearsal room\n\nFrom November rehearsals are in the chapel.' }] }) }
      },
    } as unknown as Engine
    const report = await new JobRunner(paths, [engine], { retryDelayMs: 0 }).runAll([buildJ4(paths, '', [after], [before, after], NOW, [before])])
    expect(report.failed).toEqual([])
    const targets = (seen[0] as { properties: { cards: { items: { properties: { targets: { description?: string } } } } } }).properties.cards.items.properties.targets
    expect(targets.description).toMatch(/old notes the replacement retires/)
    expect((await listCards(paths)).map((card) => card.targets)).toEqual([[before.front.id]])
  })
})
