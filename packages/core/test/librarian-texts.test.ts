import { describe, expect, it } from 'vitest'
import { buildJ1, buildJ2, buildJ3, buildJ4, buildJ5, buildJ6, buildJ7, buildJ8 } from '../src/jobs/librarian.js'
import { buildJ9 } from '../src/jobs/hub.js'
import { buildJ10, digestInput } from '../src/jobs/digest.js'
import { buildJ11 } from '../src/jobs/session-harvest.js'
import { buildJ12 } from '../src/jobs/resolve.js'
import { buildJ13 } from '../src/jobs/closure.js'
import { buildJobPrompt } from '../src/jobs/prompts.js'
import type { Note } from '../src/schema.js'
import type { VaultPaths } from '../src/vault.js'

const PATHS = {} as VaultPaths
const NOW = new Date('2026-12-03T00:00:00Z')
const card = (id: string): Note => ({ front: { id, type: 'note', status: 'current', supersedes: [], derived_from: [], decay: 'slow', timeline: 'inferred', created: '2026-12-01T00:00:00.000Z', updated: '2026-12-01T00:00:00.000Z' }, body: `# heading ${id}\nline ${id}` })

async function jobs() {
  const a = card('n-a'), b = card('n-b')
  return {
    J1: buildJ1(PATHS, '', 'f.md', 'c', NOW),
    J2: await buildJ2(PATHS, '', a, [b], NOW),
    J3: buildJ3(PATHS, '', [a], [b], NOW),
    J4: buildJ4(PATHS, '', [a], [b], NOW),
    J5: buildJ5(PATHS, '', [a], NOW),
    J6: buildJ6(PATHS, '', [a], NOW),
    J7: buildJ7(PATHS, '', [[a, b]], NOW),
    J8: buildJ8(PATHS, '', { loops: [], upcoming: [], cards: [] }, NOW),
    J9: buildJ9(PATHS, '', [a, b], null, NOW),
    J10: buildJ10(PATHS, '', digestInput([a], NOW), NOW),
    J11: buildJ11(PATHS, '', 'p', []),
    J12: buildJ12(PATHS, '', { card: { id: 'c-1', cardType: 'conflict', targets: ['n-a', 'n-b'], rationale: '', proposed: '', status: 'proposed', created: '' }, notes: [a, b] }, NOW),
    J13: buildJ13(PATHS, '', { loops: [a], conclusions: [b] }, NOW),
  }
}

const SIZES = { J1: 1531, J2: 269, J3: 921, J4: 386, J5: 168, J6: 161, J7: 752, J8: 3320, J9: 800, J10: 880, J11: 1845, J12: 2241, J13: 1000 }

describe('the texts a filing model reads', () => {
  it('each job text is at its measured size, and all of them together', async () => {
    const sizes = Object.fromEntries(Object.entries(await jobs()).map(([kind, job]) => [kind, job.instruction.length]))
    expect(sizes).toEqual(SIZES)
    expect(Object.values(sizes).reduce((sum, size) => sum + size, 0)).toBe(14274)
  })

  it('the frame around one job with no rules and an empty payload is at its measured size', () => {
    expect(buildJobPrompt('', 'J2', '', {}).length).toBe(948)
  })

  it('the kept-titles suffix of a session harvest is at its measured size for one title', () => {
    expect(buildJ11(PATHS, '', 'p', [], ['T']).instruction.length - buildJ11(PATHS, '', 'p', []).instruction.length).toBe(518)
  })
})
