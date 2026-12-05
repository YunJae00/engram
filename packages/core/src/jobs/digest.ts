import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { freshnessOf } from '../freshness.js'
import type { Note } from '../schema.js'
import { noteTitle } from '../schema.js'
import type { VaultPaths } from '../vault.js'
import { renderView, VIEW_LINES, type ViewLines } from './librarian.js'
import { withPrompt } from './prompts.js'
import type { JobSpec } from './runner.js'
import { readReply } from './schemas.js'

const digestHash = (text: string) => createHash('sha1').update(text).digest('hex').slice(0, 12)

const WEEK_MS = 7 * 86_400_000
const RECENT_CAP = 30
const COOLING_CAP = 10
const ORPHAN_CAP = 10

function summary(n: Note) {
  return { id: n.front.id, title: noteTitle(n), type: n.front.type, excerpt: n.body.slice(0, 160) }
}

export function digestInput(notes: Note[], now: Date) {
  const current = notes.filter((n) => n.front.status === 'current')
  const weekAgo = now.getTime() - WEEK_MS
  const recent = current
    .filter((n) => n.front.type !== 'hub' && Date.parse(n.front.updated) > weekAgo)
    .sort((a, b) => Date.parse(b.front.updated) - Date.parse(a.front.updated))
    .slice(0, RECENT_CAP)

  const cooling = current
    .filter((n) => freshnessOf(n, now) !== 'fresh')
    .sort((a, b) => (a.front.verified_until ?? '').localeCompare(b.front.verified_until ?? ''))
    .slice(0, COOLING_CAP)
    .map((n) => ({ ...summary(n), verified_until: n.front.verified_until }))

  const linked = new Set<string>()
  for (const n of current) {
    for (const rel of n.front.derived_from) {
      linked.add(n.front.id)
      linked.add(rel)
    }
  }
  const orphans = current
    .filter((n) => n.front.type !== 'hub' && !linked.has(n.front.id))
    .sort((a, b) => Date.parse(b.front.updated) - Date.parse(a.front.updated))
    .slice(0, ORPHAN_CAP)
    .map(summary)

  const hubs = current.filter((n) => n.front.type === 'hub').map((n) => noteTitle(n))
  return { week_of: now.toISOString().slice(0, 10), recent: recent.map(summary), cooling, orphans, hubs }
}

export function buildJ10(paths: VaultPaths, agentsMd: string, input: ReturnType<typeof digestInput>, now: Date, lines: ViewLines = VIEW_LINES): JobSpec {
  const date = now.toISOString().slice(0, 10)
  return {
    kind: 'J10',
    modelHint: 'default',
    inputKey: `${date}:${digestHash(JSON.stringify(input))}`,
    ...withPrompt(agentsMd, 'J10', input),
    async apply(result) {
      const digest = readReply<{ written: boolean; accumulated: string[]; cooling: { title: string; why: string }[]; orphans: { title: string; where: string }[] }>('J10', result)
      if (!digest.written) throw new Error('J10: the engine could not write the digest')
      const body = renderView([
        [lines.accumulated, digest.accumulated.map((line) => `- ${line}`)],
        [lines.cooling, digest.cooling.map((one) => `- **${one.title}** — ${one.why}`)],
        [lines.orphans, digest.orphans.map((one) => `- **${one.title}** — ${one.where}`)],
      ], lines.nothing, [`# ${lines.digest}`])
      await writeFile(join(paths.views, `digest-${date}.md`), body + '\n')
      return [`weekly digest written: _views/digest-${date}.md`]
    },
  }
}
