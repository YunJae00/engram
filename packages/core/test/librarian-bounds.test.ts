import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Engine } from '../src/engine/types.js'
import { buildJ3, buildJ6, changedParts, datingParts } from '../src/jobs/librarian.js'
import { jobKindOf, PAYLOAD_CHARS } from '../src/jobs/prompts.js'
import { buildJ11, harvestSpan } from '../src/jobs/session-harvest.js'
import { processCapture } from '../src/jobs/sweep.js'
import { loadNotes } from '../src/notes.js'
import type { Note } from '../src/schema.js'
import { initVault, type VaultPaths } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'
import { inside } from './outside-text.js'

const NOW = new Date('2026-09-09T00:00:00Z')
const PATHS = {} as VaultPaths
const payload = (prompt: string) => inside(prompt, 'notes to file')!
const shelf = (count: number): Note[] => Array.from({ length: count }, (_, at) => ({
  front: { id: `n-shelf-${String(at).padStart(3, '0')}`, type: 'note', status: 'current', supersedes: [], derived_from: [], decay: 'slow', timeline: 'inferred', created: '2026-09-01T00:00:00.000Z', updated: '2026-09-01T00:00:00.000Z' },
  body: `# Shelf label ${at}\n${'Glass jars of dried beans, sorted by colour. '.repeat(20)}`,
}))

describe('what one filing call may carry', () => {
  it('a dating list past the bound stops before the item that does not fit, and that item opens the next part', () => {
    const notes = shelf(90)
    const job = buildJ6(PATHS, '', notes, NOW)
    const sent = JSON.parse(payload(job.prompt)).notes as { id: string }[]
    expect(payload(job.prompt).length).toBeLessThanOrEqual(PAYLOAD_CHARS)
    expect(sent.length).toBeLessThan(90)
    const parts = datingParts(notes)
    expect(parts[0]!.map((n) => n.front.id)).toEqual(sent.map((n) => n.id))
    expect(parts[1]![0]!.front.id).toBe(notes[sent.length]!.front.id)
    expect(parts.flat()).toEqual(notes)
  })

  it('a changed list past the bound keeps the pair check under it and leaves the rest to the next part', () => {
    const notes = shelf(120)
    const job = buildJ3(PATHS, '', notes, notes, NOW, notes.slice(0, 60))
    expect(payload(job.prompt).length).toBeLessThanOrEqual(PAYLOAD_CHARS)
    expect(changedParts(notes).flat()).toEqual(notes)
    expect(changedParts(notes).length).toBeGreaterThan(1)
  })

  it('a work-session stretch past the bound is cut at a turn, never inside one', () => {
    const turns = Array.from({ length: 40 }, (_, at) => ({ role: at % 2 ? 'assistant' as const : 'user' as const, text: `step ${at} `.repeat(200), at: `2026-09-0${1 + (at % 8)}T10:00:00Z` }))
    const span = harvestSpan(turns)
    expect(span.length).toBeLessThan(40)
    expect(span).toEqual(turns.slice(0, span.length))
    expect(payload(buildJ11(PATHS, '', 'workbench', turns).prompt).length).toBeLessThanOrEqual(PAYLOAD_CHARS)
  })

  it('a capture past the bound is filed as written with no model call', async () => {
    const paths = await initVault(await tmpVaultRoot('bounds-capture'), { git: false })
    const text = `# Allotment diary\n\n${'Watered the courgettes and tied up the beans. '.repeat(800)}`
    await writeFile(join(paths.inbox, 'diary.md'), text)
    const asked: string[] = []
    const engine = { id: 'mock', detect: async () => ({ installed: true, loggedIn: true }), run: async function* (job: { prompt: string }) { asked.push(job.prompt); yield { type: 'result', text: '{}' } } } as unknown as Engine
    await processCapture(paths, [engine], { now: () => NOW })
    expect(asked.length).toBeGreaterThan(0)
    expect(asked.map(jobKindOf)).not.toContain('J1')
    const [note] = await loadNotes(paths)
    expect(note!.body.trim()).toBe(text.trim())
    expect(await readFile(join(paths.sources, 'diary.md'), 'utf8')).toBe(text)
  })
})
