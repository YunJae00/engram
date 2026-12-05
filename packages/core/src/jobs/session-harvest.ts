import { createHash } from 'node:crypto'
import { writeCapture } from '../capture.js'
import { renderSpan, type SessionTurn } from '../sessions.js'
import type { VaultPaths } from '../vault.js'
import { fitting, PAYLOAD_CHARS, sizeOf, withPrompt } from './prompts.js'
import type { JobSpec } from './runner.js'
import { readReply } from './schemas.js'

interface HarvestedNote {
  title: string
  body: string
  corrects: boolean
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

const KEPT_TITLES = 40

function alreadyKeptSection(kept: string[]): string {
  if (kept.length === 0) return ''
  return [
    '\n\nAlready kept from this conversation:',
    ...kept.slice(-KEPT_TITLES).map((title) => `- ${title.slice(0, 120)}`),
    'Give only what this stretch newly concluded. When this stretch shows that a kept item was wrong, give one note that says what was wrong and how, with corrects set to true.',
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
      const notes = readReply<{ notes: HarvestedNote[] }>('J11', result).notes
      if (notes.some((note) => !note.title.trim() || !note.body.trim()))
        throw new Error('Invalid session harvest response: expected a notes array with non-empty titles and bodies')
      if (notes.length === 0) return ['nothing worth keeping']
      const effects: string[] = []
      for (const note of notes) {
        const title = note.title.trim()
        const { file, duplicate } = await writeCapture(paths.inbox, `# ${title}\n\n${note.body.trim()}\n`, 'session', project)
        if (duplicate) continue
        onKept?.(title)
        effects.push(`${note.corrects ? 'correction' : 'harvested'} from session: ${title} → inbox/${file}`)
      }
      return effects.length > 0 ? effects : ['nothing worth keeping']
    },
  }
}
