import type { AgentTool, FileCard } from './agent-loop.js'
import { applyKinds, loadBotMemory, memoryBlock, memoryIds, mergeMemory, normalizeFact, PERSON_MEMORY, type BotMemoryFile } from './bot-memory.js'
import { createBot, loadArchivedBots, loadBots, markMadeFor, restoreBot, type Bot } from './bots.js'
import type { DelegatedTask, HandBack } from './delegated-tasks.js'
import { enqueue, openForRoot, openItems, type EnqueueResult, type PeerThread } from './bot-inbox.js'
import { changeLinks } from './staff-link-policy.js'
import { recordFacts } from './bot-memory.js'
import { recordSent, type SentWho } from './sent-record.js'
import { REFUSED_WORDS } from './friend-exchange.js'
import { createMember, delivered, jobPart, memberOpen, partName, peerItemId, rootOf, UNNAMED, releaseMember, handedFrom, hireRefusal, logTask, TEAM_MAX_DEPTH, TEAM_MAX_HIRES, type MemberData, type TaskTeam, type TeamMember } from './delegated-tasks.js'
import { settleMember, TAKEN_OFF, type Teammate } from './team-hire-tools.js'
import { partView, backToWork, jobParts, markTold, oneOfEach, PART_RETRIES, partLabel, partRetry, transitionJob, type PartCause } from './job-ledger.js'
import { BUILD_TOOL } from './prompt.js'
import { sayFirst } from './team-tools.js'
import { fold } from './desk-skills.js'
import type { VaultPaths } from './vault.js'
import { withoutSecrets } from './secrets.js'
export { handedFrom }

export const teammates = (bots: readonly Bot[], self: string): Bot[] => bots.filter(bot => !bot.hidden && bot.id !== self)

const said = (value: unknown, max: number): string => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
const rows = (value: unknown): Record<string, unknown>[] => Array.isArray(value) ? value.filter((one): one is Record<string, unknown> => typeof one === 'object' && one !== null) : []

const who = { type: 'string' } as const

const VOICE_LINE = /\n?^말투: (.+)$/mu
export const voiceOf = (bot: Pick<Bot, 'purpose'>): string | undefined => VOICE_LINE.exec(bot.purpose)?.[1]?.trim() || undefined
export const workOf = (purpose: string): string => purpose.replace(VOICE_LINE, '').trim()
export const withVoice = (work: string, voice: string): string => `${work.trim().slice(0, 1900)}\n말투: ${voice.replace(/\s+/g, ' ').trim().slice(0, 80)}`.trim()

const clip = (text: string, max: number): string => { const line = text.replace(/\s+/g, ' ').trim(); return Array.from(line).length > max ? `${Array.from(line).slice(0, max).join('')}…` : line }
const BUSY = ['hired', 'working', 'reviewing']

const VERB_NOUNS: [RegExp, string][] = [[/찾아\s*(봐|보고)?$/u, '찾기'], [/알아\s*(봐|보고)$|알려$/u, '알아보기'], [/(써|쓰고)$/u, '쓰기'], [/(뽑아|뽑고)$/u, '뽑기'], [/(만들어|만들고)$/u, '만들기'], [/(골라|고르고)$/u, '고르기']]
export function jobTitle(brief: string): string {
  let line = (handedFrom(brief)?.brief ?? brief).split('\n')[0]!.replace(/^[#|<`\s-]+/, '').replace(/\s*\([^()]*\)/g, '').replace(/[\s.!?~。]+$/u, '')
  line = line.replace(/(\S+?)게\s*(?:해|시켜)(?:\s*(?:줘요?|주세요))?$/u, '$1기')
  const asked = line.replace(/\s*(?:줘요?|주세요|줄래요?|주라)$/u, '').replace(/해서\s*(?:\S+\s+){0,2}(?:정리|알려|전달|말|보여)(?:해)?$/u, '해')
  if (asked !== line || /(하고|해서|하기)$/u.test(line)) line = asked.replace(/([가-힣])\s*(?:해|하고|해서|하기)$/u, '$1')
  for (const [verb, noun] of VERB_NOUNS) line = line.replace(verb, noun)
  return clip(line.replace(/([가-힣]{2,})[을를]\s+(\S+)$/u, '$1 $2'), 40)
}
const jobOf = (member: TeamMember): string => member.title?.trim() || jobTitle(member.brief)
const COUNT_WORDS: Record<string, number> = { 두: 2, 세: 3, 네: 4, 다섯: 5 }
export function askedCount(brief: string): number {
  const said = /(\d{1,2}|두|세|네|다섯)\s*(?:개|가지|줄|건|편|문장)(?![가-힣]*월)/u.exec((handedFrom(brief)?.brief ?? brief).split('\n')[0]!)?.[1]
  const n = said ? COUNT_WORDS[said] ?? Number(said) : 0
  return n >= 2 && n <= 10 ? n : 0
}

function liveWork(bot: Bot, tasks: readonly DelegatedTask[]): { name: string; working?: string | undefined; waiting?: string | undefined; last?: { at: string; what: string; unfinished: boolean } | undefined } {
  const own = tasks.filter(task => task.botId === bot.id)
  const parts = tasks.flatMap(task => (task.team?.members ?? []).filter(member => member.botId === bot.id).map(member => ({ member, open: task.state === 'running' || task.state === 'waiting', at: member.finishedAt ?? task.updatedAt })))
  const part = (state: (member: TeamMember) => boolean): string | undefined => { const hit = parts.find(one => one.open && state(one.member)); return hit && jobOf(hit.member) }
  const named = (task: DelegatedTask): string => { const served = task.from && tasks.find(one => one.id === task.from!.job)?.team?.members.find(one => one.id === task.from!.part); return served ? jobOf(served) : jobTitle(task.goal) }
  const goal = (test: (task: DelegatedTask) => boolean): string | undefined => { const hit = own.find(test); return hit && named(hit) }
  const working = goal(task => task.state === 'running' || task.state === 'queued' || task.state === 'waiting' && !!task.awaitingEmployees) ?? part(member => BUSY.includes(member.state))
  const waiting = working ? undefined : goal(task => task.state === 'waiting') ?? part(member => member.state === 'waiting')
  const last = [...own.filter(task => task.state === 'done').map(task => ({ at: task.updatedAt, what: named(task), unfinished: false })), ...parts.filter(one => one.member.state === 'done' || one.member.state === 'released').map(one => ({ at: one.at, what: jobOf(one.member), unfinished: !!one.member.unfinished }))].sort((a, b) => b.at.localeCompare(a.at))[0]
  return { name: bot.name.trim(), working, waiting, last }
}

export const TEAM_MEMORY = '_team'
export async function teamRecord(paths: VaultPaths): Promise<BotMemoryFile> {
  const ids = (await memoryIds(paths)).filter(isTeamRecord)
  const all = mergeMemory(...await Promise.all(ids.map(id => loadBotMemory(paths, id))))
  return { facts: all.facts, turns: all.turns }
}

export const isTeamRecord = (id: string): boolean => id === TEAM_MEMORY || id.startsWith(`${TEAM_MEMORY}-`)

export async function markRecordDone(paths: VaultPaths): Promise<void> {
  const ids = await memoryIds(paths)
  const record = new Set((await teamRecord(paths)).facts.map(fact => normalizeFact(fact.text).toLowerCase()))
  for (const id of ids.filter(one => one !== PERSON_MEMORY)) {
    const team = isTeamRecord(id)
    const done = (await loadBotMemory(paths, id)).facts.filter(fact => fact.kind === undefined && (team || record.has(normalizeFact(fact.text).toLowerCase())))
    if (done.length) await applyKinds(paths, id, new Map(done.map(fact => [fact.id, 'done' as const])))
  }
}

export const TEAM_LINES_CHARS = 2_400
const PURPOSE_CHARS = 80
export async function teamContext(paths: VaultPaths, self: string, tasks: readonly DelegatedTask[], lead = false, members?: readonly string[]): Promise<string> {
  const team = teammates(await loadBots(paths), self).filter(bot => !members || members.includes(bot.id))
  if (!team.length) return ''
  const lines = [members ? 'The other members of this room:' : 'Your team:'], rest: string[] = [], queued = lead ? (await openItems(paths)).filter(item => item.state === 'queued') : []
  for (const bot of team) {
    const live = liveWork(bot, tasks), label = bot.label?.trim(), role = bot.madeFor ? `made for one part of a job, ${JSON.stringify(bot.madeFor.covers)}; other work is theirs only when the person names them` : label, purpose = lead ? clip(workOf(bot.purpose), PURPOSE_CHARS) : ''
    const inbox = queued.filter(item => item.botId === bot.id).length, now = live.working ? `working on ${live.working}` : live.waiting ? `waiting for an answer on ${live.waiting}` : ''
    const job = `${role ? ` (${role})` : ''}${purpose && purpose !== label ? `. Purpose: ${purpose}` : ''}${inbox ? `. Inbox: ${inbox} waiting` : ''}`
    const line = `- ${live.name}${job}${now ? `. Now: ${now}` : ''}${live.last ? `. Last ${live.last.unfinished ? 'left unfinished' : 'finished'}: ${live.last.what} (${live.last.at.slice(0, 10)})` : ''}.`
    if (rest.length || [...lines, line].join('\n').length > TEAM_LINES_CHARS) rest.push(live.name)
    else lines.push(line)
  }
  return [...lines, ...(rest.length ? [`Also ${members ? 'here' : 'on the team'}: ${rest.join(', ')}.`] : [])].join('\n')
}

export async function teamDone(paths: VaultPaths, from: string, to: string): Promise<{ done: string[] }> {
  return { done: (await teamRecord(paths)).facts.filter(fact => { const day = ymd(new Date(fact.at)); return day >= from && day <= to }).sort((a, b) => a.at.localeCompare(b.at)).map(fact => fact.text) }
}

const ymd = (day: Date): string => `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`

export interface AssignHost {
  change<T>(work: (task: DelegatedTask, tasks?: readonly DelegatedTask[]) => T): Promise<T | undefined>
  release(ids: string[]): Promise<void>
  later(ids: string[]): Promise<void>
  running(): Promise<Array<Pick<AssignHost, 'change' | 'later' | 'release'> & { parts: TeamMember[]; owner?: string; group?: string; askedAt?: string; steerable(id: string): boolean; rebrief(parts: readonly TeamMember[]): void; tell(line: string): Promise<string[]> }>>
  self: string
  person?(): string
  said?(): string
  toAnswer?(): Promise<string[]>
  since?: string
  again?(who: string, part: { covers: string; brief: string }): Promise<{ ok: true } | { ok: false; reason: string } | undefined>
  peer(to: SentWho, part: { id: string; brief: string }, options?: { from?: SentWho; note?: true; job?: string }): Promise<EnqueueResult>
  job(taskId: string): Pick<AssignHost, 'change' | 'later'>
}

export const handoffBrief = (brief: string, from: string, result: string, job = ''): string => {
  const what = clip((handedFrom(job)?.brief ?? job).split('\n')[0]!.replace(/[()]/g, ' '), 80)
  return `${brief}\n\nHanded over by ${from}${what ? ` (their job: ${what})` : ''}. Work from this result, and keep the facts you use from it as they are:\n${result.replace(CUT_SHORT, '')}`
}
export function chainPart(task: DelegatedTask, m: TeamMember & { then: NonNullable<TeamMember['then']> }, at: string): string {
  const to = createMember(task, m.parentId, { role: m.then.who, brief: handoffBrief(m.then.brief, m.role, m.handBack ? JSON.stringify(m.handBack) : m.result ?? '', m.brief), botId: m.then.botId, peer: { inbox: '' }, givenBy: { task: task.id, part: m.id, ...(m.botId ? { botId: m.botId } : {}) }, ...(m.then.voice ? { voice: m.then.voice } : {}), title: jobTitle(m.then.brief), lookup: true, ...(m.background ? { background: true as const } : {}), ...(m.late ? { late: true as const } : {}) }, at, true).id
  logTask(task, `${m.role} handed over to ${m.then.who}`)
  return to
}

export async function teammateOf(paths: VaultPaths, botId: string, ask: string, now?: Date): Promise<Teammate> {
  const bot = (await loadBots(paths)).find(one => one.id === botId)
  if (!bot) return {}
  const role = bot.label?.trim(), work = workOf(bot.purpose), how = voiceOf(bot), memory = memoryBlock(await loadBotMemory(paths, PERSON_MEMORY), await loadBotMemory(paths, botId), ask, now)
  return { ...(role ? { role } : {}), ...(work && work !== role ? { work } : {}), ...(how ? { how } : {}), ...(memory ? { memory } : {}) }
}

export async function employeeWriteBack(paths: VaultPaths, job: { botId: string; brief: string; result: string; title?: string; data?: MemberData | undefined }, now = new Date()): Promise<void> {
  const bots = await loadBots(paths), bot = bots.find(one => one.id === job.botId)
  if (!bot) return
  const from = handedFrom(job.brief)
  const found = job.result.trim().replace(CUT_SHORT, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(ADDRESS, '').replace(/\s+[—–-]\s*(?=\n|$)/g, '').replace(/\s+/g, ' ').trim()
  const what = `${job.title?.trim() || jobTitle(job.brief)}${from ? ` (${from.from}한테 받아서)` : ''}`, tail = ` (${bot.name}, ${ymd(now)})`
  const line = `${what} → ${job.data ? brought(job.data) : found ? clip(found, Math.max(20, 150 - Array.from(what).length - tail.length)) : UNFINISHED}${tail}`
  await recordFacts(paths, bot.id, [{ text: line, kind: 'done' }], now)
  await recordFacts(paths, TEAM_MEMORY, [{ text: line, kind: 'done' }], now)
}
const UNFINISHED = '다 못 끝냈어요'
const NOTHING_NEW = '새로 나온 게 없었어요'
const brought = (d: MemberData): string => {
  const items = d.facts.filter(f => !f.listing && !f.rest), first = items[0]?.name?.trim()
  if (d.items?.length) return `${d.items.length}개 써 왔어요`
  if (d.nothing || !d.facts.length) return d.nothing ? NOTHING_NEW : '못 찾았어요'
  return items.length > 1 ? `${first ? `${first} 등 ` : ''}${items.length}개 찾았어요` : first ? `${first} 찾았어요` : '찾았어요'
}

const ADDRESS = /https?:\/\/[^\s)\]>"'|]+/g
export const CUT_SHORT = /\n\((?:[^()\n]*한도에서 멈춤[^()\n]*|stopped at [^()\n]*)\)$/
const atWork = (m: TeamMember): boolean => m.state === 'hired' || m.state === 'working'
const named = (m: TeamMember, name: string): boolean => jobPart(m) && (name === m.id || name === m.title || name === m.role)
const runningNow = (members: readonly TeamMember[]): string => members.filter(m => jobPart(m) && atWork(m)).map(m => partLabel({ team: { members: [...members] } }, m)).join('; ')
export type PartOutcome = 'found' | 'nothing-in-period' | 'working' | 'unfinished'
export const partOutcome = (m: TeamMember): PartOutcome => atWork(m) ? 'working' : m.data?.nothing ? 'nothing-in-period' : m.data?.facts.length || m.data?.items?.length || (!m.unfinished && !m.data && !!delivered(m)) ? 'found' : 'unfinished'

const partsOf = (task: DelegatedTask | undefined): TeamMember[] => (task?.team?.members ?? []).filter(m => m.background && (!!m.botId || !!m.own) && !(m.state === 'released' && !m.result))
export const teamFiles = (task: DelegatedTask | undefined, ending = false): FileCard[] => oneOfEach(partsOf(task).flatMap(m => atWork(m) && !ending ? [] : m.cards ?? []))
export function lateParts(task: DelegatedTask): string[] {
  const parts = (task.team?.members ?? []).filter(m => m.background && (!!m.botId || !!m.own || !!m.askedAt) && jobPart(m))
  const open = parts.filter(atWork)
  return task.team?.lateTold || parts.some(m => m.late) ? [] : open.map(m => m.id)
}
export function markLate(task: DelegatedTask): string[] {
  const ids = [...lateParts(task), ...(task.team?.members ?? []).filter(m => m.friend && atWork(m) && !m.late).map(m => m.id)]
  for (const m of task.team?.members ?? []) if (ids.includes(m.id)) m.late = true
  return ids
}
export function lateShown(task: DelegatedTask, seen: DelegatedTask = task): void {
  const team = task.team
  if (!team?.members.some(m => m.late)) return
  team.lateTold = true
  if (!seen.team?.members.some(m => m.late && atWork(m) && !m.friend)) team.lateDone = true
}
export const lateOwed = (task: DelegatedTask): boolean => !!task.team?.members.some(m => m.late && !m.friend) && !task.team.lateDone

export function friendPart(task: DelegatedTask, friend: { id: string }, bot: { id: string; name: string; lead?: boolean }, question: string, at: string, tasks: readonly DelegatedTask[], away: boolean): { id: string } | { refused: string } {
  task.team ??= newTeam()
  const refused = hireRefusal(task, null, 1, 0, tasks)
  if (refused) return { refused }
  return { id: createMember(task, null, { role: bot.name, brief: question, friend: friend.id, ...bot.lead ? {} : { friendBot: bot.id }, background: true, ...away ? { late: true as const } : {} }, at).id }
}

const openFriendPart = (task: DelegatedTask | undefined, part: string): TeamMember | undefined => task?.team?.members.find(one => one.id === part && !!one.friend && atWork(one))
export const friendPartOpen = (task: DelegatedTask | undefined, part: string): boolean => !!openFriendPart(task, part)
export function reopenFriendPart(task: DelegatedTask, part: string): void {
  if (task.state === 'stopped') return
  const m = task.team?.members.find(one => one.id === part && !!one.friend)
  if (!m || atWork(m)) return
  backToWork(task, m, 'working')
  m.late = true
}
export function friendLanded(task: DelegatedTask, part: string, back: { answer?: string; reason?: string }, at: string): 'joined' | 'late' | undefined {
  if (task.state === 'stopped') return undefined
  const m = openFriendPart(task, part)
  if (!m) return undefined
  Object.assign(m, back.answer !== undefined ? { state: 'done', result: back.answer } : { state: 'failed', ended: 'no-result', result: `Failed: ${REFUSED_WORDS[back.reason ?? ''] ?? REFUSED_WORDS['no_answer']}` }, { finishedAt: at })
  return joined(task, m)
}
function joined(task: DelegatedTask, m: TeamMember): 'joined' | 'late' {
  if (!m.late) return 'joined'
  if (task.state === 'done') markTold(task, jobParts(task).filter(one => one.id !== m.id).map(one => one.id))
  if (ENDED.includes(task.state)) { Object.assign(task, transitionJob(task, { type: 'state', state: 'waiting' })); task.awaitingEmployees = true }
  return 'late'
}

export function askPart(task: DelegatedTask, to: SentWho, question: string, at: string): string {
  task.team ??= newTeam()
  return createMember(task, null, { role: to.name, brief: question, botId: to.id, peer: { inbox: '' }, askedBy: task.botId, lookup: true, background: true, title: jobTitle(question) }, at, true).id
}
export function dropPart(task: DelegatedTask, ids: readonly string[]): void {
  if (task.team) task.team.members = task.team.members.filter(m => !ids.includes(m.id))
}

export interface PeerSend { task: Pick<DelegatedTask, 'id' | 'botId' | 'from' | 'dueAt'>; part: { id: string; brief: string; attempt?: number }; from: SentWho; to: SentWho; note?: true; perHour?: number; split?: true }
export const peerThread = (task: PeerSend['task'], part: string, attempt = 0): PeerThread => ({ root: rootOf(task), job: task.id, part, hop: (task.from?.hop ?? 0) + 1, path: [...(task.from?.path ?? []), task.botId], ...(task.dueAt ? { due: task.dueAt } : {}), ...(attempt ? { attempt } : {}) })
let sending: Promise<unknown> = Promise.resolve()
export function sendPeer(paths: VaultPaths, send: PeerSend, now = new Date()): Promise<EnqueueResult> {
  const next = sending.then(async (): Promise<EnqueueResult> => {
    const { task, part, from, to } = send, at = now.toISOString(), thread = peerThread(task, part.id, part.attempt)
    const sent = await enqueue(paths, { id: peerItemId(task.id, part.id, part.attempt), botId: to.id, kind: 'bot', text: part.brief, from, thread, replyExpected: !send.note }, now, { ...(send.perHour === undefined ? {} : { perHour: send.perHour }), ...(send.split ? { split: true } : {}) })
    if (!sent.ok || sent.existing) return sent
    await recordSent(paths, { from, job: task.id, to, parts: [{ id: part.id, brief: part.brief }], at, state: send.note ? 'done' : sent.position > 1 ? 'queued' : 'running' })
    await changeLinks(paths, links => { links.log.push({ at, from: task.botId, to: to.id, outcome: 'delivered', ...(send.split ? { split: true } : {}) }) })
    return sent
  })
  sending = next.catch(() => undefined)
  return next
}

export interface PeerBack { state: 'done' | 'nothing' | 'failed' | 'stopped'; handBack?: HandBack; answer?: string; files?: FileCard[]; cause?: PartCause; line?: string; attempt?: number }
export const PEER_ENDED: Record<'failed' | 'stopped', string> = { failed: 'Failed: their work on it ended without a result.', stopped: 'Stopped: the person stopped their work on it.' }
export function peerLanded(task: DelegatedTask, part: string, back: PeerBack, at: string): 'joined' | 'late' | undefined {
  if (task.state === 'stopped') return undefined
  const m = task.team?.members.find(one => one.id === part && !!one.peer && memberOpen(one))
  if (!m || (back.attempt ?? 0) !== (m.attempts?.length ?? 0)) return undefined
  if (m.state === 'waiting') m.late = true
  const text = back.answer?.trim(), files = back.files?.length ? { files: back.files } : {}
  if (back.state === 'nothing' || back.state === 'done' && back.handBack) settleMember(m, { answer: '', handBack: back.handBack ?? { items: [], status: 'nothing' }, ...files }, at)
  else if (back.state === 'done' && text) Object.assign(m, { state: 'done', result: text, finishedAt: at, ...(back.files?.length ? { cards: structuredClone(back.files) } : {}) })
  else {
    const ended = back.state === 'stopped' ? 'stopped' : back.state === 'done' ? 'no-result' : back.cause === 'timed-out' || m.late ? 'timed-out' : 'error'
    Object.assign(m, { state: 'failed', ended, cause: back.cause ?? (ended === 'stopped' || ended === 'timed-out' ? ended : 'other'), ...(back.line?.trim() ? { failing: withoutSecrets(back.line.replace(/\s+/g, ' ').trim(), back.line).slice(0, FAILING_CHARS) } : {}), result: PEER_ENDED[back.state === 'stopped' ? 'stopped' : 'failed'], finishedAt: at, ...(back.files?.length ? { cards: structuredClone(back.files) } : {}) })
  }
  return joined(task, m)
}

const FAILING_CHARS = 160
export const RETRY_CAP = 'retry-cap'
export function retryPart(task: DelegatedTask, part: string): { attempt: number } | { refused: string } {
  const m = task.team?.members.find(one => one.id === part)
  if (!m?.botId || !m.peer || m.friend || partView(m) !== 'failed') return { refused: 'not-failed' }
  if (!partRetry(task, m)) return { refused: task.state === 'stopped' ? 'job-stopped' : RETRY_CAP }
  m.attempts = [...(m.attempts ?? []), { by: partName(m), ended: m.ended ?? 'error' }]
  backToWork(task, m, 'hired')
  m.peer = { inbox: peerItemId(task.id, m.id, m.attempts.length) }
  logTask(task, `Sent again to ${partName(m)} (${m.attempts.length}/${PART_RETRIES})`)
  return { attempt: m.attempts.length }
}


const ASSIGN_MAX = 4
const COVERS_CHARS = 40

const partWords = (part: { covers?: string; brief: string }): string => part.covers || jobTitle(part.brief)
const NO_JOB = 'This thread has no running job to add parts to.'
export const ROOM_JOB_OPEN = 'room-job-open'
const nothing = (reason: string, more: Record<string, unknown> = {}): string => JSON.stringify({ started: [], refused: [{ reason, ...more }] })
const ownedBy = (owner: string | undefined): string | undefined => owner ? nothing(ROOM_JOB_OPEN, { owner }) : undefined
const JOB_ENDED = 'The job ended before these parts could start.'
const newTeam = (): TaskTeam => ({ members: [], hires: 0, maxHires: TEAM_MAX_HIRES, maxDepth: TEAM_MAX_DEPTH, big: false })
const DAY = /^\d{4}-\d{2}-\d{2}$/
const object = (value: unknown): Record<string, unknown> | undefined => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
const periodOf = (value: unknown): { period: { from: string; to: string } } | Record<string, never> => {
  const from = said(object(value)?.['from'], 10), to = said(object(value)?.['to'], 10)
  return DAY.test(from) && DAY.test(to) && from <= to ? { period: { from, to } } : {}
}
const wantOf = (value: unknown): { want: number } | Record<string, never> => Number.isInteger(value) && (value as number) > 0 ? { want: value as number } : {}

type Part = { who: string; brief: string; covers: string; make: boolean; note: boolean; want?: number; period?: { from: string; to: string } }
type Then = { who: string; brief: string; after: string }
type Running = Awaited<ReturnType<AssignHost['running']>>[number]
const briefed = (part: Part): Part => part.brief ? part : { ...part, brief: part.covers }
const helperless = (who: string): string => fold(who) === UNNAMED ? '' : who
const partOf = (row: Record<string, unknown>): Part => ({ who: helperless(said(row['who'], 60)), brief: String(row['brief'] ?? '').trim().slice(0, 1500), covers: said(row['covers'], COVERS_CHARS), make: row['make'] === true, note: row['reply'] === false, ...wantOf(row['want']), ...periodOf(row['period']) })
const changes = { type: 'array', items: { type: 'object' } } as const
const partsSchema = { type: 'array', maxItems: ASSIGN_MAX, items: { type: 'object', required: ['covers'], properties: { who: { type: 'string', description: 'A teammate; a new name makes one. Empty: helper.' }, covers: { type: 'string', description: 'Its label, a few words.' }, brief: { type: 'string', description: 'Leave out unless the ask lacks it.' }, want: { type: 'integer', minimum: 1, description: 'The count, when it counts.' }, period: { type: 'object', required: ['from', 'to'], description: 'Only dated news and events, YYYY-MM-DD.', properties: { from: who, to: who } }, make: { type: 'boolean', description: 'True to make or change a file or act on a page.' } } } } as const

export function assignTool(paths: VaultPaths, host: AssignHost, changed: () => void): AgentTool {
  return sayFirst({
    name: 'assign', effect: 'act', acts: false,
    facts: true,
    description: 'A teammate\'s work is theirs: hand an ask\'s parts to teammates or helpers side by side, faster than you. then hands a part\'s result to another teammate. One merged result comes here.',
    argsSchema: {
      type: 'object', additionalProperties: false, required: ['ask', 'parts'],
      properties: { ask: { type: 'string', description: 'The ask card: what was asked, count, period, every constraint, in their words.' }, separate: { type: 'boolean', description: 'True when the ask is not part of the job open here: its own job and result. Else it joins.' }, parts: partsSchema, then: { type: 'object', required: ['who', 'brief'], properties: { who, brief: who, after: { type: 'string', description: 'Whose part hands over; default first.' } } } },
    },
    async run(args) {
      const parts = rows(args['parts']).map(partOf).map(briefed)
      const given = object(args['then'])
      const then = given ? { who: said(given['who'], 60), brief: String(given['brief'] ?? '').trim().slice(0, 1500), after: said(given['after'], 60) } : undefined
      if ((!parts.length && !then) || parts.length > ASSIGN_MAX) return nothing('parts-count', { min: 1, max: ASSIGN_MAX })
      const [open] = await host.running(), separate = args['separate'] === true, theirs = ownedBy(open?.owner ?? (separate ? open?.group : undefined))
      if (theirs) return theirs
      const job = separate ? undefined : open
      const retried = await sentAgain(host, parts), fresh = parts.filter(part => !retried.has(part))
      const again = { started: [...retried].flatMap(([part, out]) => out.ok ? [{ who: part.who, part: partWords(part), again: true }] : []), refused: [...retried].flatMap(([part, out]) => out.ok ? [] : [{ who: part.who, reason: out.reason }]) }
      if (!fresh.length && !then) return JSON.stringify({ started: again.started, ...(again.refused.length ? { refused: again.refused } : {}) })
      const theirOpen = (part: Part): TeamMember | undefined => part.who ? job?.parts.find(m => !!m.botId && m.role === part.who && jobPart(m) && memberOpen(m)) : undefined
      const rebriefs = fresh.filter(part => { const m = theirOpen(part); return !!m && !!part.covers && fold(m.title ?? '') === fold(part.covers) && fold(m.brief) !== fold(part.brief) })
      const plan = await assignPlan(paths, host, changed, String(args['ask'] ?? '').trim().slice(0, 1500), fresh, then, job, rebriefs.length ? m => rebriefs.some(part => theirOpen(part)!.id === m.id) : undefined, rebriefs)
      const out = typeof plan === 'string' ? plan : await assignApply(paths, host, plan)
      if (!retried.size) return out
      const rest = JSON.parse(out) as { started?: unknown[]; refused?: unknown[] }
      return JSON.stringify({ ...rest, started: [...again.started, ...rest.started ?? []], ...(again.refused.length || rest.refused?.length ? { refused: [...again.refused, ...rest.refused ?? []] } : {}) })
    },
  })
}

async function sentAgain(host: AssignHost, parts: readonly Part[]): Promise<Map<Part, { ok: true } | { ok: false; reason: string }>> {
  const retried = new Map<Part, { ok: true } | { ok: false; reason: string }>()
  for (const part of parts) { const out = part.who && !part.note ? await host.again?.(part.who, part) : undefined; if (out) retried.set(part, out) }
  return retried
}

interface AssignPlan {
  off: ((m: TeamMember) => boolean) | undefined; on: Pick<AssignHost, 'change' | 'later' | 'release'>
  then: Then | undefined; from: Bot | undefined; held: { taskId: string; id: string } | undefined; taken: TeamMember[]
  staff: Map<string, Bot>; added: { addedToTeam?: string[] }; wanted: Wanted[]; ids: string[] | undefined; notes: Part[]; full: string[]; twice: Twice[]
  taskId?: string; lead?: { id: string; name: string }; rebriefed: TeamMember[]
}
type Wanted = { bot?: Bot; brief: string; covers?: string; make: boolean; want?: number; period?: { from: string; to: string }; then?: NonNullable<TeamMember['then']>; givenBy?: TeamMember['givenBy'] }
type Twice = { who?: string; part?: string; reason: string; owner?: string; madeFor?: string }
type Held = { who: string; covers: string; brief: string; owner: string }
const SAME_PART = 'same-part'
const HAS_PART = 'has-part'
export const MADE_FOR_OTHER = 'made-for-other-work'
export const ANSWERS_ITSELF = 'answers-this-message-itself'
export const sameWork = (a: Pick<Held, 'covers' | 'brief'>, b: Pick<Held, 'covers' | 'brief'>): boolean => !!a.covers && fold(a.covers) === fold(b.covers) || fold(a.brief) === fold(b.brief)
function doubled(held: Held[], rows: readonly Part[], lead: string): Map<Part, Twice> {
  const twice = new Map<Part, Twice>()
  for (const part of rows) {
    const same = held.find(one => sameWork(one, part)), theirs = part.who ? held.find(one => one.who === part.who) : undefined, hit = same ?? theirs
    if (hit) twice.set(part, { ...(part.who ? { who: part.who } : {}), part: partWords(part), reason: same ? SAME_PART : HAS_PART, owner: hit.owner })
    else held.push({ who: part.who, covers: part.covers, brief: part.brief, owner: part.who || lead })
  }
  return twice
}
const NOTHING_TO_HAND = 'Has no finished work yet, so there is nothing to hand over.'
const ENDED = ['done', 'failed', 'stopped']
const openWork = (tasks: readonly DelegatedTask[], thread: string, botId: string): { task: DelegatedTask; member: TeamMember } | undefined =>
  tasks.filter(task => task.botId === thread && !ENDED.includes(task.state)).flatMap(task => (task.team?.members ?? []).filter(m => m.botId === botId && !m.then && atWork(m)).map(member => ({ task, member })))[0]
const lastWork = (tasks: readonly DelegatedTask[], thread: string, botId: string): { task: string; m: TeamMember } | undefined =>
  tasks.filter(task => task.botId === thread).flatMap(task => (task.team?.members ?? []).map(m => ({ task: task.id, m })))
    .filter(({ m }) => m.botId === botId && (m.state === 'done' || m.state === 'released') && m.review?.ok !== false && !!delivered(m))
    .sort((x, y) => (y.m.finishedAt ?? '').localeCompare(x.m.finishedAt ?? ''))[0]
const jobRefusal = (job: Running | undefined, count: number, task: DelegatedTask, tasks: readonly DelegatedTask[]): string => task.state !== 'running' && !job ? NO_JOB : hireRefusal({ ...task, team: task.team ?? newTeam() }, null, count, 0, tasks) ?? ''
function attachTo(task: DelegatedTask, id: string, then: NonNullable<TeamMember['then']>, at: string): string | boolean {
  const m = task.team?.members.find(one => one.id === id)
  if (!m || m.then || ENDED.includes(task.state) || m.state === 'failed' || m.state === 'released') return false
  m.then = then
  return m.state === 'done' ? chainPart(task, { ...m, then }, at) : true
}

async function assignPlan(paths: VaultPaths, host: AssignHost, changed: () => void, card: string, parts: Part[], then?: Then, job?: Running, off?: (m: TeamMember) => boolean, swap: readonly Part[] = []): Promise<AssignPlan | string> {
  if (job && off && !job.parts.some(m => jobPart(m) && m.state !== 'released' && off(m))) return nothing('no-such-part', { running: runningNow(job.parts) })
  const on = job ?? host
  if (parts.some(part => !part.brief) || (then && (!then.who || !then.brief))) return nothing('no-brief')
  if (then && !then.after && !parts.some(part => part.who)) return nothing('then-needs-after')
  const active = await loadBots(paths), gone = await loadArchivedBots(paths)
  const staff = new Map(teammates(active, host.self).map(bot => [bot.name.trim(), bot]))
  const noted = parts.filter(part => part.note && part.who)
  parts = parts.filter(part => !noted.includes(part))
  if (then) then.after ||= parts.find(part => part.who)!.who
  if (then && then.after === then.who) return nothing('then-same-teammate', { who: then.who })
  const source = then && !parts.some(part => part.who === then!.after) ? then.after : undefined
  const refusals: { who: string; reason: string }[] = [], hiring = new Map<string, string>()
  for (const one of [...parts.filter(part => part.who), ...noted, ...(then ? [then] : [])]) {
    if (staff.has(one.who) || hiring.has(one.who)) continue
    if (one.who === host.person?.()) refusals.push({ who: one.who, reason: 'the-person' })
    else if (active.some(bot => bot.name.trim() === one.who)) refusals.push({ who: one.who, reason: active.some(bot => bot.id === host.self && bot.name.trim() === one.who) ? 'self' : 'target-gone' })
    else hiring.set(one.who, partWords(one))
  }
  const words = fold(host.said?.() ?? ''), answering = new Set(await host.toAnswer?.() ?? [])
  const elsewhere = (name: string, job: string): Bot | undefined => { const bot = staff.get(name); return bot?.madeFor && bot.madeFor.job !== job && !words.includes(fold(bot.name)) ? bot : undefined }
  if (refusals.length) {
    const out = new Set(refusals.map(one => one.who)), rest = [...parts, ...noted].filter(part => !out.has(part.who)), after = then && !out.has(then.who) && !out.has(then.after) ? then : undefined
    if (!rest.length && !after) return JSON.stringify({ started: [], refused: refusals })
    const plan = await assignPlan(paths, host, changed, card, rest, after, job, off, swap)
    if (typeof plan !== 'string') return { ...plan, twice: [...refusals, ...plan.twice] }
    const told = JSON.parse(plan) as { refused?: unknown[] }
    return JSON.stringify({ ...told, refused: [...refusals, ...told.refused ?? []] })
  }
  if (source && !staff.has(source)) return JSON.stringify({ started: [], refused: [{ who: source, reason: 'Not on the team, so there is no work of theirs to hand over.' }] })
  const from = source ? staff.get(source) : undefined
  const who = [...new Set([...hiring.keys(), ...[...parts, ...noted].map(part => part.who || partWords(part)), ...(then ? [then.who] : [])])].join(', ')
  const next = (name: string, brief: string): NonNullable<TeamMember['then']> => { const bot = staff.get(name)!, voice = voiceOf(bot); return { botId: bot.id, who: name, brief, ...(voice ? { voice } : {}) } }
  const wish = (last: { task: string; m: TeamMember } | undefined, rows: Part[]): Wanted[] => {
    const first = then && !from ? rows.findIndex(part => part.who === then!.after) : -1
    const wanted: Wanted[] = rows.map((part, i) => ({ ...part, ...(part.who ? { bot: staff.get(part.who)! } : {}), ...(i === first ? { then: next(then!.who, then!.brief) } : {}) }))
    if (then && from && last) wanted.push({ bot: staff.get(then.who)!, brief: handoffBrief(then.brief, from.name.trim(), last.m.result!, last.m.brief), givenBy: { task: last.task, part: last.m.id, botId: from.id }, make: false })
    return wanted
  }
  const create = (task: DelegatedTask, wanted: Wanted[], taken: TeamMember[], moved: TeamMember[], at: string): string[] => {
    const team = task.team ??= newTeam()
    if (card) team.ask = onCard(team.ask, card)
    const ids = wanted.map(one => {
      const voice = one.bot && voiceOf(one.bot)
      return createMember(task, null, {
        role: one.bot?.name ?? UNNAMED, brief: one.brief, ...(one.bot ? { botId: one.bot.id, peer: { inbox: '' } } : {}), ...(voice ? { voice } : {}), title: partWords(one),
        ...(one.make ? { make: true as const } : { lookup: true as const }),
        ...(one.want ? { want: one.want } : {}), ...(one.period ? { period: one.period } : {}),
        background: true as const, ...(job?.askedAt ? { askedAt: job.askedAt } : {}), ...(team.lateTold && !team.lateDone ? { late: true as const } : {}), ...(one.then ? { then: one.then } : {}), ...(one.givenBy ? { givenBy: one.givenBy } : {}),
      }, at, true).id
    })
    logTask(task, job ? `Changed while working: added ${wanted.map(one => one.bot?.name ?? UNNAMED).join(', ') || 'nobody'}, took off ${taken.map(m => m.role).join(', ') || 'nothing'}${moved.length ? `, rebriefed ${moved.map(m => partName(m)).join(', ')}` : ''}` : `Assigned ${wanted.map(one => one.bot?.name ?? UNNAMED).join(', ')}`)
    return ids
  }
  const decide = (book: boolean) => (task: DelegatedTask, tasks: readonly DelegatedTask[] = [task]): { who: string; why: string; owner?: string } | Pick<AssignPlan, 'held' | 'taken' | 'wanted' | 'ids' | 'taskId' | 'lead' | 'rebriefed'> & { twice: Map<Part, Twice>; inPlace: Part[] } => {
    const held = from && openWork(tasks.map(one => one.id === task.id ? task : one), task.botId, from.id), last = from && !held ? lastWork(tasks, task.botId, from.id) : undefined
    if (from && !held && !last) return { who: source!, why: NOTHING_TO_HAND }
    const matched = off ? (task.team?.members ?? []).filter(m => jobPart(m) && m.state !== 'released' && off(m)) : []
    const inPlace = matched.filter(m => !m.friend && (m.state === 'hired' || m.state === 'working' && !!job?.steerable(m.id)))
    const pairs = parts.filter(part => swap.includes(part)).flatMap(part => { const at = inPlace.findIndex(m => part.who ? !!m.botId && m.role === part.who : true); return at < 0 ? [] : [{ m: inPlace.splice(at, 1)[0]!, part }] })
    const taken = matched.filter(m => !pairs.some(pair => pair.m === m))
    for (const m of task.team?.members ?? []) if (m.state !== 'released' && m.givenBy?.task === task.id && !taken.includes(m) && taken.some(one => one.id === m.givenBy!.part)) taken.push(m)
    const lead = active.find(bot => bot.id === task.botId)?.name.trim() || task.botId, owner = (m: TeamMember): string => m.botId || m.friend ? m.role : lead
    const open = (task.team?.members ?? []).filter(m => jobPart(m) && memberOpen(m) && !taken.includes(m))
    const asked = parts.filter(part => !pairs.some(pair => pair.part === part)), theirs = asked.filter(part => answering.has(part.who)), misfits = asked.filter(part => !theirs.includes(part) && elsewhere(part.who, rootOf(task)))
    const twice = doubled(open.map(m => { const swapped = pairs.find(pair => pair.m === m)?.part; return { who: m.botId ? m.role : '', covers: swapped ? swapped.covers : m.title ?? '', brief: swapped?.brief ?? m.brief, owner: owner(m) } }), asked.filter(part => !misfits.includes(part) && !theirs.includes(part)), lead)
    for (const part of theirs) twice.set(part, { who: part.who, part: partWords(part), reason: ANSWERS_ITSELF })
    for (const part of misfits) twice.set(part, { who: part.who, part: partWords(part), reason: MADE_FOR_OTHER, madeFor: staff.get(part.who)!.madeFor!.covers })
    const barred = [...twice].find(([part]) => swap.includes(part))?.[1]
    if (barred) return { who: barred.who ?? barred.part!, why: barred.reason, owner: barred.owner! }
    const rows = parts.filter(part => !pairs.some(pair => pair.part === part) && !twice.has(part))
    const freed = taken.filter(m => !m.peer && (atWork(m) || m.state === 'waiting')).length
    const count = rows.filter(part => !part.who).length - freed
    const why = hiring.size || parts.length || noted.length || then || off ? jobRefusal(job, Math.max(0, count), task, tasks) : ''
    if (why) return { who, why }
    if (!book) return { held: undefined, taken, wanted: [], ids: undefined, taskId: rootOf(task), rebriefed: [], twice, inPlace: pairs.map(pair => pair.part) }
    const ended = ENDED.includes(task.state), wanted = wish(last, rows)
    if (count > 0 && !ended) (task.team ??= newTeam()).hires += count
    const at = new Date().toISOString()
    for (const m of taken) { if (memberOpen(m)) m.ended = 'stopped'; releaseMember(m, at); m.review = { ok: false, note: TAKEN_OFF }; delete m.result; delete m.data; delete m.handBack }
    for (const { m, part } of ended ? [] : pairs) rebrief(m, part)
    const moved = ended ? [] : pairs.map(pair => pair.m)
    if (moved.length) job?.rebrief(structuredClone(moved))
    const ids = ended ? undefined : wanted.length || off ? create(task, wanted, taken, moved, at) : []
    return { held: held ? { taskId: held.task.id, id: held.member.id } : undefined, taken: structuredClone(taken), wanted, ids, taskId: task.id, lead: { id: task.botId, name: lead }, rebriefed: structuredClone(moved), twice, inPlace: pairs.map(pair => pair.part) }
  }
  const checked = await on.change(decide(false)) ?? { who, why: NO_JOB }
  if ('why' in checked) return JSON.stringify({ started: [], refused: [{ who: checked.who, reason: checked.why, ...(checked.owner ? { owner: checked.owner } : {}) }] })
  const twice = [...checked.twice.values()]
  parts = parts.filter(part => !checked.twice.has(part))
  const after = then && !from ? then.after : undefined, cut = after && !parts.some(part => part.who === after) ? twice.find(one => one.who === after) : undefined
  if (cut) { twice.push({ who: then!.who, reason: cut.reason, owner: cut.owner }); then = undefined }
  if (then && answering.has(then.who)) { twice.push({ who: then.who, reason: ANSWERS_ITSELF }); then = undefined }
  const other = then && elsewhere(then.who, checked.taskId ?? '')
  if (other) { twice.push({ who: then!.who, reason: MADE_FOR_OTHER, madeFor: other.madeFor!.covers }); then = undefined }
  for (const name of [...hiring.keys()]) if (![...parts, ...noted, ...(then ? [then] : [])].some(one => one.who === name)) hiring.delete(name)
  if (twice.length && !parts.length && !noted.length && !then && !off) return JSON.stringify({ started: [], refused: twice })
  let room = TEAM_MAX_HIRES - openForRoot(await openItems(paths), checked.taskId ?? '').filter(item => item.kind === 'bot').length + checked.taken.filter(m => m.botId && memberOpen(m)).length
  const full = parts.filter(part => part.who && !checked.inPlace.includes(part) && room-- <= 0).map(part => part.who)
  parts = parts.filter(part => !full.includes(part.who) || !part.who)
  for (const name of full) if (![...parts, ...noted, ...(then ? [then] : [])].some(one => one.who === name)) hiring.delete(name)
  if (full.length && !parts.length && !noted.length && !then) return JSON.stringify({ started: [], refused: full.map(name => ({ who: name, reason: 'open-limit' })) })
  for (const [name, title] of hiring) {
    const back = gone.filter(bot => bot.name.trim() === name).at(-1)
    staff.set(name, back ? await restoreBot(paths, back.id) : await createBot(paths, { name, purpose: title }))
  }
  const made = [...parts, ...noted, ...(then ? [then] : [])].filter((one, at, all) => one.who && all.findIndex(other => other.who === one.who) === at).flatMap(one => { const bot = staff.get(one.who)!; return !bot.madeFor && (hiring.has(one.who) && !gone.some(old => old.id === bot.id) || !!host.since && bot.createdAt > host.since) ? [{ bot, covers: partWords(one) }] : [] })
  for (const { bot, covers } of made) staff.set(bot.name.trim(), (await markMadeFor(paths, bot.id, { job: checked.taskId ?? '', covers }))!)
  if (hiring.size || made.length) changed()
  const added = hiring.size ? { addedToTeam: [...hiring.keys()] } : {}
  const kept = await on.change(decide(true)) ?? { who, why: NO_JOB }
  if ('why' in kept) return JSON.stringify({ started: [], refused: [{ who: kept.who, reason: kept.why }], ...added })
  return { off, on, then, from, staff, added, notes: noted, full, ...kept, twice: [...twice, ...kept.twice.values()] }
}

const onCard = (ask = '', add: string): string => !add || ask.includes(add) ? ask : ask ? `${ask}\n${add}` : add

export function tellParts(task: DelegatedTask, line: string): TeamMember[] {
  const team = task.team
  if (!team) return []
  if (!team.told?.includes(line)) team.told = [...team.told ?? [], line]
  const told = team.members.filter(m => !m.friend && memberOpen(m))
  for (const m of told) { m.brief = `${m.brief}\n${line}`; if (m.then) m.then.brief = `${m.then.brief}\n${line}` }
  logTask(task, `Told ${told.map(m => partName(m)).join(', ') || 'nobody'}: ${line}`)
  return structuredClone(told)
}

function rebrief(m: TeamMember, part: Part): void {
  delete m.want; delete m.period
  Object.assign(m, { brief: part.brief, title: partWords(part), ...wantOf(part.want), ...(part.period ? { period: part.period } : {}) })
}

async function assignApply(paths: VaultPaths, host: AssignHost, plan: AssignPlan): Promise<string> {
  const { off, on, then, from, held, staff, added, taken, wanted, ids, notes, lead, taskId, full, rebriefed, twice } = plan
  if (taken.length) await on.release(taken.map(m => m.id))
  const handed: string[] = [], missed: { from: string; to: string }[] = [], refused: Twice[] = [...twice, ...full.map(name => ({ who: name, reason: 'open-limit' }))], noted: string[] = []
  const send = async (bot: Bot, part: { id: string; brief: string }, options: { from?: SentWho; note?: true; job?: string } = {}): Promise<boolean> => {
    const sent = await host.peer({ id: bot.id, name: bot.name.trim() }, part, { ...options, ...(options.job ?? taskId ? { job: options.job ?? taskId! } : {}) })
    if (!sent.ok) refused.push({ who: bot.name.trim(), reason: sent.reason })
    return sent.ok
  }
  if (then && from && held) {
    const bot = staff.get(then.who)!, voice = voiceOf(bot)
    const job = host.job(held.taskId), at = await job.change(task => attachTo(task, held.id, { botId: bot.id, who: then.who, brief: then.brief, ...(voice ? { voice } : {}) }, new Date().toISOString()))
    if (typeof at === 'string') await job.later([at])
    if (at) handed.push(from.name.trim())
    else missed.push({ from: from.name.trim(), to: then.who })
  }
  for (const [index, note] of notes.entries()) if (await send(staff.get(note.who)!, { id: `n${Date.now().toString(36)}${index}`, brief: note.brief }, { note: true })) noted.push(note.who)
  const started: number[] = [], lost: string[] = []
  for (const [index, one] of wanted.entries()) {
    const id = ids?.[index]
    if (!id) continue
    if (!one.bot || await send(one.bot, { id, brief: one.brief }, one.givenBy && from ? { from: { id: from.id, name: from.name.trim() } } : {})) started.push(index)
    else lost.push(id)
  }
  if (lost.length) await on.change(task => dropPart(task, lost))
  const helpers = started.filter(index => !wanted[index]!.bot).map(index => ({ id: ids![index]!, brief: wanted[index]!.brief }))
  if (helpers.length && lead && taskId) await recordSent(paths, { from: lead, job: taskId, parts: helpers })
  const handsOver = { ...(handed.length ? { handsOverWhenDone: handed.map(name => ({ from: name, to: then!.who })) } : {}), ...(missed.length ? { handOverNotStarted: missed } : {}), ...(noted.length ? { noteLeftFor: noted } : {}), ...(refused.length ? { refused } : {}) }
  if (!wanted.length && !off) return JSON.stringify({ started: [], ...added, ...handsOver })
  if (!ids) return JSON.stringify({ started: [], ...added, ...handsOver, notStarted: wanted.map(one => one.bot?.name ?? partWords(one)), reason: JOB_ENDED })
  if (started.length) await on.later(started.map(index => ids[index]!))
  return JSON.stringify({
    started: started.map(index => wanted[index]!).map(one => ({ ...(one.bot ? { who: one.bot.name } : {}), part: partWords(one), ...(one.then ? { thenTo: one.then.who } : {}), ...(handedFrom(one.brief) ? { from: handedFrom(one.brief)!.from } : {}) })),
    ...added,
    ...handsOver,
    ...(taken.length ? { takenOff: taken.map(m => m.title || partName(m)) } : {}),
    ...(rebriefed.length ? { changedInPlace: rebriefed.map(m => partName(m)) } : {}),
    ...(started.length || rebriefed.length ? { runs: 'in the background; the one result comes back to this thread by itself' } : {}),
  })
}

export function buildTool(host: Pick<AssignHost, 'change' | 'later' | 'running'>): AgentTool {
  return sayFirst({
    ...BUILD_TOOL, effect: 'act', acts: false, facts: true,
    async run(args) {
      const what = String(args['what'] ?? '').trim().slice(0, 1500)
      if (!what) return nothing('no-what')
      const [job] = await host.running(), theirs = ownedBy(job?.owner), on = job ?? host
      if (theirs) return theirs
      const made = await on.change((task, tasks = [task]) => {
        const why = ENDED.includes(task.state) ? JOB_ENDED : hireRefusal({ ...task, team: task.team ?? newTeam() }, null, 1, 1, tasks)
        if (why) return { why }
        task.team ??= newTeam()
        return { id: createMember(task, null, { role: UNNAMED, brief: what, own: true, make: true, background: true, title: jobTitle(what) }, new Date().toISOString()).id }
      }) ?? { why: NO_JOB }
      if ('why' in made) return JSON.stringify({ started: [], refused: [{ reason: made.why }] })
      await on.later([made.id])
      return JSON.stringify({ started: [{ part: jobTitle(what) }], runs: 'in the background; the one result comes back to this thread by itself' })
    },
  })
}

export const RUNNING_JOB_TOOLS: readonly string[] = ['steer', 'stop']

export function steerTool(paths: VaultPaths, host: AssignHost, changed: () => void): AgentTool {
  return {
    name: 'steer', effect: 'act', acts: false,
    facts: true,
    description: 'Change a running job: add joins parts, replace swaps the parts job names, an empty replace takes them off, tell is one line to every part at work.',
    argsSchema: { type: 'object', required: ['ask'], properties: { job: who, ask: who, add: changes, replace: changes, tell: who } },
    async run(args) {
      const add = rows(args['add']).map(partOf).map(briefed), replacing = Array.isArray(args['replace']), swaps = rows(args['replace']).map(partOf), replace = swaps.filter(part => part.brief), off = swaps.find(part => !part.brief)
      const tell = said(args['tell'], 300)
      if (!add.length && !replacing && !tell) return nothing('nothing-to-change')
      if (add.length + replace.length > ASSIGN_MAX) return nothing('parts-count', { min: 1, max: ASSIGN_MAX })
      const jobs = await host.running(), given = said(args['job'], 60), row = off?.who || off?.covers || ''
      const name = given && (!row || jobs.some(one => one.parts.some(m => named(m, given)))) ? given : row
      const fits = name ? jobs.filter(one => one.parts.some(m => named(m, name))) : jobs, job = (fits.length || add.length || replacing ? fits : jobs)[0]
      if (!job) return jobs.length ? nothing('no-such-part', { named: name, running: runningNow(jobs.flatMap(one => one.parts)) }) : nothing('no-open-job')
      const card = String(args['ask'] ?? '').trim().slice(0, 1500)
      if (replacing && !replace.length && !name) return nothing('replace-names-no-part', { running: runningNow(job.parts) })
      const plan = add.length || replacing ? await assignPlan(paths, host, changed, card, [...replace, ...add], undefined, job, replacing ? m => !name || named(m, name) : undefined, replace) : '{}'
      const out = typeof plan === 'string' ? plan : await assignApply(paths, host, plan)
      return tell ? JSON.stringify({ ...JSON.parse(out) as object, told: await job.tell(tell) }) : out
    },
  }
}

export function stopTool(stopAll: () => Promise<string[]>): AgentTool {
  return {
    name: 'stop', effect: 'act', acts: false,
    facts: true,
    description: 'Stop every job here now, teammates included.',
    argsSchema: { type: 'object', properties: {} },
    run: async () => JSON.stringify({ stopped: await stopAll() }),
  }
}
