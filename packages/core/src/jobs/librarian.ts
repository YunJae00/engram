import { createHash } from 'node:crypto'
import { readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { addAliasGroup, coveredByAliases } from '../aliases.js'
import {
  createCard,
  editedSinceResolution,
  findResolvedTwin,
  hasOpenCardFor,
  listCards,
  type Card,
  type CardType,
} from '../cards.js'
import { readContext, readOrigin, stripProvenanceMarkers } from '../capture.js'
import { undeterminedNotes } from '../chronology.js'
import { freshnessOf } from '../freshness.js'
import { daysUntilDue, groupOpenLoops } from '../loops.js'
import { createNote, filterByStatus, disputeNotes, readNote, writeNote } from '../notes.js'
import type { DecayLevel, Note } from '../schema.js'
import { noteTitle } from '../schema.js'
import { buildIndex, buildIndexAsync, searchIndex } from '../search.js'
import type { VaultPaths } from '../vault.js'
import { fitting, inParts, PAYLOAD_CHARS, sizeOf, withPrompt, type JobKind } from './prompts.js'
import type { JobSpec } from './runner.js'
import { readReply } from './schemas.js'

const digest = (text: string) => createHash('sha1').update(text).digest('hex').slice(0, 12)

function noteSummary(n: Note) {
  return { id: n.front.id, title: noteTitle(n), status: n.front.status, excerpt: n.body.slice(0, 300) }
}

function candidateSummary(n: Note) {
  return { id: n.front.id, title: noteTitle(n), status: n.front.status, excerpt: n.body.slice(0, 200) }
}

const HITS_PER_TARGET = 15
const HALF = PAYLOAD_CHARS / 2 - 100

const corpusIndexCache = new WeakMap<Note[], ReturnType<typeof buildIndex>>()

function indexFor(corpus: Note[]): ReturnType<typeof buildIndex> {
  let index = corpusIndexCache.get(corpus)
  if (!index) {
    index = buildIndex(corpus)
    corpusIndexCache.set(corpus, index)
  }
  return index
}

const corpusIndexAsyncCache = new WeakMap<Note[], Promise<ReturnType<typeof buildIndex>>>()

function indexForAsync(corpus: Note[]): Promise<ReturnType<typeof buildIndex>> {
  let index = corpusIndexAsyncCache.get(corpus)
  if (!index) {
    index = buildIndexAsync(corpus)
    corpusIndexAsyncCache.set(corpus, index)
  }
  return index
}

function rankCandidates(bestScore: Map<string, number>, pool: Note[], cap: number): Note[] {
  const byId = new Map(pool.map((n) => [n.front.id, n]))
  return [...bestScore.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .slice(0, cap)
    .map(([id]) => byId.get(id))
    .filter((n): n is Note => n !== undefined)
}

function scoreTarget(
  index: ReturnType<typeof buildIndex>,
  target: Note,
  targetIds: Set<string>,
  bestScore: Map<string, number>,
): void {
  const query = `${noteTitle(target)} ${target.body.slice(0, 200)}`
  let kept = 0
  for (const hit of searchIndex(index, query)) {
    if (targetIds.has(hit.id)) continue
    const prev = bestScore.get(hit.id)
    if (prev === undefined || hit.score > prev) bestScore.set(hit.id, hit.score)
    if (++kept >= HITS_PER_TARGET) break
  }
}

function boundedCandidates(targets: Note[], corpus: Note[], cap: number): Note[] {
  const targetIds = new Set(targets.map((n) => n.front.id))
  const pool = corpus.filter((n) => !targetIds.has(n.front.id))
  if (pool.length <= cap) return pool
  const index = indexFor(corpus)
  const bestScore = new Map<string, number>()
  for (const target of targets) scoreTarget(index, target, targetIds, bestScore)
  return rankCandidates(bestScore, pool, cap)
}

export async function boundedCandidatesAsync(targets: Note[], corpus: Note[], cap: number): Promise<Note[]> {
  const targetIds = new Set(targets.map((n) => n.front.id))
  const pool = corpus.filter((n) => !targetIds.has(n.front.id))
  if (pool.length <= cap) return pool
  const index = await indexForAsync(corpus)
  const bestScore = new Map<string, number>()
  for (const target of targets) {
    scoreTarget(index, target, targetIds, bestScore)
    await new Promise((resolve) => setImmediate(resolve))
  }
  return rankCandidates(bestScore, pool, cap)
}

interface CardJson {
  cardType: CardType
  targets: string[]
  rationale: string
  proposed?: string
}

const cardsOf = (kind: JobKind, result: string): CardJson[] => readReply<{ cards: CardJson[] }>(kind, result).cards

function isSubstantialProposal(text: string | undefined): boolean {
  const t = (text ?? '').trim()
  if (t.length < 12) return false
  if (/^\[[\s\S]*\]$/.test(t)) return false
  if (!t.includes('\n') && t.length < 80 && /n-[a-z0-9][a-z0-9-]*/i.test(t)) return false
  return true
}

const REASKABLE = new Set(['conflict', 'merge', 'supersede'])

async function applyCards(paths: VaultPaths, kind: JobKind, cards: CardJson[], now: Date): Promise<string[]> {
  const effects: string[] = []
  for (const card of cards) {
    if ((card.cardType === 'supersede' || card.cardType === 'merge') && !isSubstantialProposal(card.proposed)) {
      effects.push(`ignored: replacement body too thin (${(card.proposed ?? '').trim().slice(0, 40) || 'empty'})`)
      continue
    }
    const existing: string[] = []
    const targetNotes: Note[] = []
    for (const target of card.targets ?? []) {
      try {
        targetNotes.push(await readNote(paths, target))
        existing.push(target)
      } catch {
        effects.push(`ignored: target does not exist (${target})`)
      }
    }
    if (existing.length === 0 || (card.cardType === 'conflict' && existing.length < 2)) continue
    const gone = targetNotes.filter((n) => n.front.status === 'superseded')
    if (gone.length > 0) {
      effects.push(`ignored: targets already superseded ${gone.map((n) => n.front.id).join(', ')} (${card.cardType})`)
      continue
    }
    if (REASKABLE.has(card.cardType)) {
      const prior = await findResolvedTwin(paths, card.cardType as CardType, existing)
      if (prior && !(await editedSinceResolution(paths, prior))) {
        effects.push(`ignored: already answered (${prior.id}, ${prior.status})`)
        continue
      }
    }
    if (card.cardType === 'conflict') {
      const open = await hasOpenCardFor(paths, existing)
      if (open) {
        effects.push(`ignored: an open card already covers these targets (${open.id} [${open.cardType}])`)
        continue
      }
    }
    const created = await createCard(paths, { ...card, targets: existing, job: kind }, now)
    effects.push(`card raised: ${created.id} [${created.cardType}] → ${existing.join(', ')}`)
    if (card.cardType === 'conflict') {
      await disputeNotes(paths, existing, now)
      effects.push(`marked disputed: ${existing.join(', ')}`)
    }
  }
  return effects
}

export type Autonomy = 'conservative' | 'balanced' | 'autonomous'

function parseValidUntil(value: string | undefined): string | undefined {
  if (!value) return undefined
  const stamped = /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T23:59:59` : value
  return Number.isNaN(Date.parse(stamped)) ? undefined : stamped
}

function parseDueAt(value: string | undefined): string | undefined {
  if (!value) return undefined
  return Number.isNaN(Date.parse(value)) ? undefined : value
}

export function buildJ1(
  paths: VaultPaths,
  agentsMd: string,
  file: string,
  content: string,
  now: Date,
  autonomy: Autonomy = 'balanced',
): JobSpec {
  const payload = { file, content: stripProvenanceMarkers(content) }
  return {
    kind: 'J1',
    inputKey: `${file}:${digest(content)}`,
    ...withPrompt(agentsMd, 'J1', payload),
    ...(sizeOf(payload) > PAYLOAD_CHARS ? { reply: JSON.stringify({ type: 'note', decay: 'slow', body: payload.content, happened_at: null, valid_until: null, salience: 'normal', triggers: null, open_loop: false, due_at: null }) } : {}),
    async apply(result) {
      const parsed = readReply<{
        type: string
        decay: DecayLevel
        body: string
        happened_at: string | null
        valid_until: string | null
        salience: string
        triggers: string[] | null
        open_loop: boolean
        due_at: string | null
      }>('J1', result)
      const validUntil = parseValidUntil(parsed.valid_until ?? undefined)
      const openLoop = parsed.open_loop
      const dueAt = openLoop ? parseDueAt(parsed.due_at ?? undefined) : undefined
      const decay = validUntil && parsed.decay === 'evergreen' ? 'fast' : parsed.decay
      const sourceRel = join('sources', file)
      try {
        await rename(join(paths.inbox, file), join(paths.sources, file))
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [`skipped: inbox/${file} was already absorbed`]
        throw err
      }
      try {
        if (autonomy === 'conservative') {
          const card = await createCard(
            paths,
            { cardType: 'new-note', targets: [], rationale: `proposed note for capture ${file}`, proposed: parsed.body, job: 'J1' },
            now,
          )
          return [`new-note card: ${card.id} (conservative mode)`, `original moved: inbox/${file} → ${sourceRel}`]
        }
        const triggers = (parsed.triggers ?? [])
          .map((t) => t.trim())
          .filter((t) => t.length >= 2 && t.length <= 24)
          .slice(0, 3)
        const note = await createNote(
          paths,
          {
            body: parsed.body,
            type: parsed.type,
            decay,
            happened_at: parsed.happened_at ?? undefined,
            verified_until: validUntil,
            source: sourceRel,
            salience: parsed.salience === 'high' ? 'high' : undefined,
            triggers: triggers.length > 0 ? triggers : undefined,
            open_loop: openLoop ? true : undefined,
            due_at: dueAt,
            origin: readOrigin(content) === 'session' ? 'session' : undefined,
            context: readContext(content),
          },
          now,
        )
        return [`note created: ${note.front.id} (${note.front.type}/${note.front.decay})`, `original moved: inbox/${file} → ${sourceRel}`]
      } catch (err) {
        try {
          await rename(join(paths.sources, file), join(paths.inbox, file))
        } catch {
          throw new Error(
            `${err instanceof Error ? err.message : String(err)} (inbox restore also failed — capture preserved at ${sourceRel})`,
          )
        }
        throw err
      }
    },
  }
}

const j2PoolCache = new WeakMap<Note[], { pool: Note[]; byRecency: Note[] }>()

async function j2Candidates(target: Note, current: Note[]): Promise<Note[]> {
  let cached = j2PoolCache.get(current)
  if (!cached) {
    const pool = current.filter((n) => n.front.type !== 'hub')
    cached = {
      pool,
      byRecency: [...pool].sort((a, b) => Date.parse(b.front.updated) - Date.parse(a.front.updated)),
    }
    j2PoolCache.set(current, cached)
  }
  const self = target.front.id
  const picked = new Map<string, Note>()
  for (const n of await boundedCandidatesAsync([target], cached.pool, 30)) picked.set(n.front.id, n)
  for (const n of cached.byRecency.filter((c) => c.front.id !== self).slice(0, 10)) picked.set(n.front.id, n)
  for (const n of cached.byRecency.filter((c) => c.front.id !== self && c.front.type === target.front.type).slice(0, 10)) {
    picked.set(n.front.id, n)
  }
  return [...picked.values()].slice(0, 40)
}

export async function buildJ2(paths: VaultPaths, agentsMd: string, target: Note, corpus: Note[], now: Date): Promise<JobSpec> {
  const candidates = fitting((await j2Candidates(target, corpus)).map(candidateSummary), HALF)
  return {
    kind: 'J2',
    inputKey: `${target.front.id}:${digest(target.body)}`,
    ...withPrompt(agentsMd, 'J2', { note: { id: target.front.id, body: target.body.slice(0, HALF) }, candidates }),
    async apply(result) {
      const entries = readReply<{ links: { id: string; reason: string }[] }>('J2', result).links
        .map((l) => ({ id: l.id, reason: l.reason.trim() }))
        .filter((l) => candidates.some((c) => c.id === l.id))
      if (entries.length === 0) return ['no links']
      const note = await readNote(paths, target.front.id)
      note.front.derived_from = [...new Set([...note.front.derived_from, ...entries.map((e) => e.id)])]
      const reasons = { ...(note.front.link_reasons ?? {}) }
      for (const e of entries) if (e.reason) reasons[e.id] = e.reason.slice(0, 120)
      if (Object.keys(reasons).length > 0) note.front.link_reasons = reasons
      note.front.updated = now.toISOString()
      await writeNote(paths, note)
      return [`linked: ${target.front.id} ← ${entries.map((e) => e.id).join(', ')}`]
    },
  }
}

export const changedParts = (delta: Note[]): Note[][] => inParts(delta, HALF, (n) => sizeOf(noteSummary(n)))

function pairJob(kind: 'J3' | 'J4', paths: VaultPaths, agentsMd: string, delta: Note[], corpus: Note[], now: Date, candidates?: Note[]): JobSpec {
  const changed = changedParts(delta)[0] ?? []
  const payload = { changed: changed.map(noteSummary), corpus: fitting((candidates ?? boundedCandidates(changed, corpus, 60)).map(candidateSummary), HALF) }
  return {
    kind,
    modelHint: 'default',
    inputKey: digest(changed.map((n) => n.front.id).sort().join(',')),
    ...withPrompt(agentsMd, kind, payload),
    apply: async (result) => applyCards(paths, kind, cardsOf(kind, result), now),
  }
}

export function buildJ3(paths: VaultPaths, agentsMd: string, delta: Note[], corpus: Note[], now: Date, candidates?: Note[]): JobSpec {
  return pairJob('J3', paths, agentsMd, delta, corpus, now, candidates)
}

export function buildJ4(paths: VaultPaths, agentsMd: string, delta: Note[], corpus: Note[], now: Date, candidates?: Note[]): JobSpec {
  return pairJob('J4', paths, agentsMd, delta, corpus, now, candidates)
}

export function buildJ5(paths: VaultPaths, agentsMd: string, staleNotes: Note[], now: Date): JobSpec {
  const stale = fitting(staleNotes.map((n) => ({ ...noteSummary(n), verified_until: n.front.verified_until })))
  return {
    kind: 'J5',
    inputKey: digest(stale.map((n) => n.id).sort().join(',')),
    ...withPrompt(agentsMd, 'J5', { stale }),
    apply: async (result) => applyCards(paths, 'J5', cardsOf('J5', result), now),
  }
}

const datingSummary = (n: Note) => ({ id: n.front.id, created: n.front.created, body: n.body.slice(0, 500) })

export const datingParts = (targets: Note[]): Note[][] => inParts(targets, PAYLOAD_CHARS - 100, (n) => sizeOf(datingSummary(n)))

export function buildJ6(paths: VaultPaths, agentsMd: string, targets: Note[], now: Date): JobSpec {
  const notes = fitting(targets.map(datingSummary))
  return {
    kind: 'J6',
    inputKey: digest(notes.map((n) => n.id).sort().join(',')),
    ...withPrompt(agentsMd, 'J6', { notes }),
    async apply(result) {
      const effects: string[] = []
      for (const estimate of readReply<{ estimates: { id: string; happened_at: string }[] }>('J6', result).estimates) {
        if (!notes.some((n) => n.id === estimate.id)) continue
        const note = await readNote(paths, estimate.id)
        if (note.front.timeline === 'pinned') continue
        note.front.happened_at = estimate.happened_at
        note.front.timeline = 'inferred'
        note.front.updated = now.toISOString()
        await writeNote(paths, note)
        effects.push(`dated: ${estimate.id} → ${estimate.happened_at}`)
      }
      return effects.length ? effects : ['no estimates']
    },
  }
}

export const clusterParts = (clusters: Note[][]): Note[][][] => inParts(clusters, PAYLOAD_CHARS / 2, (c) => sizeOf(c.map(candidateSummary)))

export function buildJ7(
  paths: VaultPaths,
  agentsMd: string,
  clusters: Note[][],
  now: Date,
  knownAliases: string[][] = [],
): JobSpec {
  const kept = fitting(clusters.map((c) => c.map(candidateSummary)), PAYLOAD_CHARS - 100 - sizeOf(knownAliases))
  return {
    kind: 'J7',
    modelHint: 'default',
    inputKey: digest(kept.map((c) => c.map((n) => n.id).sort().join(',')).join(';')),
    ...withPrompt(agentsMd, 'J7', { clusters: kept, known_aliases: knownAliases }),
    async apply(result) {
      const parsed = readReply<{ cards: CardJson[]; aliases: string[][] }>('J7', result)
      const effects = await applyCards(paths, 'J7', parsed.cards, now)
      for (const terms of parsed.aliases.slice(0, 8)) {
        if (coveredByAliases(terms, knownAliases)) continue
        const group = await addAliasGroup(paths, terms)
        if (group) effects.push(`aliases recorded: ${group.join(' = ')} (aliases.md)`)
      }
      return effects
    },
  }
}

export interface ViewLines {
  digest: string
  accumulated: string
  cooling: string
  orphans: string
  nothing: string
  brief: string
  upcoming: string
  review: string
  members: string
}

export const VIEW_LINES: ViewLines = { digest: 'Weekly digest', accumulated: 'What accumulated', cooling: 'Cooling off', orphans: 'Never connected', nothing: 'Nothing needs you today.', brief: 'Today’s briefing', upcoming: 'Coming up', review: 'To review', members: 'Notes' }

export function renderView(sections: [string, string[]][], nothing: string, lead: string[] = []): string {
  const shown = sections.filter(([, lines]) => lines.length > 0).map(([heading, lines]) => [`## ${heading}`, ...lines].join('\n'))
  return [...lead, ...(shown.length > 0 ? shown : [nothing])].join('\n\n')
}

interface Brief {
  written: boolean
  start: string
  todo: { label: string; step: string }[]
  upcoming: { title: string; when: string }[]
  review: { title: string; why: string }[]
}

interface BriefCard {
  id: string
  cardType: CardType
  title: string
  related?: number
}

const BRIEF_CARDS_CAP = 10

async function cardBriefTitle(paths: VaultPaths, card: Card): Promise<string> {
  const primary = card.targets[0]
  if (primary) {
    try {
      return noteTitle(await readNote(paths, primary))
    } catch {
    }
  }
  for (const line of (card.proposed ?? '').split('\n')) {
    const trimmed = line.trim()
    if (trimmed) return trimmed.replace(/^#+\s*/, '')
  }
  return card.id
}

const BRIEF_TYPE_RANK: CardType[] = ['conflict', 'supersede', 'merge', 'stale', 'chronology', 'new-note']

export async function newCardsForBrief(paths: VaultPaths, before: Set<string>): Promise<BriefCard[]> {
  return briefCardsFrom(paths, (await listCards(paths)).filter((card) => !before.has(card.id)))
}

export async function pendingCardsForBrief(paths: VaultPaths): Promise<BriefCard[]> {
  return briefCardsFrom(paths, await listCards(paths, 'proposed'))
}

async function briefCardsFrom(paths: VaultPaths, source: Card[]): Promise<BriefCard[]> {
  const cards: BriefCard[] = []
  for (const group of groupByTargetOverlap(source).slice(0, BRIEF_CARDS_CAP)) {
    const lead = [...group].sort(
      (a, b) => BRIEF_TYPE_RANK.indexOf(a.cardType) - BRIEF_TYPE_RANK.indexOf(b.cardType) || a.id.localeCompare(b.id),
    )[0]!
    const entry: BriefCard = { id: lead.id, cardType: lead.cardType, title: await cardBriefTitle(paths, lead) }
    if (group.length > 1) entry.related = group.length - 1
    cards.push(entry)
  }
  return cards
}

function groupByTargetOverlap(cards: Card[]): Card[][] {
  const groups: { targets: Set<string>; cards: Card[] }[] = []
  for (const card of cards) {
    if (card.targets.length === 0) {
      groups.push({ targets: new Set(), cards: [card] })
      continue
    }
    const hits = groups.filter((g) => card.targets.some((t) => g.targets.has(t)))
    if (hits.length === 0) {
      groups.push({ targets: new Set(card.targets), cards: [card] })
      continue
    }
    const [head, ...rest] = hits
    head!.cards.push(card)
    for (const t of card.targets) head!.targets.add(t)
    for (const dead of rest) {
      head!.cards.push(...dead.cards)
      for (const t of dead.targets) head!.targets.add(t)
      groups.splice(groups.indexOf(dead), 1)
    }
  }
  return groups.map((g) => g.cards)
}

interface BriefLoop {
  id: string
  title: string
  due_at?: string
  days?: number
  excerpt: string
}

const BRIEF_LOOPS_CAP = 12
const BRIEF_LOOP_EXCERPT = 420

function briefLoop(note: Note, now: Date): BriefLoop {
  const entry: BriefLoop = {
    id: note.front.id,
    title: noteTitle(note),
    excerpt: note.body
      .replace(/^#.*$/m, '')
      .split('\n')
      .filter((line) => line.trim())
      .join('\n')
      .slice(0, BRIEF_LOOP_EXCERPT),
  }
  const days = daysUntilDue(note, now)
  if (note.front.due_at && days !== null) {
    entry.due_at = note.front.due_at.slice(0, 10)
    entry.days = days
  }
  return entry
}

export function openLoopsForBrief(notes: Note[], now: Date): { loops: BriefLoop[]; upcoming: BriefLoop[] } {
  const grouped = groupOpenLoops(notes, now)
  const urgent = [...grouped.overdue, ...grouped.today, ...grouped['no-deadline']]
  return {
    loops: urgent.slice(0, BRIEF_LOOPS_CAP).map((n) => briefLoop(n, now)),
    upcoming: grouped['this-week'].slice(0, BRIEF_LOOPS_CAP).map((n) => briefLoop(n, now)),
  }
}

export function buildJ8(paths: VaultPaths, agentsMd: string, summary: unknown, now: Date, lines: ViewLines = VIEW_LINES): JobSpec {
  const date = now.toISOString().slice(0, 10)
  return {
    kind: 'J8',
    modelHint: 'default',
    inputKey: `${date}:${digest(JSON.stringify(summary))}`,
    ...withPrompt(agentsMd, 'J8', summary),
    async apply(result) {
      const brief = readReply<Brief>('J8', result)
      if (!brief.written) throw new Error('J8: the engine could not write the brief')
      const start = brief.start.trim() && brief.todo.length > 0 ? `${brief.start.trim()}\n` : ''
      const body = renderView([
        [lines.brief, brief.todo.map((one, at) => `${at === 0 ? start : ''}- **${one.label}** — ${one.step}`)],
        [lines.upcoming, brief.upcoming.map((one) => `- **${one.title}** — ${one.when}`)],
        [lines.review, brief.review.map((one) => `- **${one.title}** — ${one.why}`)],
      ], lines.nothing)
      await writeFile(join(paths.views, `brief-${date}.md`), body + '\n')
      return [`brief written: _views/brief-${date}.md`]
    },
  }
}

export async function listInbox(paths: VaultPaths): Promise<string[]> {
  try {
    return (await readdir(paths.inbox)).filter((f) => !f.startsWith('.')).sort()
  } catch {
    return []
  }
}

export async function readInboxFile(paths: VaultPaths, file: string): Promise<string> {
  return readFile(join(paths.inbox, file), 'utf8')
}

export function imminentOrStale(notes: Note[], now: Date): Note[] {
  return filterByStatus(notes, 'current').filter((n) => {
    const f = freshnessOf(n, now)
    return f === 'aging' || f === 'stale'
  })
}

export function oldestStale(stale: Note[], cap: number): Note[] {
  return [...stale]
    .sort((a, b) => {
      const av = a.front.verified_until
      const bv = b.front.verified_until
      if (av !== bv) {
        if (av === undefined) return -1
        if (bv === undefined) return 1
        const cmp = Date.parse(av) - Date.parse(bv)
        if (cmp !== 0) return cmp
      }
      return a.front.id < b.front.id ? -1 : a.front.id > b.front.id ? 1 : 0
    })
    .slice(0, cap)
}

export function undeterminedForJ6(notes: Note[]): Note[] {
  return undeterminedNotes(notes).filter((n) => n.front.status === 'current')
}
