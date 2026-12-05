import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { createCard, listCards, rejectCard, type CardType } from '../src/cards.js'
import { buildJ3, buildJ4, buildJ7 } from '../src/jobs/librarian.js'
import { createNote, loadNotes } from '../src/notes.js'
import { initVault, type VaultPaths } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'

const NOW = new Date('2026-08-02T00:00:00Z')
const LATER = new Date('2026-08-02T03:00:00Z')
let paths: VaultPaths

beforeEach(async () => {
  paths = await initVault(await tmpVaultRoot('turned-down'), { git: false })
})

const reply = (cardType: CardType, targets: string[], proposed: string) => JSON.stringify({ cards: [{ cardType, targets, rationale: 'asked once more in other words', proposed }] })

async function dropRuleFileHistory(): Promise<void> {
  const file = join(paths.workspace, 'AGENTS.md')
  const text = await readFile(file, 'utf8')
  await writeFile(file, text.slice(0, text.indexOf('## Counterexamples')))
}

describe('a proposal the person turned down', () => {
  for (const [cardType, build] of [['conflict', buildJ3], ['supersede', buildJ4], ['merge', buildJ7]] as const) {
    it(`does not come back as a ${cardType} card on unchanged notes, with no record of it in the rule file`, async () => {
      const kettle = await createNote(paths, { body: '# Kettle descaling\n\nDescale the office kettle every second Monday.' }, NOW)
      const filter = await createNote(paths, { body: '# Kettle descaling plan\n\nDescale the office kettle on the first of each month.' }, NOW)
      const targets = [kettle.front.id, filter.front.id]
      const first = await createCard(paths, { cardType, targets, rationale: 'first ask', proposed: '# Kettle descaling\n\nOnce a month, on the first.', job: 'J3' }, NOW)
      await rejectCard(paths, first.id, 'both schedules are fine', LATER)
      await dropRuleFileHistory()
      const corpus = await loadNotes(paths)
      const job = cardType === 'merge' ? buildJ7(paths, '', [corpus], new Date(LATER.getTime() + 60_000)) : build(paths, '', corpus, corpus, new Date(LATER.getTime() + 60_000))
      const effects = await job.apply(reply(cardType, targets, '# Kettle care\n\nDescale it monthly, reworded this time.'))
      expect(effects.join()).toMatch(/already answered/)
      expect((await listCards(paths, 'proposed')).length).toBe(0)
    })
  }
})
