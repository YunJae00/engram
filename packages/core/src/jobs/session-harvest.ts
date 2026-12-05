import { createHash } from 'node:crypto'
import { writeCapture } from '../capture.js'
import { extractJson } from '../engine/types.js'
import { renderSpan, type SessionTurn } from '../sessions.js'
import type { VaultPaths } from '../vault.js'
import { fitting, PAYLOAD_CHARS, sizeOf, withPrompt } from './prompts.js'
import type { JobSpec } from './runner.js'

interface HarvestedNote {
  title: string
  body: string
}

function spanDigest(turns: SessionTurn[]): string {
  const first = turns[0]
  const last = turns[turns.length - 1]
  return createHash('sha1')
    .update(`${turns.length}|${first?.at ?? ''}|${last?.at ?? ''}|${last?.text.slice(0, 200) ?? ''}`)
    .digest('hex')
    .slice(0, 12)
}

export const harvestSpan = (turns: SessionTurn[]): SessionTurn[] => fitting(turns, PAYLOAD_CHARS - 200, (turn) => sizeOf(renderSpan([turn])) + 1)

function alreadyKeptSection(kept: string[]): string {
  if (kept.length === 0) return ''
  return [
    '',
    '## Already kept from this conversation',
    ...kept.map((title) => `- ${title}`),
    '',
    '**Do not write any of the above again.** Not even reworded — that turns one conclusion into two notes, and the librarian will then ask the user which of them is right.',
    'Keep only what was **newly concluded in this stretch**. When nothing new concluded, an empty array is the correct answer.',
    'If something above turned out to be **wrong** in this stretch, keep only that as a correction note: prefix the title with "Correction: " and open the body with what was wrong and how.',
  ].join('\n')
}

export function buildJ11(
  paths: VaultPaths,
  agentsMd: string,
  project: string,
  turns: SessionTurn[],
  alreadyKept: string[] = [],
  onKept?: (title: string) => void,
): JobSpec {
  const span = harvestSpan(turns)
  return {
    kind: 'J11',
    modelHint: 'default',
    inputKey: `${project}:${spanDigest(span)}`,
    ...withPrompt(agentsMd, 'J11', { project, conversation: renderSpan(span) }, alreadyKeptSection(alreadyKept)),
    async apply(result) {
      const parsed = extractJson(result) as { notes?: HarvestedNote[] }
      if (!Array.isArray(parsed?.notes) || parsed.notes.some(note =>
        !note || typeof note.title !== 'string' || !note.title.trim() || typeof note.body !== 'string' || !note.body.trim()))
        throw new Error('Invalid session harvest response: expected a notes array with non-empty titles and bodies')
      const notes = parsed.notes
      if (notes.length === 0) return ['nothing worth keeping']
      const effects: string[] = []
      for (const note of notes) {
        const title = String(note?.title ?? '').trim()
        const body = String(note?.body ?? '').trim()
        if (!title || !body) continue
        const { file, duplicate } = await writeCapture(paths.inbox, `# ${title}\n\n${body}\n`, 'session', project)
        if (duplicate) continue
        onKept?.(title)
        effects.push(`harvested from session: ${title} → inbox/${file}`)
      }
      return effects.length > 0 ? effects : ['nothing worth keeping']
    },
  }
}
