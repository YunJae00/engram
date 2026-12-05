import { approveCard, holdCard, listCards, rejectCard, type Card } from '../cards.js'
import { extractJson } from '../engine/types.js'
import { readNote } from '../notes.js'
import type { Note } from '../schema.js'
import type { VaultPaths } from '../vault.js'
import { withPrompt } from './prompts.js'
import type { JobSpec } from './runner.js'

function isMachineWritten(note: Note): boolean {
  return note.front.origin === 'session'
}

const RESOLVABLE = new Set(['conflict', 'merge', 'supersede'])

interface ResolvableCard {
  card: Card
  notes: Note[]
}

export async function resolvableCards(paths: VaultPaths): Promise<ResolvableCard[]> {
  const out: ResolvableCard[] = []
  for (const card of await listCards(paths, 'proposed')) {
    if (!RESOLVABLE.has(card.cardType)) continue
    if (card.held) continue
    if (card.targets.length < 2) continue
    const notes: Note[] = []
    for (const id of card.targets) {
      const note = await readNote(paths, id).catch(() => null)
      if (!note) break
      notes.push(note)
    }
    if (notes.length !== card.targets.length) continue
    out.push({ card, notes })
  }
  return out
}

interface Verdict {
  verdict?: string
  winner?: string
  reason?: string
}

export function buildJ12(
  paths: VaultPaths,
  agentsMd: string,
  entry: ResolvableCard,
  now: Date,
): JobSpec {
  const { card, notes } = entry
  return {
    kind: 'J12',
    modelHint: 'default',
    inputKey: card.id,
    ...withPrompt(agentsMd, 'J12', {
      question: { type: card.cardType, rationale: card.rationale },
      notes: notes.map((n) => ({ id: n.front.id, created: n.front.created, body: n.body.slice(0, 2400) })),
    }),
    apply: async (result) => {
      let parsed: Verdict
      try {
        parsed = extractJson(result) as Verdict
      } catch {
        await holdCard(paths, card.id, 'verdict could not be read')
        return [`held quietly: ${card.id} (verdict could not be read)`]
      }
      if (parsed.verdict === 'keep-both') {
        if (card.cardType === 'conflict') await approveCard(paths, card.id, { choice: 'both', actor: 'librarian' }, now)
        else await rejectCard(paths, card.id, `not a contradiction — both kept: ${parsed.reason ?? ''}`, now, 'librarian')
        return [`not a contradiction: ${card.id} — both kept (${parsed.reason ?? ''})`]
      }
      if (parsed.verdict !== 'resolve') {
        await holdCard(paths, card.id, parsed.reason ?? 'undecidable')
        return [`held quietly: ${card.id} (${parsed.reason ?? 'undecidable'})`]
      }
      const winner = notes.find((n) => n.front.id === parsed.winner)
      if (!winner) {
        await holdCard(paths, card.id, 'winner id is not one of the targets')
        return [`held quietly: ${card.id} (winner id is not one of the targets)`]
      }
      const losers = notes.filter((n) => n.front.id !== winner.front.id)
      if (losers.some((n) => !isMachineWritten(n))) {
        if (card.cardType === 'conflict') await approveCard(paths, card.id, { choice: 'both', actor: 'librarian' }, now)
        else await rejectCard(paths, card.id, `user-written note protected — both kept: ${parsed.reason ?? ''}`, now, 'librarian')
        return [`user note protected: ${card.id} — both kept instead of resolving (${parsed.reason ?? ''})`]
      }
      if (card.cardType === 'conflict') {
        await approveCard(paths, card.id, { choice: winner.front.id === notes[0]?.front.id ? 'A' : 'B', actor: 'librarian' }, now)
      } else {
        await approveCard(paths, card.id, { actor: 'librarian' }, now)
      }
      return [
        `auto-settled: ${card.id} [${card.cardType}] → kept ${winner.front.id}, retired ${losers.map((n) => n.front.id).join(', ')} (${parsed.reason ?? ''})`,
      ]
    },
  }
}
