import { createHash } from 'node:crypto'
import { createNote, readNote, writeNote } from '../notes.js'
import type { SemanticEdge } from '../neighbors.js'
import type { Note } from '../schema.js'
import { noteTitle } from '../schema.js'
import type { VaultPaths } from '../vault.js'
import { topicComponents } from './graph.js'
import { mergeBySubject, type SubjectKnowledge } from './subject.js'
import { VIEW_LINES, type ViewLines } from './librarian.js'
import { withPrompt } from './prompts.js'
import type { JobSpec } from './runner.js'
import { readReply } from './schemas.js'

const digest = (text: string) => createHash('sha1').update(text).digest('hex').slice(0, 12)

const HUB_MIN_NOTES = 4
const HUB_MAX_MEMBERS = 12

interface Topic {
  members: Note[]
  subject: string | null
}

export function linkComponents(notes: Note[], known: SubjectKnowledge = {}, fabric: SemanticEdge[] = []): Topic[] {
  const eligible = notes.filter((n) => n.front.status === 'current' && n.front.type !== 'hub')
  const byId = new Map(eligible.map((n) => [n.front.id, n]))
  const adjacent = new Map<string, Set<string>>()
  const link = (a: string, b: string) => {
    if (!byId.has(a) || !byId.has(b)) return
    if (!adjacent.has(a)) adjacent.set(a, new Set())
    if (!adjacent.has(b)) adjacent.set(b, new Set())
    adjacent.get(a)!.add(b)
    adjacent.get(b)!.add(a)
  }
  for (const note of eligible) {
    for (const rel of note.front.derived_from) link(note.front.id, rel)
  }
  for (const edge of fabric) link(edge.a, edge.b)
  return mergeBySubject(topicComponents(adjacent), (id) => noteTitle(byId.get(id)!), adjacent, known)
    .filter((topic) => topic.ids.length >= HUB_MIN_NOTES)
    .map((topic) => ({ members: topic.ids.map((id) => byId.get(id)!), subject: topic.subject }))
}

export function matchHub(hubs: Note[], members: Note[], taken: ReadonlySet<string> = new Set()): Note | null {
  const ids = new Set(members.map((n) => n.front.id))
  let best: Note | null = null
  let bestOverlap = 1
  for (const hub of hubs) {
    if (taken.has(hub.front.id)) continue
    const overlap = hub.front.derived_from.filter((id) => ids.has(id)).length
    if (overlap > bestOverlap) {
      best = hub
      bestOverlap = overlap
    }
  }
  return best
}

function hubCoversTopic(hub: Note | null, memberIds: readonly string[]): boolean {
  if (!hub || hub.front.derived_from.length !== memberIds.length) return false
  const ids = new Set(memberIds)
  return hub.front.derived_from.every((id) => ids.has(id))
}

export function buildJ9(
  paths: VaultPaths,
  agentsMd: string,
  members: Note[],
  existingHub: Note | null,
  now: Date,
  subject: string | null = null,
  lines: ViewLines = VIEW_LINES,
): JobSpec {
  const recent = [...members]
    .sort((a, b) => Date.parse(b.front.updated) - Date.parse(a.front.updated))
    .slice(0, HUB_MAX_MEMBERS)
  const memberIds = members.map((n) => n.front.id).sort()
  const sameTopic = hubCoversTopic(existingHub, memberIds)
  const inputKey = digest(`${memberIds.join(',')}|${members.map((n) => n.front.updated).sort().join(',')}`)
  return {
    kind: 'J9',
    modelHint: 'default',
    inputKey,
    ...withPrompt(agentsMd, 'J9', {
      notes: recent.map((n) => ({ id: n.front.id, title: noteTitle(n), excerpt: n.body.slice(0, 300) })),
      subject: subject ?? undefined,
      existing_hub: sameTopic && existingHub ? { id: existingHub.front.id, body: existingHub.body.slice(0, 600) } : undefined,
    }),
    async apply(result) {
      const { title, bullets } = readReply<{ title: string; bullets: string[] }>('J9', result)
      const body = [`# ${title}`, '', ...bullets.map((line) => `- ${line}`), '', `## ${lines.members}`, ...recent.map((n) => `- ${noteTitle(n)} (${n.front.id})`)].join('\n')
      if (existingHub) {
        const hub = await readNote(paths, existingHub.front.id)
        hub.body = body
        hub.front.derived_from = memberIds
        hub.front.updated = now.toISOString()
        await writeNote(paths, hub)
        return [`hub updated: ${hub.front.id} (${memberIds.length} notes)`]
      }
      const hub = await createNote(paths, { body, type: 'hub', decay: 'slow', derived_from: memberIds }, now)
      return [`hub created: ${hub.front.id} (${memberIds.length} notes)`]
    },
  }
}

export function planHubJobs(
  paths: VaultPaths,
  agentsMd: string,
  notes: Note[],
  now: Date,
  cap: number,
  known: SubjectKnowledge = {},
  fabric: SemanticEdge[] = [],
  lines: ViewLines = VIEW_LINES,
): JobSpec[] {
  const topics = linkComponents(notes, known, fabric)
  if (topics.length === 0) return []
  const hubs = notes.filter((n) => n.front.type === 'hub' && n.front.status === 'current')
  const taken = new Set<string>()
  const paired = topics.map(({ members, subject }, rank) => {
    const hub = matchHub(hubs, members, taken)
    if (hub) taken.add(hub.front.id)
    return { members, subject, hub, rank, named: hubCoversTopic(hub, members.map((n) => n.front.id)) }
  })
  return paired
    .sort((a, b) => Number(a.named) - Number(b.named) || a.rank - b.rank)
    .slice(0, cap)
    .map((topic) => buildJ9(paths, agentsMd, topic.members, topic.hub, now, topic.subject, lines))
}
