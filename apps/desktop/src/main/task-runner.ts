import { peerJob } from './part-tools.js'
import { followUp, leaveNote, readingFollowUps } from './midstream-followup.js'
import { takePartTrail } from './turn-state.js'
import { whenReady } from './answer.js'
import { withModelCallContext } from './model-call-metrics.js'
import { lendingSlot, waitLine } from './worker-pool.js'
import { ipcMain } from 'electron'
import {
  appendBotTurn,
  inboxFile,
  keptTurn,
  moveBotTurnLast,
  recoverInbox,
  replaceBotTurn,
  inboxBots,
  backgroundOpen,
  claimNext,
  enqueue,
  finish,
  inboxTurnKey,
  openItems,
  park,
  owedTask,
  owedItemId,
  requeueClaimed,
  resumeItem,
  EngineCallError,
  EMPTY_REPLY,
  classifyEngineError,
  type EngineErrorKind,
  WAITING_ON_TEAM_LOG,
  closeJob,
  jobOpen,
  handedBackYet,
  dueOwed,
  resultKey,
  jobParts,
  lateOwed,
  lateShown,
  markTold,
  transitionJob,
  type JobEvent,
  resultOwed,
  toldBy,
  scheduledTurn,
  setAside,
  continuationPrompt,
  createTask,
  findPlaybook,
  hostOf,
  listTasks,
  localDay,
  logTask,
  noteDone,
  playbookContext,
  readBotTranscript,
  recordPlaybook,
  restartJob,
  teamFiles,
  oneOfEach,
  requestFiles,
  ROUTINE_CARD_TTL_MS,
  routineCardExpired,
  jobSpent,
  TASK_MAX_TURNS,
  rootLeft,
  rootOf,
  personStarted,
  backKey,
  dropRequests,
  retext,
  peerItemId,
  briefKey,
  shownBrief,
  peerHistory,
  partOpen,
  inboxItem,
  HOLD_DEFER_MS,
  pass,
  spoke,
  loadBots,
  peerRestart,
  replyItemId,
  partWindowMs,
  TEAM_ANSWER_MS,
  updateTask,
  withoutReplies,
  withoutSecrets,
  type DelegatedTask,
  type HandBack,
  type JobDraft,
  type PeerBack,
  type TeamMember,
  type Persona,
  type FileCard,
  type InboxItem,
  type InboxKind,
  type MeaningScores,
  type ReviewRule,
  type TurnStep,
  type VaultPaths,
  jobBoard,
  causeOfKind,
  requestEnd,
  type PartCause,
  type RequestEnd,
} from 'core'
import { messageWords } from 'core/src/attached-names'
import { isRoom } from '../shared/rooms.js'
import { readsKorean } from '../shared/reads-korean.js'
import type { ChatRequestDto, EngramEvent } from '../shared/types.js'
import type { Ask } from './page-actions.js'
import type { PartCards } from './team-runner.js'
import { flog } from './flog.js'
import { stopAsked } from './locale/stop-words.js'
import { READ_CARD } from './read-card.js'
import { allowedByRule, readRules, reviewAction } from './review-gate.js'
import { askedIn, closingLang, ENDED_LOG, helperIn, taskLimitMessage } from './task-closing.js'
import { roomFloor } from './room-floor.js'
import { signInMessage, usageLimitMessage } from './usage-limit.js'
import { botChannel, place, placeOf, workChannel, workChannel as placeFor } from '../shared/place.js'
import { cardFate, DELETE_CARD } from '../shared/task-waits.js'

const FIXED_KEY = /^(sign-in|usage):/

export interface PeerTurn { at: string; from: { id: string; name: string }; part: Partial<TeamMember> & Pick<TeamMember, 'brief'>; goal: string; language: string; board: string; window: number; hop: number }
export interface TurnOutcome { cause?: PartCause; passed?: true; delegated?: true; handBack?: HandBack; firstKey?: string; delivered?: boolean; unkept?: true; tokensUsed?: number; budgetExhausted?: boolean; answer: string; asked: boolean; unfinished: boolean; unfinishedReason?: string; steps: number; trail?: TurnStep[]; errored?: string; files?: FileCard[]; said?: string }
export interface RoomTurn { id: string; turn?: string; unaddressed?: true }
export interface TaskTurn { room?: RoomTurn; peer?: PeerTurn; teammate?: Persona; asked?: string; report?: true; waits?: true; tokenBudget?: number; context?: string; quiet?: boolean; background?: true; forPerson?: true; stored?: true; ask?: string }
export type AcceptKind = Extract<InboxKind, 'user' | 'scheduled'>
export interface Accepted { queued: boolean; id?: string; started: Promise<void>; done: Promise<void> }
type Reason = Parameters<typeof continuationPrompt>[1]
const AUTO_CONTINUE_MAX = 3
const STEPS_KEPT = 12
const serves = (item: InboxItem, job: string, part: string): boolean => item.kind === 'bot' && item.thread?.job === job && item.thread.part === part
const YIELD_MS = 2_000
const savedFile = (text = '') => /\]\(engram-artifact:/.test(text)
const WORTH_KEEPING_STEPS = 3
const exactKey = (url: string, words: string) => `${url}\n${words}`
const kindOf = (url: string, words: string): string => {
  if (!url.startsWith('file:')) return exactKey(url, words)
  try { const u = new URL(url); return u.hash === READ_CARD ? url : `file://${u.host}${u.hash ? '#' : ''}` } catch { return exactKey(url, words) }
}

export function taskRunner(deps: {
  paths: VaultPaths
  send(request: ChatRequestDto, turn?: TaskTurn): Promise<void>
  outcome(channel: string): TurnOutcome | undefined
  abort(channel: string): void
  stop(channel: string, said: string): Promise<boolean>
  broadcast(event: EngramEvent): void
  remember(text: string): Promise<void>
  deliver(channel: string, text: string, asked?: string, key?: string, files?: readonly FileCard[], allowed?: () => boolean, resend?: boolean, room?: RoomTurn, replace?: boolean): Promise<boolean>
  learn?(question: string, answer: string, goal: string): void
  notify(task: DelegatedTask): void
  meaning?: MeaningScores
  reviewRules?: () => Promise<readonly ReviewRule[]>
  now?: () => number
  closing?: () => boolean
  heardBy?(item: InboxItem, spoke: boolean): Promise<void>
  hasFile?: (attachment: string) => Promise<boolean>
  pageDown?(channel: string): string | undefined
  peer?: { state(job: string, part: string, state: 'working' | 'waiting'): Promise<void>; back(job: string, part: string, back: PeerBack): Promise<void>; stop(channel: string, running: boolean, task?: string): Promise<void> }
}) {
  const { paths } = deps
  const running = new Set<string>()
  const channels = new Set<string>()
  const thisRun = new Set<string>()
  const newTask = (goal: string, botId: string) => createTask(paths, goal, botId).then(task => { thisRun.add(task.id); return task })
  const closeRetries = new Map<string, ReturnType<typeof setTimeout>>()
  const said = new Map<string, string>()
  const acquire = (channel: string): boolean => {
    if (channels.has(channel)) return false
    channels.add(channel)
    return true
  }
  const release = (channel: string, shown = true) => {
    if (!channels.delete(channel)) return
    if (shown) deps.broadcast({ type: 'bot:working', channel, working: false })
    void pump(placeOf(channel)!.botId).catch(error => flog('inbox', error))
  }
  const live = new Map<string, ChatRequestDto>()
  const accepting = new Map<string, Promise<void>>()
  const current = new Map<string, InboxItem>()
  const briefs = new Map<string, PeerTurn['part']>()
  const pumping = new Map<string, Promise<unknown>>()
  const claiming = new Set<string>()
  const unsettled = new Set<string>()
  let started: Promise<void> | undefined
  const forPerson = (task: DelegatedTask) => !!task.question || task.approvals.some(a => !a.answer)
  const recover = async (): Promise<void> => {
    const tasks = await listTasks(paths)
    for (const task of tasks) if (!ENDED.includes(task.state)) await keepCards(task).catch(error => flog('tasks', error))
    for (const botId of await inboxBots(paths)) {
      const bot = { id: botId }
      try {
        const lostFiles = new Set<string>()
        const found = await recoverInbox(paths, bot.id, async () => {
          const turns = await readBotTranscript(paths, bot.id, Infinity)
          for (const file of new Set(turns.flatMap(turn => turn.inbox ? turn.attachments ?? [] : []))) if (!await deps.hasFile?.(file)) lostFiles.add(file)
          return { turns, tasks, lostFiles, owed: task => task.state === 'waiting' && !forPerson(task) && resultOwed(task) }
        })
        if (!found.quarantined) continue
        flog('inbox', `recovered ${bot.id}: ${found.recovered.length} rebuilt, ${found.unresolved.length} unresolved, bytes kept at ${found.quarantined}`)
        for (const lost of found.unresolved) {
          const turn = await keptTurn(paths, bot.id, inboxTurnKey(lost.id))
          if (!turn) continue
          const marked: typeof turn = { ...turn, text: messageWords(turn.text, turn.attachments), unresolved: true }
          delete marked.inbox
          const left = turn.attachments?.filter(file => !lostFiles.has(file)) ?? []
          if (left.length) marked.attachments = left; else delete marked.attachments
          await replaceBotTurn(paths, bot.id, inboxTurnKey(lost.id), marked)
        }
        unread.delete(bot.id)
        inboxChanged(bot.id)
      } catch (error) { flog('inbox', `${inboxFile(paths, bot.id)} was left as it is: ${error instanceof Error ? error.message : String(error)}`) }
    }
  }
  const start = (): Promise<void> => started ??= recover().catch(error => flog('inbox', error)).then(() => requeueClaimed(paths)).then(async moved => { for (const item of moved) if (item.state === 'queued') unsettled.add(item.botId); else await lostRequest(item) }, error => flog('inbox', error)).then(async () => unchain((await listTasks(paths)).filter(task => task.state === 'stopped').map(task => task.id))).catch(error => flog('inbox', error))
  const unread = new Map<string, { key: string; text: string }[]>()
  const resolveUnread = async (botId: string, text: string): Promise<void> => {
    const marked = unread.get(botId) ?? (await readBotTranscript(paths, botId, Infinity)).flatMap(turn => turn.unresolved && turn.key ? [{ key: turn.key, text: messageWords(turn.text, turn.attachments).trim() }] : [])
    unread.set(botId, marked.filter(one => one.text !== text))
    for (const one of marked) {
      const turn = one.text === text && await keptTurn(paths, botId, one.key)
      if (!turn) continue
      const read = { ...turn }
      delete read.unresolved
      await replaceBotTurn(paths, botId, one.key, read)
    }
  }
  const inboxChanged = (botId: string): void => deps.broadcast({ type: 'inbox:changed', botId })
  const ENDED = ['done', 'failed', 'stopped']
  const peerDone = async (to: { botId: string; job: string; part: string; attempt?: number }, reply: RequestEnd): Promise<void> => {
    const added = await enqueue(paths, { id: replyItemId(to.job, to.part, to.attempt), botId: to.botId, kind: 'bot_reply', text: '', replyTo: { botId: to.botId, job: to.job, part: to.part, ...(to.attempt ? { attempt: to.attempt } : {}) }, reply })
    if (added.ok && !added.existing) void pump(to.botId).catch(error => flog('inbox', error))
  }
  const lostRequest = async (item: InboxItem): Promise<void> => {
    if (item.kind === 'bot' && item.thread && item.replyExpected !== false) await peerDone({ botId: item.thread.path.at(-1)!, job: item.thread.job, part: item.thread.part, ...(item.thread.attempt ? { attempt: item.thread.attempt } : {}) }, item.state === 'dropped' ? { state: 'stopped' } : { state: 'failed', cause: 'other' })
  }
  const unchain = async (jobs: readonly string[], parts?: readonly string[]): Promise<void> => {
    if (!jobs.length || parts?.length === 0) return
    const { dropped, running } = await dropRequests(paths, jobs, new Date(), parts)
    for (const item of dropped) inboxChanged(item.botId)
    const works = (channel: string, task?: DelegatedTask): boolean => { const item = current.get(channel); return !!item && (task ? item.taskId === task.id || item.id === task.inbox : running.some(one => one.id === item.id)) }
    const next: string[] = []
    for (const task of (await listTasks(paths)).filter(t => t.from && jobs.includes(t.from.job) && (!parts || parts.includes(t.from.part)) && !ENDED.includes(t.state))) {
      const channel = channelOf(task), live = works(channel, task)
      if (live) stopped.add(channel)
      await edit(task.id, t => { closeJob(t, 'stopped', 'Stopped: the job it was part of was stopped.') })
      await deps.peer?.stop(channel, live, task.id)
      next.push(task.id)
    }
    for (const item of running) { const channel = placeFor(item); if (works(channel) && stopped.has(channel) === false) { stopped.add(channel); await deps.peer?.stop(channel, true) } }
    await unchain(next)
  }
  const home = async (task: DelegatedTask | undefined): Promise<void> => {
    const reply = task?.from && requestEnd(task)
    if (reply) await peerDone(task.from!, reply).catch(error => flog('inbox', error))
  }
  const giveUp = (t: JobDraft, line: string, why: { as?: 'nothing'; cause?: PartCause; line?: string } = {}): void => {
    const down = why.as || why.cause ? undefined : deps.pageDown?.(channelOf(t)), said = (why.line ?? down)?.replace(/\s+/g, ' ').trim()
    t.gaveUp = why.as ? { as: 'nothing' } : { as: 'failed', cause: why.cause ?? (down ? 'page-tool' : 'other'), ...(said ? { line: said } : {}) }
    closeJob(t, 'stopped', line)
  }
  const failedWith = (error: unknown): { cause?: PartCause; line: string } => {
    const line = error instanceof Error ? error.message : String(error), cause = causeOfKind(error instanceof EngineCallError ? error.kind : classifyEngineError(line))
    return { ...(cause === 'other' ? {} : { cause }), line }
  }
  const closeKey = (task: DelegatedTask, covers: readonly string[]): string => {
    const tries = (task.team?.members ?? []).reduce((sum, m) => sum + (covers.includes(m.id) && m.peer ? m.attempts?.length ?? 0 : 0), 0)
    return `${task.id}:${covers.length ? [...covers].sort().join(',') : 'lead'}${tries ? `#${tries}` : ''}`
  }
  const watched = new Map<string, { started(): void; ended(error?: unknown): void }[]>()
  const watch = (id: string): Pick<Accepted, 'started' | 'done'> => {
    const holder: { started(): void; ended(error?: unknown): void } = { started: () => undefined, ended: () => undefined }
    const seen = { started: new Promise<void>(resolve => { holder.started = resolve }), done: new Promise<void>((resolve, reject) => { holder.ended = error => error === undefined ? resolve() : reject(error) }) }
    seen.done.catch(() => undefined)
    watched.set(id, [...(watched.get(id) ?? []), holder])
    return seen
  }
  const queuedAfter = async (botId: string, id: string, seen: Pick<Accepted, 'started' | 'done'>): Promise<Accepted> => ({ queued: (await pump(botId))?.id !== id && !!watched.get(id), id, ...seen })
  const owe = async (task: Pick<DelegatedTask, 'id' | 'botId'>, quiet = false): Promise<Accepted> => {
    const id = owedItemId(task.id)
    if (current.get(botChannel(task.botId))?.id === id) { owedAgain.add(id); return { queued: true, id, started: Promise.resolve(), done: Promise.resolve() } }
    const added = await enqueue(paths, { id, botId: task.botId, kind: 'bot_reply', text: '' })
    if (!added.ok) return { queued: false, started: Promise.resolve(), done: Promise.resolve() }
    return quiet ? { queued: true, id, started: Promise.resolve(), done: Promise.resolve() } : queuedAfter(task.botId, added.item.id, watch(added.item.id))
  }
  const oweSoon = (task: Pick<DelegatedTask, 'id' | 'botId'>): void => { void owe(task).catch(error => flog('inbox', error)) }
  const setState = (task: DelegatedTask, state: 'queued' | 'running' | 'waiting'): void => { Object.assign(task, transitionJob(task, { type: 'state', state })) }
  const parked = (task: DelegatedTask, owed: ReadonlySet<string>) => task.state === 'waiting' && !task.question && (jobOpen(task) || resultOwed(task) || owed.has(owedItemId(task.id)))
  const owedIn = async (botId: string): Promise<Set<string>> => new Set((await openItems(paths, botId)).map(item => item.id))
  const retried = new Set<string>()
  const rest = (t: DelegatedTask, line: string, reportFailed: boolean): void => {
    const again = resultOwed(t) && !(reportFailed && retried.has(t.id))
    if (!again && t.team?.members.some(m => m.state === 'waiting')) { setState(t, 'waiting'); logTask(t, 'Waiting for your answer'); return }
    if (!again && (resultOwed(t) || !jobOpen(t))) { closeJob(t, 'delivered', line); return }
    if (again && reportFailed) retried.add(t.id)
    setState(t, 'waiting'); t.awaitingEmployees = true; logTask(t, WAITING_ON_TEAM_LOG)
    if (again && !jobOpen(t) && !t.team?.members.some(m => m.state === 'waiting')) oweSoon(t)
  }
  const failedOnce = new Set<string>()
  const failRow = async (id: string, said: string, kind?: EngineErrorKind): Promise<DelegatedTask | undefined> => {
    failedOnce.delete(id)
    const task = (await listTasks(paths)).find(t => t.id === id)
    if (!task) return undefined
    if (kind) {
      const by = task.room ? { id: task.botId, name: (await loadBots(paths)).find(bot => bot.id === task.botId)?.name.trim() ?? '' } : undefined
      await appendBotTurn(paths, task.room ?? task.botId, { role: 'assistant', text: withoutSecrets(said, task.goal), at: new Date().toISOString(), error: true, errorKind: kind, ...(by ? { by } : {}) })
      deps.broadcast({ type: 'chat:error', channel: channelOf(task), message: said, kind })
    }
    return edit(id, t => { if (t.state !== 'running' && t.state !== 'queued') return; for (const event of [{ type: 'close-needed', key: `${id}:failed`, covers: [] }, { type: 'drafting' }, { type: 'draft-ready', draft: '', final: true }, { type: 'delivered' }, { type: 'terminal', state: 'failed' }] satisfies JobEvent[]) Object.assign(t, transitionJob(t, event)); logTask(t, `Failed: ${said}`) })
  }
  const silent = (t: DelegatedTask): void => { if (jobOpen(t) || resultOwed(t)) rest(t, ENDED_LOG, false); else closeJob(t, 'failed', ENDED_LOG) }
  const stopped = new Set<string>()
  const floor = roomFloor()
  const stops = new Map<string, number>()
  const born = new Map<string, number>()
  const owedAgain = new Set<string>()
  const waiting = new Map<string, number>()
  const owners = new Map<string, string>()
  const approved = new Map<string, { url: string; words: string }[]>()
  const approvalScopes = new Map<string, Map<string, string>>()
  const alwaysFor = new Map<string, Set<string>>()
  const declined = new Map<string, Set<string>>()
  const refusedThisTurn = new Set<string>()
  const trails = new Map<string, TurnStep[]>()
  const continuations = new Map<string, { count: number; reason: string }>()
  const held = new Map<string, Map<string, { url: string; words: string }[]>>()
  const newCard = (t: DelegatedTask, url: string, words: string) => { const id = `a-${Date.now().toString(36)}-${t.approvals.length}`; t.approvals.push({ id, words, host: hostOf(url) ?? '', url, at: new Date().toISOString() }); return id }
  const keep = (id: string, a: { url: string; words: string; answer?: string }) => {
    if (a.answer === 'approve-task' && a.url !== DELETE_CARD) alwaysFor.set(id, (alwaysFor.get(id) ?? new Set()).add(kindOf(a.url, a.words)))
    if (a.answer === 'decline') declined.set(id, (declined.get(id) ?? new Set()).add(exactKey(a.url, a.words)))
  }
  const covered = (t: DelegatedTask, url: string, words: string) => !!alwaysFor.get(t.id)?.has(kindOf(url, words)) || (url.startsWith('file:') && t.approvals.some(a => a.answer === 'approve-task' && !(t.record?.resumedAt && a.at < t.record.resumedAt) && kindOf(a.url, a.words) === kindOf(url, words)))
  const refused = (t: DelegatedTask, url: string, words: string) => !!declined.get(t.id)?.has(exactKey(url, words)) || t.approvals.some(a => a.answer === 'decline' && a.settled && a.url === url && a.words === words)
  const blocker = (t: DelegatedTask, url: string, words: string) => url.startsWith('file:') ? t.approvals.find(a => !a.answer && !a.settled && (a.url !== url || a.words !== words) && kindOf(a.url, a.words) === kindOf(url, words)) : undefined
  const hold = (id: string, cardId: string, url: string, words: string) => { const byCard = held.get(id) ?? new Map<string, { url: string; words: string }[]>(); byCard.set(cardId, [...(byCard.get(cardId) ?? []).filter(h => h.url !== url || h.words !== words), { url, words }]); held.set(id, byCard) }
  const changed = () => deps.broadcast({ type: 'tasks:changed' })
  const channelOf = workChannel
  const roomOf = async (task: DelegatedTask): Promise<RoomTurn | undefined> => { if (!task.room) return undefined; const turn = task.inbox ? (await inboxItem(paths, task.botId, task.inbox))?.turn : undefined; return { id: task.room, ...(turn ? { turn } : {}) } }
  const prepareClose = async (id: string, draft: string, covers: readonly string[], files: readonly FileCard[] = [], asked?: string, fixedKind?: 'limit' | 'usage' | 'sign-in', final = true, keyOverride?: string): Promise<void> => {
    await updateTask(paths, id, task => {
      if (task.state === 'stopped' || task.close?.phase === 'ready') return
      const key = keyOverride ?? (fixedKind ? `${id}:${fixedKind}` : closeKey(task, covers))
      Object.assign(task, transitionJob(task, { type: 'close-needed', key, covers: [...covers] }))
      if (task.close?.phase === 'needed') Object.assign(task, transitionJob(task, { type: 'drafting' }))
      if (task.close?.phase !== 'drafting') return
      Object.assign(task, transitionJob(task, { type: 'draft-ready', draft, said: said.get(id), fixedKind, files: fixedKind ? teamFiles(task, true) : [...files], asked, final }))
    })
  }
  const deliverClose = async (id: string): Promise<boolean> => {
    const task = (await listTasks(paths)).find(one => one.id === id)
    if (!task?.close || task.close.phase !== 'ready' || task.state === 'stopped') return false
    const ready = task.close, room = await roomOf(task), row = ready.covers.length && !ready.fixedKind ? resultKey(id) : undefined
    if (room) await floor.take(room.id, task.botId, true)
    const delivered = task.from && !ready.fixedKind ? true : await deps.deliver(channelOf(task), ready.draft ?? '', ready.asked, row ?? ready.key, ready.files, () => !stopped.has(channelOf(task)), ready.fixedKind === 'sign-in', room, !!row).then(async kept => { if (kept && room) await spoke(paths, room.id, task.botId); return kept }).catch((error: unknown) => { retryReady(id); throw error }).finally(() => { if (room) floor.leave(room.id, task.botId) })
    if (!delivered) { if (!stopped.has(channelOf(task))) retryReady(id); return false }
    await updateTask(paths, id, current => {
      if (current.close?.key !== ready.key || current.close.phase !== 'ready' || current.state === 'stopped') return
      Object.assign(current, transitionJob(current, { type: 'delivered' }))
      if (ready.final && !ready.fixedKind) markTold(current, ready.covers)
      current.answered = true
      current.result = ready.draft
      if (ready.draft) noteDone(current, 'answer', ready.draft)
      if (!ready.final) { setState(current, 'running'); return }
      if (ready.fixedKind) { closeJob(current, 'failed', 'Done'); return }
      if (lateOwed(current)) lateShown(current, task)
      if (jobOpen(current) || resultOwed(current) || current.team?.members.some(m => m.state === 'waiting') || current.question || current.approvals.some(a => !a.answer)) {
        setState(current, 'waiting')
        if (jobOpen(current) || resultOwed(current)) current.awaitingEmployees = true
      } else closeJob(current, 'delivered', 'Done')
    })
    changed()
    await home((await listTasks(paths)).find(one => one.id === id))
    return true
  }
  const retryDelays = new Map<string, number>()
  function retryReady(id: string): void {
    if (closeRetries.has(id)) return
    const delay = retryDelays.get(id) ?? 1000
    retryDelays.set(id, Math.min(delay * 2, 30_000))
    const timer = setTimeout(() => {
      closeRetries.delete(id)
      void deliverClose(id).then(async delivered => { if (delivered) { retryDelays.delete(id); await finished((await listTasks(paths)).find(one => one.id === id)) } }).catch(error => flog('tasks', error))
    }, delay)
    timer.unref()
    closeRetries.set(id, timer)
  }
  const unavailableClose = async (id: string, error: unknown): Promise<boolean> => {
    const kind = error instanceof EngineCallError ? error.kind : classifyEngineError(error instanceof Error ? error.message : String(error))
    if (kind !== 'auth' && kind !== 'quota') return false
    const task = (await listTasks(paths)).find(one => one.id === id)
    if (!task || task.state === 'stopped') return false
    if (task.close?.phase === 'delivered' && task.result?.trim() && !jobOpen(task) && !resultOwed(task)) { await edit(id, t => { closeJob(t, 'delivered', 'Done') }); return true }
    const korean = closingLang([], task.goal) === 'ko'
    const fixedKind = kind === 'auth' ? 'sign-in' : 'usage'
    const lastGood = (await readBotTranscript(paths, task.room ?? task.botId, Infinity)).filter(one => one.role === 'assistant' && !one.progress && !one.error && !one.event && !one.card && !FIXED_KEY.test(one.key ?? '')).at(-1)
    await prepareClose(id, fixedKind === 'sign-in' ? signInMessage(korean) : usageLimitMessage(korean), [], [], undefined, fixedKind, true, `${fixedKind}:${lastGood?.id ?? lastGood?.at ?? 'start'}`)
    await deliverClose(id)
    return true
  }
  const retryClose = async (id: string, covers: readonly string[] = []): Promise<boolean> => {
    const task = await updateTask(paths, id, (current, tasks) => {
      const key = closeKey(current, covers)
      if (current.state === 'stopped' || current.close?.phase === 'ready' || current.close?.phase === 'delivered' && current.close.key === key) return
      if (!current.close || current.close.phase === 'delivered') Object.assign(current, transitionJob(current, { type: 'close-needed', key, covers: [...covers] }))
      if (current.close?.phase === 'needed') Object.assign(current, transitionJob(current, { type: 'drafting' }))
      if (current.close?.phase === 'drafting') setState(current, jobSpent(current, tasks) ? 'waiting' : 'running')
    })
    if (task?.state === 'running' && task.close?.phase === 'drafting') return true
    if (task?.close?.phase === 'drafting') {
      await prepareClose(id, taskLimitMessage(closingLang([], task.goal) === 'ko'), covers, [], undefined, 'limit')
      await deliverClose(id)
    }
    return false
  }
  const cardRows = new Map<string, string>()
  const keepCards = async (t: DelegatedTask | undefined): Promise<void> => {
    for (const a of t?.approvals ?? []) {
      const key = `card:${t!.id}:${a.id}`, fate = cardFate(t!, a)
      if (cardRows.get(key) === (fate ?? 'open')) continue
      const card = { task: t!.id, id: a.id, words: a.words, url: a.url, host: a.host, ...(fate ? { fate } : {}) }
      const kept = await keptTurn(paths, t!.botId, key)
      if (!kept) await appendBotTurn(paths, t!.botId, { role: 'assistant', text: '', at: a.at, key, card })
      else if (fate && !kept.card?.fate) await replaceBotTurn(paths, t!.botId, key, { ...kept, card })
      cardRows.set(key, fate ?? 'open')
      if (!fate && background(t!) && !expiring.has(key)) {
        expiring.add(key)
        setTimeout(() => void expireCards(t!.id).catch(error => flog('tasks', error)), Math.max(0, Date.parse(a.at) + ROUTINE_CARD_TTL_MS - (deps.now ?? Date.now)()))
      }
    }
  }
  const expiring = new Set<string>()
  const background = (t: DelegatedTask): boolean => !!(t.scheduled || t.from || t.lent && isRoom(t.room ?? t.botId))
  const expire = (t: JobDraft): void => {
    if (!background(t) || !['queued', 'running', 'waiting'].includes(t.state)) return
    const due = t.approvals.filter(a => !a.answer && !a.settled && routineCardExpired(a.at, (deps.now ?? Date.now)()))
    for (const a of due) Object.assign(a, { answer: 'decline', settled: true, ended: 'expired' })
    if (due.length) logTask(t, 'Approval card expired after 30 minutes')
  }
  const expireCards = async (id: string): Promise<void> => {
    let ready = false
    await edit(id, t => { ready = t.state === 'waiting' && !t.question && t.approvals.every(a => !!a.answer); if (ready) setState(t, 'queued') })
    if (ready) await carryOn(id, 'approved')
  }
  const edit = async (id: string, change: (task: JobDraft, tasks: readonly DelegatedTask[]) => void) => {
    if (deps.closing?.()) return undefined
    const task = await updateTask(paths, id, (t, all) => { expire(t); change(t, all) })
    await keepCards(task)
    changed()
    await home(task)
    return task
  }

  const handedOut = (task: DelegatedTask): boolean => jobParts(task).some(part => !part.own)
  async function turn(id: string, request: ChatRequestDto, extra?: TaskTurn, told: readonly string[] = []): Promise<DelegatedTask | undefined> {
    let capped = false
    const started = await edit(id, (t, tasks) => {
      if (stopped.has(channelOf(t)) || !['queued', 'running', 'waiting'].includes(t.state)) { closeJob(t, 'stopped', stopped.has(channelOf(t)) ? 'Stopped by you' : 'Stopped: it had already ended.'); return }
      if (extra?.report && handedOut(t) ? t.turns >= TASK_MAX_TURNS : jobSpent(t, tasks)) { capped = true; return }
      setState(t, 'running'); if (t.close?.phase === 'drafting') Object.assign(t, transitionJob(t, { type: 'drafting' })); if (!extra?.waits) delete t.question; t.turns++
    })
    if (capped && started) {
      await edit(id, t => { delete t.question })
      await prepareClose(id, taskLimitMessage(closingLang([], started.goal) === 'ko'), extra?.report ? told : [], [], undefined, 'limit')
      await deliverClose(id)
      return (await listTasks(paths)).find(t => t.id === id)
    }
    if (!started || started.state !== 'running' || stopped.has(channelOf(started))) return started
    if (extra?.quiet) deps.broadcast({ type: 'bot:continue', channel: channelOf(started), botId: started.botId })
    const earlier = trails.get(id) ?? []
    refusedThisTurn.delete(id)
    const all = await listTasks(paths), peer = started.from && !extra?.report ? await peerTurn(started, all) : undefined
    const job = peer && await peerJob(paths, started.botId, peer), asked = job ? { ...request, message: job.task } : request
    if (peer) briefs.set(peerItemId(started.from!.job, started.from!.part), peer.part)
    const sent = withModelCallContext({ channel: channelOf(started), task: id, turn: started.turns, purpose: 'task' }, () => deps.send(asked, Object.defineProperties<TaskTurn>({}, { ...Object.getOwnPropertyDescriptors(extra ?? {}), ...(peer && job ? { peer: { value: peer, enumerable: true }, teammate: { value: job.persona, enumerable: true } } : {}), ...(current.get(channelOf(started))?.kind === 'user' ? {} : { background: { value: true as const, enumerable: true }, ...(personStarted(started, all) ? { forPerson: { value: true as const, enumerable: true } } : {}) }), ...(extra?.report && handedOut(started) ? {} : { tokenBudget: { value: rootLeft(all, rootOf(started)), enumerable: true } }) })))
    await sent.finally(async () => {
      const kinds = peer ? takePartTrail(peer.at) : []
      if (kinds.length) await updateTask(paths, id, t => { t.steps = [...t.steps ?? [], ...kinds].filter((kind, at, every) => kind !== every[at - 1]).slice(-STEPS_KEPT) })
    })
    if (peer) briefs.delete(peerItemId(started.from!.job, started.from!.part))
    const refused = refusedThisTurn.delete(id)
    approved.set(id, (approved.get(id) ?? []).filter(grant => !grant.url.startsWith('engram://app/')))
    const ended = deps.outcome(request.channel ?? ''), outcome = peer && ended ? { ...ended, unfinished: false } : ended
    said.set(id, [said.get(id), request.message, outcome?.said].filter(Boolean).join('\n'))
    const trail = [...earlier, ...(outcome?.trail ?? [])]
    trails.set(id, trail)
    const down = peer && !(outcome?.handBack ?? started.handBack)?.items.some(item => item.sources.some(source => !/^https?:\/\//.test(source))) && !outcome?.asked ? deps.pageDown?.(channelOf(started)) : undefined
    const visible = !down && !!outcome && !outcome.unkept && !outcome.asked && !outcome.errored && !!outcome.answer.trim()
    const failedTurn = !extra?.report && (!outcome || !!outcome.errored || !outcome.answer.trim() && !outcome.unfinished && !outcome.asked && !outcome.passed && !outcome.delegated)
    if (visible) failedOnce.delete(id)
    const spoke = visible && (!outcome.unfinished || outcome.delivered === true) && !outcome.budgetExhausted
    await edit(id, t => {
      if (t.from && outcome?.files?.length) t.saved = oneOfEach([...t.saved ?? [], ...outcome.files])
      if (t.state !== 'running') return
      t.tokensUsed = (t.tokensUsed ?? 0) + Math.max(0, outcome?.tokensUsed ?? 0)
      t.work = (t.work ?? 0) + (outcome?.steps ?? 0)
      if (outcome?.handBack && !down) t.handBack = outcome.handBack
    })
    let delivered = false
    if (visible) {
      await prepareClose(id, outcome.answer, spoke && extra?.report ? told : [], outcome.files, extra?.asked, undefined, spoke, outcome.firstKey ?? (!spoke ? `${id}:turn:${started.turns}` : started.from && outcome.handBack ? backKey(started.from.job, started.from.part) : undefined))
      delivered = await deliverClose(id) && spoke
    }
    let retry = false, failNow = false
    const after = await edit(id, (t, tasks) => {
      const spent = jobSpent(t, tasks)
      if (spoke) t.answered = true
      if (extra?.report && delivered && lateOwed(t)) lateShown(t, started)
      if (t.state !== 'running') return
      if (stopped.has(channelOf(t))) { closeJob(t, 'stopped', 'Stopped by you'); return }
      if (t.from && !visible && !outcome?.asked && t.approvals.every(a => a.answer) && !jobOpen(t) && !resultOwed(t)) { giveUp(t, 'Ended without a result; the sender is told.', t.handBack && !down ? { as: 'nothing' } : outcome?.cause && !t.handBack ? { cause: outcome.cause } : { ...(down ? { cause: 'page-tool' as const } : {}), ...(outcome?.errored ?? down ? { line: outcome?.errored ?? down } : {}) }); return }
      const before = t.result
      if (outcome) t.result = outcome.answer
      if (delivered) noteDone(t, 'answer', outcome?.answer ?? '')
      delete t.awaitingEmployees
      const pending = t.approvals.filter((a) => !a.answer)
      if ((outcome?.passed || outcome?.delegated) && !outcome.answer.trim() && !jobOpen(t) && !t.close) { for (const event of [{ type: 'close-needed', key: `${id}:${outcome.passed ? 'pass' : 'joined'}`, covers: [] }, { type: 'drafting' }, { type: 'draft-ready', draft: '', final: true }, { type: 'delivered' }, { type: 'terminal', state: 'done' }] satisfies JobEvent[]) Object.assign(t, transitionJob(t, event)); logTask(t, outcome.passed ? 'Passed; nothing to add.' : 'Its work joined the job open in this room.') }
      else if ((!outcome || outcome.errored || !outcome.answer.trim() && !outcome.unfinished || extra?.report && (outcome.asked || outcome.unkept)) && !pending.length && !t.question && !(t.answered && t.result?.trim() && !resultOwed(t) && !jobOpen(t)) && (!jobOpen(t) || t.team?.members.some(m => m.friend && m.late)) && !t.team?.members.some(m => m.state === 'waiting')) {
        if (failedTurn && failedOnce.has(id)) failNow = true
        else { if (failedTurn) failedOnce.add(id); retry = true; setState(t, 'running') }
      }
      else if (!extra?.report && (outcome?.asked || t.question)) { setState(t, 'waiting'); t.question = outcome?.asked ? outcome.answer : t.question; logTask(t, 'Waiting for your answer') }
      else if ((extra?.report || (t.answered && before?.trim())) && (!outcome || !!outcome.errored || (!!extra?.report && (!!outcome.unkept || outcome.asked)) || (!outcome.answer.trim() && !outcome.unfinished))) { if (before !== undefined) t.result = before; continuations.delete(id); rest(t, 'Done; a later turn ended without a new answer after the answer.', !!extra?.report) }
      else if (!outcome) silent(t)
      else if (outcome.errored) closeJob(t, 'failed', `Failed: ${outcome.errored}`)
      else if (outcome.budgetExhausted && spent && t.close?.phase === 'delivered' && t.result?.trim() && !jobOpen(t) && !resultOwed(t) && !t.team?.members.some(m => m.state === 'waiting')) closeJob(t, 'delivered', 'Done')
      else if (outcome.budgetExhausted) setState(t, spent ? 'waiting' : 'running')
      else if (refused && outcome.unfinished) { setState(t, 'waiting'); logTask(t, 'You declined a command, so this turn stopped. Waiting for your next instruction.') }
      else if (pending.length) { setState(t, 'waiting'); logTask(t, `Waiting for your approval (${pending.length})`) }
      else if (t.approvals.some(a => a.answer && !a.settled)) { logTask(t, 'Continuing with your approval decisions') }
      else if (outcome.unfinished && !delivered) {
        const reason = (outcome.unfinishedReason || outcome.answer).trim()
        const previous = continuations.get(id)
        if (previous?.reason === reason || (previous?.count ?? 0) >= AUTO_CONTINUE_MAX) {
          setState(t, 'waiting')
          logTask(t, 'The turn ended with unfinished work; waiting for your next instruction.')
        } else {
          const count = (previous?.count ?? 0) + 1
          continuations.set(id, { count, reason })
          logTask(t, `Continuing unfinished work (${count}/${AUTO_CONTINUE_MAX})`)
        }
      } else if (!outcome.answer.trim() && !t.scheduled) silent(t)
      else if (t.team?.members.some(m => m.state === 'waiting')) { setState(t, 'waiting'); logTask(t, 'Waiting for your answer') }
      else { continuations.delete(id); rest(t, outcome.answer.trim() ? 'Done' : 'Done; nothing new to tell.', false) }
    })
    if (failNow && after) return failRow(id, outcome?.errored ?? EMPTY_REPLY, outcome?.errored ? undefined : 'crash')
    if (retry && after) { await retryClose(id, extra?.report ? told : []); return (await listTasks(paths)).find(t => t.id === id) }
    if (after?.state === 'waiting' && outcome?.budgetExhausted && jobSpent(after, await listTasks(paths))) {
      await prepareClose(id, taskLimitMessage(closingLang([], after.goal) === 'ko'), extra?.report ? told : [], [], undefined, 'limit')
      await deliverClose(id)
      return (await listTasks(paths)).find(t => t.id === id)
    }
    if (after?.state === 'waiting' && !forPerson(after) && resultOwed(after)) oweSoon(after)
    return after
  }

  async function peerTurn(task: DelegatedTask, tasks: readonly DelegatedTask[]): Promise<PeerTurn> {
    const from = task.from!, job = tasks.find(one => one.id === from.job), part = job?.team?.members.find(m => m.id === from.part)
    const sender = part?.givenBy?.botId ?? from.botId, name = (await loadBots(paths)).find(bot => bot.id === sender)?.name.trim() ?? ''
    return { at: `${from.job}/${from.part}`, from: { id: sender, name }, part: part ?? { brief: task.goal }, goal: job?.goal ?? task.goal, language: await askedIn(paths, job ?? task), board: job ? jobBoard(job, from.part) : '', window: job && part ? partWindowMs(job, part) : TEAM_ANSWER_MS, hop: from.hop }
  }

  const withScheduled = (task: DelegatedTask, line: string): string => task.scheduled ? `${scheduledTurn(task.context)}\n\n${line}` : line

  const nextReason = (task: DelegatedTask): Reason => task.approvals.some(a => a.answer && !a.settled) ? 'approved' : 'limit'

  async function takeDecisions(task: DelegatedTask): Promise<string> {
    const decided = task.approvals.filter(a => a.answer && !a.settled)
    for (const a of decided) keep(task.id, a)
    approved.set(task.id, decided.filter(a => a.answer === 'approve').map(a => ({ url: a.url, words: a.words })))
    await edit(task.id, t => { for (const a of t.approvals) if (decided.some(d => d.id === a.id)) a.settled = true })
    return decided.map(a => `- ${a.answer !== 'decline' ? 'Approved' : 'Declined'}: "${a.words}" on ${a.host} (${a.url})`).join('\n')
  }

  async function finished(task: DelegatedTask | undefined): Promise<void> {
    if (!task) return
    if (['done', 'failed', 'stopped'].includes(task.state)) { failedOnce.delete(task.id); retried.delete(task.id); approvalScopes.delete(task.id); alwaysFor.delete(task.id); held.delete(task.id); declined.delete(task.id); approved.delete(task.id); continuations.delete(task.id); said.delete(task.id) }
    const trail = trails.get(task.id) ?? []
    if (task.state !== 'waiting') trails.delete(task.id)
    if (['done', 'waiting', 'failed'].includes(task.state) && !parked(task, await owedIn(task.botId)) && !(task.scheduled && task.state === 'done' && !task.result?.trim())) {
      try { deps.notify(task) } catch (error) { flog('arrivals', error) }
    }
    if (task.state !== 'done' || !task.result) return
    await recordPlaybook(paths, task.goal, trail).catch((error) => flog('tasks', error))
    if ((task.work ?? 0) < WORTH_KEEPING_STEPS && !savedFile(task.result)) return
    await deps.remember([`Task finished ${localDay(new Date(task.updatedAt))}: ${withoutSecrets(task.goal, task.goal).slice(0, 400)}`, '', 'Result:', withoutSecrets(withoutReplies(task.result), task.goal).slice(0, 2000)].join('\n'))
      .catch((error) => flog('tasks', error))
  }

  async function proceed(id: string, reason: Reason, detail = ''): Promise<void> {
    if (running.has(id)) return
    running.add(id)
    let channel: string | undefined, why = reason
    try {
      let note = detail
      for (;;) {
        const task = (await listTasks(paths)).find((t) => t.id === id)
        if (task?.close?.phase === 'ready') { await deliverClose(id); return }
        if (!task || !['running', 'queued'].includes(task.state)) return
        channel ??= channelOf(task)
        if (stopped.has(channel)) return
        owners.set(channel, id)
        thisRun.add(id)
        if (why === 'approved' && task.approvals.some(a => a.answer && !a.settled)) note = await takeDecisions(task)
        const history = (await readBotTranscript(paths, task.botId)).filter(one => !one.error && !one.sent && !one.card).map((one) => ({ role: one.role, text: one.text }))
        const after = await turn(id, { engineId: '', botId: task.botId, channel, message: continuationPrompt(task, why, note, helperIn(await askedIn(paths, task))), history }, { quiet: true, asked: task.goal, ...(task.room ? { room: { id: task.room } } : {}), ...(task.scheduled ? { context: scheduledTurn(task.context) } : {}), ...(why === 'report' ? { report: true as const } : {}), ...(why === 'report' || why === 'restart' ? { waits: true as const } : {}) }, why === 'report' ? toldBy(task) : [])
        if (after?.state !== 'running') { await finished(after); return }
        why = after.close?.phase === 'drafting' ? why : nextReason(after); note = ''
      }
    } catch (error) {
      const cancelled = !!channel && stopped.has(channel)
      const existing = (await listTasks(paths)).find(t => t.id === id)
      if (!cancelled && existing?.close?.phase === 'delivered' && existing.result?.trim() && !jobOpen(existing) && !resultOwed(existing)) { await edit(id, t => { closeJob(t, 'delivered', 'Done') }); return }
      if (!cancelled && await unavailableClose(id, error)) return
      if (!cancelled && existing?.from && why !== 'report' && !ENDED.includes(existing.state)) { await finished(await edit(id, t => { giveUp(t, `Failed: ${error instanceof Error ? error.message : String(error)}`, failedWith(error)) })); return }
      const retriable = !cancelled && existing && (!jobOpen(existing) || existing.team?.members.some(m => m.friend && m.late)) && !existing.team?.members.some(m => m.state === 'waiting')
      const bounded = retriable && why !== 'report'
      if (bounded && failedOnce.has(id)) { await finished(await failRow(id, error instanceof Error ? error.message : String(error), error instanceof EngineCallError ? error.kind : classifyEngineError(error instanceof Error ? error.message : String(error)))); return }
      if (bounded) failedOnce.add(id)
      if (retriable && await retryClose(id, why === 'report' ? toldBy(existing) : [])) {
        running.delete(id)
        await proceed(id, why)
        return
      }
      const said = error instanceof Error ? error.message : String(error)
      const after = await edit(id, (t) => {
        if (t.close?.phase === 'ready') { Object.assign(t, transitionJob(t, { type: 'state', state: 'waiting' })); return }
        if (t.state !== 'running') return
        if (cancelled) closeJob(t, 'stopped', 'Stopped by you')
        else if (why === 'report' || (t.answered && t.result?.trim())) rest(t, `Done; a later turn failed after the answer: ${said}`, why === 'report')
        else closeJob(t, 'failed', `Failed: ${said}`)
      })
      await finished(after)
    } finally { running.delete(id); approved.delete(id) }
  }

  async function result(id: string): Promise<void> {
    const before = (await listTasks(paths)).find(t => t.id === id)
    if (!before) return
    if (before.close?.phase === 'ready') { await deliverClose(id); return }
    const channel = channelOf(before)
    if (stopped.has(channel) || (before?.state === 'waiting' && forPerson(before))) return
    const task = await edit(id, t => {
      if (t.state !== 'waiting' || forPerson(t)) return
      if ((backgroundOpen(t) ? dueOwed(t) : resultOwed(t) && (handedBackYet(t) || !jobOpen(t))) || !jobParts(t).length) setState(t, 'queued')
      else if (!jobOpen(t) && t.awaitingEmployees && !t.team?.members.some(m => m.state === 'waiting')) closeJob(t, 'delivered', 'Done; every part was already reported.')
    })
    if (task?.state === 'done') await finished(task)
    if (task?.state !== 'queued') return
    owners.set(channel, id)
    await proceed(id, 'report')
  }

  async function direct(item: InboxItem, request: ChatRequestDto, stored: boolean): Promise<void> {
    const botId = item.botId, channel = placeFor(item)
    let task: DelegatedTask | undefined
    let after: DelegatedTask | undefined
    try {
      const where = item.room ?? botId, history = (await listTasks(paths)).filter(t => t.botId === botId && (t.room ?? t.botId) === where)
      const open = await openItems(paths, botId), owed = new Set(open.map(one => one.id))
      const lined = (t: DelegatedTask): boolean => open.some(one => one.state === 'queued' && (one.taskId === t.id || one.id === t.inbox))
      const active = item.kind === 'user' ? history.filter(t => ['queued', 'running', 'waiting'].includes(t.state) && !parked(t, owed) && !lined(t)) : []
      for (const t of history) if (t.state === 'waiting' && !forPerson(t) && resultOwed(t)) oweSoon(t)
      const asked = active.find((t) => t.question)
      const resumed = asked ?? active.find(t => t.state === 'waiting' && t.approvals.every(a => a.answer))
      if (asked?.question) deps.learn?.(asked.question, request.message, asked.goal)
      for (const t of active) {
        if (t !== resumed) {
          const aside = await edit(t.id, (x) => { approvalScopes.delete(t.id); alwaysFor.delete(t.id); held.delete(t.id); declined.delete(t.id); approved.delete(t.id); if (!setAside(x, 'Set aside by a new message; its parts still get their result.')) closeJob(x, 'stopped', 'Replaced by a new message') })
          if (aside?.state === 'waiting' && resultOwed(aside)) oweSoon(aside)
        }
        if (t.inbox && t.inbox !== item.id) await finish(paths, botId, t.inbox, 'done', t.id)
      }
      task ??= resumed ?? await newTask(messageWords(request.message, request.attachments), botId)
      const thread = item.kind === 'bot' ? item.thread : undefined
      task = await edit(task.id, t => { t.inbox = item.id; if (item.room) t.room = item.room; if (thread && !t.from) t.from = { botId: thread.path.at(-1)!, job: thread.job, part: thread.part, hop: thread.hop, root: thread.root, path: thread.path, ...(thread.attempt ? { attempt: thread.attempt } : {}) }; if (t !== resumed && request.scheduled === true) { t.scheduled = true; if (request.context) t.context = request.context } }) ?? task
      if (thread) await deps.peer?.state(thread.job, thread.part, 'working')
      owners.set(channel, task.id)
      thisRun.add(task.id)
      const playbook = whenReady(asked ? Promise.resolve(undefined) : findPlaybook(paths, request.message, deps.meaning).catch((error) => { flog('tasks', error); return undefined }))
      const hint = (): string => { const found = playbook(); return found ? playbookContext(found) : '' }
      const extra: TaskTurn | undefined = asked
        ? { context: withScheduled(asked, `This message answers your question in the task below; continue that task with it.\nThe task, verbatim:\n${asked.goal}`) }
        : resumed ? { context: withScheduled(resumed, `Continue the original task with this new instruction. Inspect the current state before repeating any action.\nOriginal task: ${resumed.goal}`) }
        : request.scheduled ? { get context() { return [scheduledTurn(request.context), hint()].filter(Boolean).join('\n\n') } }
        : { get context() { return hint() || undefined } }
      after = await turn(task.id, { ...request, channel }, stored || item.room ? Object.defineProperties<TaskTurn>({ ...(stored ? { stored: true as const, ask: inboxTurnKey(item.id) } : {}), ...(item.room ? { room: { id: item.room, ...(item.turn ? { turn: item.turn } : {}), ...(item.unaddressed ? { unaddressed: true as const } : {}) } } : {}) }, Object.getOwnPropertyDescriptors(extra)) : extra)
      if (after?.state === 'running') await proceed(after.id, nextReason(after))
      else await finished(after)
    } catch (error) {
      const cancelled = stopped.has(channel)
      const existing = task && (await listTasks(paths)).find(t => t.id === task!.id)
      if (!cancelled && existing?.close?.phase === 'delivered' && existing.result?.trim() && !jobOpen(existing) && !resultOwed(existing)) { await edit(existing.id, t => { closeJob(t, 'delivered', 'Done') }); return }
      const pending = task && (await listTasks(paths)).find(t => t.id === task!.id)?.close?.phase === 'ready'
      if (pending) throw error
      if (!cancelled && task && await unavailableClose(task.id, error)) return
      if (!cancelled && existing?.from && !ENDED.includes(existing.state)) { await finished(await edit(existing.id, t => { giveUp(t, `Failed: ${error instanceof Error ? error.message : String(error)}`, failedWith(error)) })); return }
      if (!cancelled && task) failedOnce.add(task.id)
      if (!cancelled && task && await retryClose(task.id)) { await proceed(task.id, 'limit'); return }
      const failed = task ? await edit(task.id, t => { if (t.state === 'running' || t.state === 'queued') closeJob(t, cancelled ? 'stopped' : 'failed', cancelled ? 'Stopped by you' : `Failed: ${error instanceof Error ? error.message : String(error)}`) }) : undefined
      await finished(failed)
      if (cancelled) return
      throw error
    }
  }

  async function run(item: InboxItem): Promise<void> {
    const channel = placeFor(item), owedFor = owedTask(item)
    let failed = false
    try {
      const own = owedFor || item.replyTo ? undefined : (await listTasks(paths)).find(t => t.id === item.taskId || t.inbox === item.id)
      if (item.replyTo) await landed(item)
      else if (owedFor) await result(owedFor)
      else if (own && ['queued', 'running'].includes(own.state)) { owners.set(channelOf(own), own.id); thisRun.add(own.id); await proceed(own.id, own.approvals.some(a => a.answer && !a.settled) ? 'approved' : 'restart') }
      else if (!own) {
        await accepting.get(item.id)
        const kept = item.kind === 'user' && !item.room ? await keptTurn(paths, item.botId, inboxTurnKey(item.id)) : undefined, stored = !!kept || item.kind === 'bot' || !!item.room
        if (kept?.inbox && !kept.aside) await moveBotTurnLast(paths, item.botId, inboxTurnKey(item.id))
        const asked = (item.room ? undefined : live.get(item.id)) ?? { engineId: '', botId: item.botId, message: item.text, ...item.request, ...(item.turn ? { turn: item.turn } : {}), history: (item.kind === 'bot' ? peerHistory(await readBotTranscript(paths, item.botId)) : (await readBotTranscript(paths, item.botId)).filter(one => !one.progress && !one.error && !one.sent && !one.card && one.inbox !== item.id)).map(one => ({ role: one.role, text: one.text, at: one.at, ...(one.attachments ? { attachments: one.attachments } : {}) })) }
        await direct(item, asked, stored)
      }
    } catch (error) { failed = true; throw error } finally {
      live.delete(item.id)
      if (item.room) floor.leave(item.room, item.botId)
      let task = owedFor || item.replyTo ? undefined : (await listTasks(paths)).find(t => t.id === item.taskId || t.inbox === item.id)
      if (task?.from && task.state === 'waiting' && !forPerson(task) && !parked(task, await owedIn(item.botId))) task = await edit(task.id, t => { giveUp(t, 'Ended without a result; the sender is told.') }) ?? task
      if (item.room && item.unaddressed && !deps.closing?.() && !stopped.has(channel) && task?.state !== 'stopped') await deps.heardBy?.(item, !!task && task.state !== 'failed' && task.close?.key !== `${task.id}:pass`).catch(error => flog('room', error))
      if (task?.state === 'waiting' && forPerson(task)) {
        await park(paths, item.botId, item.id, task.id)
        if (task.from) await deps.peer?.state(task.from.job, task.from.part, 'waiting')
        if ((await listTasks(paths)).find(t => t.id === task!.id)?.state === 'queued') await resumeItem(paths, item.botId, item.id)
      } else wakeAll(await finish(paths, item.botId, item.id, task?.state === 'stopped' ? 'dropped' : failed || task?.state === 'failed' ? 'failed' : 'done', task?.id))
      inboxChanged(item.botId)
      if (owedFor && owedAgain.delete(item.id)) { current.delete(channel); oweSoon({ id: owedFor, botId: item.botId }) }
    }
  }

  async function landed(item: InboxItem): Promise<void> {
    const job = item.replyTo!.job, tasks = await listTasks(paths)
    const replies = [item, ...(await openItems(paths, item.botId)).filter(one => one.id !== item.id && one.state === 'queued' && one.replyTo?.job === job)]
    for (const one of replies) {
      const { part, attempt = 0 } = one.replyTo!, reply = one.reply, served = tasks.filter(t => t.from?.job === job && t.from.part === part && (t.from.attempt ?? 0) === attempt)
      const done = reply?.state === 'done' ? served.filter(t => t.state === 'done').at(-1) : undefined
      const files = requestFiles(tasks, job, part)
      const made = { ...(files.length ? { files } : {}), ...(attempt ? { attempt } : {}) }
      const nothing = reply?.state === 'nothing' ? served.filter(t => t.handBack).at(-1)?.handBack : undefined
      await deps.peer?.back(job, part, done ? { state: 'done', ...(done.handBack ? { handBack: done.handBack } : { answer: done.result ?? '' }), ...made } : reply?.state === 'nothing' ? { state: 'nothing', ...(nothing ? { handBack: nothing } : {}), ...made } : { state: reply?.state === 'stopped' ? 'stopped' : 'failed', ...(reply?.cause ? { cause: reply.cause } : {}), ...(reply?.line ? { line: reply.line } : {}), ...made })
      if (one !== item) await finish(paths, item.botId, one.id, 'done')
    }
  }

  async function stopRoom(room: string): Promise<boolean> {
    const waiting = (await openItems(paths)).filter(item => item.room === room && item.state !== 'claimed')
    const held: string[] = []
    for (const item of waiting) { held.push(...await finish(paths, item.botId, item.id, 'dropped')); inboxChanged(item.botId) }
    const speaking = [...current].filter(([, item]) => item.room === room).map(([channel]) => channel)
    const jobs = (await listTasks(paths)).filter(t => t.room === room && ['queued', 'running', 'waiting'].includes(t.state))
    for (const channel of new Set([...speaking, ...jobs.map(channelOf)])) { stopped.add(channel); stops.set(channel, (stops.get(channel) ?? 0) + 1) }
    for (const task of jobs) {
      await edit(task.id, t => { if (['queued', 'running', 'waiting'].includes(t.state)) closeJob(t, 'stopped', 'Stopped by you') })
      await deps.peer?.stop(channelOf(task), speaking.includes(channelOf(task)), task.id)
    }
    for (const channel of speaking) if (!jobs.some(task => channelOf(task) === channel)) deps.abort(channel)
    await unchain(jobs.map(task => task.id))
    wakeAll(held)
    return waiting.length > 0 || speaking.length > 0 || jobs.length > 0
  }

  const wakeAll = (bots: readonly string[]): void => { for (const one of bots) void pump(one).catch(error => flog('inbox', error)) }
  const deferring = new Map<string, ReturnType<typeof setTimeout>>()
  const startable = async (item: InboxItem): Promise<boolean> => { if (!item.after) return true; const before = await inboxItem(paths, item.after.botId, item.after.id); return !before || !['queued', 'claimed', 'waiting'].includes(before.state) || !!before.passed }
  const passBusy = async (botId: string): Promise<void> => {
    if (!channels.has(botChannel(botId))) return
    for (const item of await openItems(paths, botId)) if (item.state === 'queued' && item.room && !item.unaddressed && !item.passed && current.get(placeFor(item))?.id !== item.id && await startable(item)) wakeAll(await pass(paths, botId, item.id))
  }
  function defer(botId: string): void {
    if (deferring.has(botId)) return
    const timer = setTimeout(() => { deferring.delete(botId); void passBusy(botId).catch(error => flog('inbox', error)) }, HOLD_DEFER_MS)
    timer.unref?.()
    deferring.set(botId, timer)
  }

  function pump(botId: string): Promise<InboxItem | undefined> {
    const channel = botChannel(botId)
    const turnOf = (pumping.get(botId) ?? start()).then(async () => {
      await start()
      if (unsettled.has(botId) || deps.closing?.()) return undefined
      if (!acquire(channel)) { defer(botId); return undefined }
      claiming.add(channel)
      const item = await claimNext(paths, botId).catch((error: unknown) => { flog('inbox', error); return undefined }).finally(() => claiming.delete(channel))
      if (!item) { channels.delete(channel); return undefined }
      const watching = watched.get(item.id) ?? []
      watched.delete(item.id)
      const bornAt = born.get(item.id)
      born.delete(item.id)
      const at = placeFor(item)
      if (item.kind === 'user' && bornAt !== undefined && bornAt !== (stops.get(at) ?? 0)) {
        await finish(paths, botId, item.id, 'dropped')
        for (const one of watching) one.ended()
        channels.delete(channel)
        inboxChanged(botId)
        queueMicrotask(() => { void pump(botId).catch(error => flog('inbox', error)) })
        return undefined
      }
      stopped.delete(at)
      current.set(at, item)
      channels.add(at)
      deps.broadcast({ type: 'bot:working', channel: at, working: true })
      if (item.room) deps.broadcast({ type: 'bot:working', channel: botChannel(item.room), working: true, guest: true })
      inboxChanged(botId)
      defer(botId)
      for (const one of watching) one.started()
      void run(item).then(() => undefined, (error: unknown) => { flog('tasks', error); return error ?? new Error('The turn failed.') }).then(failure => {
        current.delete(at)
        if (at !== channel) { channels.delete(at); deps.broadcast({ type: 'bot:working', channel: at, working: false }) }
        if (item.room && !channels.has(botChannel(item.room)) && ![...current.values()].some(one => one.room === item.room)) deps.broadcast({ type: 'bot:working', channel: botChannel(item.room), working: false, guest: true })
        for (const one of watching) one.ended(failure)
        release(channel, at === channel)
      })
      return item
    })
    const tail = turnOf.catch(() => undefined)
    pumping.set(botId, tail)
    void tail.then(() => { if (pumping.get(botId) === tail) pumping.delete(botId) })
    return turnOf
  }

  async function lineUp(task: DelegatedTask, reason: Extract<Reason, 'approved' | 'restart'>): Promise<void> {
    const open = (await openItems(paths, task.botId)).find(item => item.taskId === task.id || item.id === task.inbox)
    if (open) await resumeItem(paths, task.botId, open.id)
    else await enqueue(paths, { botId: task.botId, kind: task.scheduled ? 'scheduled' : 'user', text: task.goal, taskId: task.id }, reason === 'restart' ? new Date(task.createdAt) : new Date())
  }
  async function carryOn(id: string, reason: 'approved'): Promise<void> {
    const task = (await listTasks(paths)).find(one => one.id === id)
    if (!task) return
    await lineUp(task, reason)
    await pump(task.botId)
  }

  async function accept(request: ChatRequestDto, kind: AcceptKind, options: { id?: string; aside?: boolean; room?: string; after?: { botId: string; id: string }; unaddressed?: true } = {}): Promise<Accepted> {
    const botId = request.botId, channel = botChannel(botId), guest = options.room && options.room !== botId ? options.room : undefined, at = place(guest ?? botId, botId).channel
    if (request.channel && request.channel !== at) throw new Error('The conversation channel does not match.')
    const refused: Accepted = { queued: false, started: Promise.resolve(), done: Promise.resolve() }
    if (!guest && !request.attachments?.length && stopAsked(request.message) && await deps.stop(channel, request.message.trim())) return refused
    const stopsBefore = stops.get(at) ?? 0
    const added = await enqueue(paths, { ...(options.id ? { id: options.id } : {}), botId, kind, text: request.message, ...(request.turn ? { turn: request.turn } : {}), ...(guest ? { room: guest } : {}), ...(options.after ? { after: options.after } : {}), ...(guest && options.unaddressed ? { unaddressed: true as const } : {}), request: { ...(request.attachments?.length ? { attachments: request.attachments } : {}), ...(request.scheduled ? { scheduled: true } : {}), ...(request.context ? { context: request.context } : {}), ...(request.re ? { re: request.re } : {}) } })
    if (!added.ok) return refused
    const id = added.item.id
    live.set(id, request)
    born.set(id, stopsBefore)
    let settle = (): void => undefined
    accepting.set(id, new Promise<void>(resolve => { settle = resolve }))
    if (kind === 'user' && !guest) void resolveUnread(botId, messageWords(withoutSecrets(request.message, request.message), request.attachments).trim()).catch(error => flog('inbox', error))
    const settled = (): void => { accepting.delete(id); settle() }
    const accepted = await queuedAfter(botId, id, watch(id)).catch((error: unknown) => { settled(); throw error })
    if (accepted.queued) live.delete(id)
    const row = kind === 'user' && !guest ? appendBotTurn(paths, botId, { role: 'user', text: withoutSecrets(request.message, request.message), at: added.item.createdAt, ...(request.attachments?.length ? { attachments: request.attachments } : {}), ...(request.turn ? { turn: request.turn } : {}), ...(request.re ? { re: request.re } : {}), ...(accepted.queued ? { ...(options.aside ? { aside: true } : {}), inbox: id } : {}), key: inboxTurnKey(id) }) : Promise.resolve(undefined)
    await (accepted.queued ? row : row.catch((error: unknown) => { flog('inbox', error) })).finally(settled)
    if (!accepted.queued) return accepted
    inboxChanged(botId)
    if (kind === 'user' && !options.aside && !guest) setTimeout(() => { void openItems(paths, botId).then(open => { if (open.some(item => item.id === id && item.state === 'queued')) deps.broadcast({ type: 'bot:step', channel, line: waitLine(readsKorean(request.message)) }) }).catch(error => flog('inbox', error)) }, YIELD_MS).unref()
    return accepted
  }

  void start()
  return {
    accept,
    wake: (botId: string): void => { void pump(botId).catch(error => flog('inbox', error)) },
    async report(id: string, channel: string): Promise<void> { const owed = await owe({ id, botId: placeOf(channel)!.botId }); if (!owed.queued) await owed.done },
    async read(botId: string, id: string): Promise<void> { await finish(paths, botId, id, 'done'); inboxChanged(botId) },
    running: (channel: string): InboxItem | undefined => current.get(channel),
    peers: {
      reads: (job: string, part: string): boolean => [...current].some(([channel, item]) => serves(item, job, part) && readingFollowUps(channel)),
      async brief(job: string, part: TeamMember, line: string): Promise<void> {
        const id = part.peer?.inbox ?? peerItemId(job, part.id), to = part.botId!, kept = await keptTurn(paths, to, briefKey(job, part.id))
        await retext(paths, to, id, part.brief)
        if (kept) await replaceBotTurn(paths, to, briefKey(job, part.id), { ...kept, text: shownBrief(part.brief) })
        inboxChanged(to)
        const mine = briefs.get(peerItemId(job, part.id))
        if (mine) { delete mine.want; delete mine.period; Object.assign(mine, { brief: part.brief, ...(part.want ? { want: part.want } : {}), ...(part.period ? { period: part.period } : {}) }) }
        for (const [channel, item] of current) if (serves(item, job, part.id)) void followUp(channel, line)
      },
      note(job: string, part: string, line: string): void { for (const [channel, item] of current) if (serves(item, job, part)) leaveNote(channel, line) },
      drop: (job: string, parts: readonly string[]): Promise<void> => unchain([job], parts),
    },
    activeChannels: (): string[] => [...channels].filter(channel => !claiming.has(channel) && (current.has(channel) || ![...current.keys()].some(at => placeOf(at)!.botId === placeOf(channel)!.botId))),
    doing: (botId: string): InboxItem | undefined => [...current.values()].find(item => item.botId === botId),
    async chat(request: ChatRequestDto): Promise<{ queued: boolean }> {
      const { queued, done } = await accept(request, 'user')
      if (!queued) await done
      return { queued }
    },
    stopChannel: async (channel: string): Promise<boolean> => {
      const at = placeOf(channel)
      if (at && at.room !== at.botId) return stopRoom(at.room)
      stopped.add(channel)
      stops.set(channel, (stops.get(channel) ?? 0) + 1)
      deps.abort(channel)
      const ended: string[] = []
      for (const task of (await listTasks(paths)).filter(t => channelOf(t) === channel && ['queued', 'running', 'waiting'].includes(t.state))) {
        ended.push(task.id)
        const retry = closeRetries.get(task.id)
        if (retry) clearTimeout(retry)
        closeRetries.delete(task.id); retryDelays.delete(task.id)
        approvalScopes.delete(task.id); approved.delete(task.id); alwaysFor.delete(task.id); held.delete(task.id); declined.delete(task.id); trails.delete(task.id)
        await edit(task.id, t => { if (['queued', 'running', 'waiting'].includes(t.state)) closeJob(t, 'stopped', 'Stopped by you') })
        await deps.peer?.stop(channel, false, task.id)
      }
      await unchain(ended)
      const botId = at?.botId ?? ''
      for (const item of await openItems(paths, botId)) if (item.kind === 'user' && item.state !== 'claimed' && !item.room) { live.delete(item.id); born.delete(item.id); await finish(paths, botId, item.id, 'dropped'); for (const one of watched.get(item.id) ?? []) one.ended(); watched.delete(item.id) }
      inboxChanged(botId)
      return await stopRoom(botId) || ended.length > 0
    },
    floor,
    inRoom: (room: string): string[] => [...current.values()].filter(item => item.room === room).map(item => item.botId),
    async resume(settled?: () => Promise<void>): Promise<void> {
      await start()
      let tasks = await listTasks(paths)
      for (const task of tasks.filter(one => one.close?.phase === 'ready' && one.state !== 'stopped')) {
        owners.set(channelOf(task), task.id)
        await deliverClose(task.id).catch(error => flog('tasks', error))
      }
      tasks = await listTasks(paths)
      for (const task of tasks) if (['queued', 'running', 'waiting'].includes(task.state)) owners.set(channelOf(task), task.id)
      const shown = new Set<string>()
      for (const task of tasks) if (task.unshown !== undefined) {
        const key = `${channelOf(task)}\n${task.unshown}`
        if (!shown.has(key)) { shown.add(key); await deps.deliver(channelOf(task), task.unshown, task.goal) }
        await edit(task.id, t => { delete t.unshown; t.answered = true; if (['running', 'queued'].includes(t.state)) setState(t, 'waiting') })
      }
      const decided: [DelegatedTask, ReturnType<typeof restartJob>][] = []
      const fates = new Map<string, ReturnType<typeof peerRestart>>()
      for (const task of tasks) for (const m of task.team?.members ?? []) if (m.peer && m.botId) fates.set(m.peer.inbox, peerRestart(await inboxItem(paths, m.botId, m.peer.inbox)))
      for (const task of tasks.filter(t => ['queued', 'running', 'waiting'].includes(t.state) && t.close?.phase !== 'ready')) {
        const mine = (): boolean => thisRun.has(task.id) || !task.team && channels.has(botChannel(task.botId))
        if (mine()) continue
        await edit(task.id, (t, all) => { if (!mine() && ['queued', 'running', 'waiting'].includes(t.state)) decided.push([task, restartJob(t, new Date((deps.now ?? Date.now)()), all, m => fates.get(m.peer?.inbox ?? '') ?? 'end')]) })
      }
      await settled?.()
      const after = await listTasks(paths)
      for (const task of after) if (task.from && partOpen(after.find(one => one.id === task.from!.job), task.from.part)) await home(task)
      for (const [task, decision] of decided) {
        if (decision === 'report') await owe(task, true)
        else if (decision === 'resume') await lineUp(task, 'restart')
      }
      unsettled.clear()
      for (const botId of new Set((await openItems(paths)).map(item => item.botId))) void pump(botId).catch(error => flog('inbox', error))
    },
    waitingForPerson: (channel: string): boolean => (waiting.get(channel) ?? 0) > 0,
    askFor(channel: string, confirm: Ask, waitMs = Infinity): Ask | undefined {
      const id = owners.get(channel)
      if (!id || !channels.has(channel)) return undefined
      return lendingSlot(async ({ words, url, scope }) => {
        waiting.set(channel, (waiting.get(channel) ?? 0) + 1)
        try {
          const cardWords = url.startsWith('file:') ? words : words.slice(0, 120)
          if (stopped.has(channel) || owners.get(channel) !== id) return 'cancel'
          const current = (await listTasks(paths)).find(t => t.id === id)
          if (current?.state !== 'running') return 'cancel'
          const key = exactKey(url, cardWords)
          if (scope && url.startsWith('engram://app/')) {
            const scopes = approvalScopes.get(id) ?? new Map<string, string>()
            const previous = scopes.get(key)
            if (previous !== scope && (previous || alwaysFor.get(id)?.has(key) || approved.get(id)?.some(g => g.url === url && g.words === cardWords))) {
              alwaysFor.get(id)?.delete(key)
              approved.set(id, (approved.get(id) ?? []).filter(g => g.url !== url || g.words !== cardWords))
              await edit(id, t => { for (const a of t.approvals) if (a.url === url && a.words === cardWords) a.settled = true })
            }
            scopes.set(key, scope); approvalScopes.set(id, scopes)
          }
          let live = current
          let rules: readonly ReviewRule[] | undefined
          const refresh = async () => stopped.has(channel) || owners.get(channel) !== id ? undefined : (await listTasks(paths)).find(t => t.id === id && t.state === 'running')
          for (const until = Date.now() + waitMs; ;) {
            const own = live.approvals.find(a => a.url === url && a.words === cardWords && !a.settled)
            if (!own?.answer) {
              if (refused(live, url, cardWords)) return 'cancel'
              if (covered(live, url, cardWords)) return confirm({ words, url })
              const granted = approved.get(id) ?? []
              const index = granted.findIndex((g) => g.url === url && g.words === cardWords)
              if (index >= 0) { if (!url.startsWith('engram://app/')) granted.splice(index, 1); return confirm({ words, url }) }
              if (!own && reviewAction(url)) {
                if (!rules) { rules = await readRules(deps.reviewRules); const next = await refresh(); if (!next) return 'cancel'; live = next; continue }
                if (allowedByRule(rules, url)) return confirm({ words, url })
              }
            }
            if (own && !own.answer && live.scheduled && routineCardExpired(own.at, (deps.now ?? Date.now)())) {
              let expired = false
              await edit(id, t => {
                const card = t.approvals.find(a => a.id === own.id && !a.answer && !a.settled)
                if (!card || t.state !== 'running' || stopped.has(channel)) return
                card.answer = 'decline'; card.settled = true; expired = true
                logTask(t, 'Approval card expired after 30 minutes')
              })
              if (expired) { keep(id, { url, words: cardWords, answer: 'decline' }); refusedThisTurn.add(id); return 'cancel' }
              const next = await refresh(); if (!next) return 'cancel'; live = next; continue
            }
            let blockedBy = own ? undefined : blocker(live, url, cardWords)?.id
            let answer: 'approve' | 'approve-task' | 'decline' | undefined
            if (own?.answer || (!own && !blockedBy)) await edit(id, t => {
              if (t.state !== 'running' || stopped.has(channel)) return
              const card = t.approvals.find(a => a.url === url && a.words === cardWords && !a.settled)
              if (card?.answer) { answer = card.answer; card.settled = true; return }
              if (card) return
              if (covered(t, url, cardWords)) { answer = 'approve-task'; return }
              blockedBy = blocker(t, url, cardWords)?.id
              if (!blockedBy) newCard(t, url, cardWords)
            })
            if (answer) {
              if (answer === 'approve' && url.startsWith('engram://app/')) approved.set(id, [...(approved.get(id) ?? []), { url, words: cardWords }])
              keep(id, { url, words: cardWords, answer })
              if (answer === 'decline') refusedThisTurn.add(id)
              return answer !== 'decline' ? confirm({ words, url }) : 'cancel'
            }
            if (Date.now() >= until) { if (blockedBy) hold(id, blockedBy, url, cardWords); return 'later' }
            await new Promise((resolve) => setTimeout(resolve, 1000))
            const next = await refresh()
            if (!next) return 'cancel'
            live = next
          }
        } finally {
          const left = (waiting.get(channel) ?? 1) - 1
          if (left) waiting.set(channel, left); else waiting.delete(channel)
        }
      }) as Ask
    },
    async lend(room: string, botId: string, goal: string, what: { words: string; url: string }, waitMs: number, signal: AbortSignal): Promise<'approve' | 'always' | 'cancel' | 'later'> {
      const { channel } = place(room, botId)
      if (!isRoom(room) || !acquire(channel)) return 'cancel'
      deps.broadcast({ type: 'bot:working', channel, working: true })
      const task = await newTask(goal, botId)
      await edit(task.id, t => { setState(t, 'running'); t.lent = true; t.room = room })
      owners.set(channel, task.id)
      const stop = () => void edit(task.id, t => { if (t.state === 'running') closeJob(t, 'stopped', 'Stopped') })
      signal.addEventListener('abort', stop, { once: true })
      try {
        const said = await this.askFor(channel, async () => 'approve', waitMs)!(what)
        if (said === 'later') await edit(task.id, t => { for (const a of t.approvals) if (!a.answer) Object.assign(a, { answer: 'decline', settled: true, ended: 'expired' }) })
        return said === 'approve' && (await listTasks(paths)).find(t => t.id === task.id)?.approvals.some(a => a.url === what.url && a.answer === 'approve-task') ? 'always' : said
      } finally {
        signal.removeEventListener('abort', stop)
        await edit(task.id, t => { if (t.state === 'running') closeJob(t, 'stopped', 'Done') })
        owners.delete(channel)
        release(channel)
      }
    },
    partCards(job: { botId: string; goal: string; scheduled: boolean; room?: string | undefined }): PartCards {
      let opened: Promise<string> | undefined, channel: string | undefined, ended = false
      const open = () => opened ??= newTask(job.goal, job.botId).then(async task => {
        await edit(task.id, t => { setState(t, 'running'); t.lent = true; t.room = task.id; if (job.room) t.raisedIn = job.room; if (job.scheduled) t.scheduled = true })
        channel = place(task.id, job.botId).channel
        owners.set(channel, task.id)
        return task.id
      })
      return {
        ask: (confirm, waitMs) => async what => {
          if (ended) return 'cancel'
          await open()
          if (ended) return 'cancel'
          channels.add(channel!)
          const asking = this.askFor(channel!, confirm, waitMs)
          channels.delete(channel!)
          return asking ? asking(what) : 'cancel'
        },
        waiting: () => !!channel && (waiting.get(channel) ?? 0) > 0,
        end: async () => {
          ended = true
          if (!opened) return
          const id = await opened
          owners.delete(channel!)
          await edit(id, t => { if (t.state === 'running') closeJob(t, 'stopped', 'Done') })
        },
      }
    },
    register(): void {
      ipcMain.handle('tasks:list', () => listTasks(paths))
      ipcMain.handle('tasks:decide', async (_e, id: string, approvalId: string, answer: 'approve' | 'approve-task' | 'decline') => {
        if (answer !== 'approve' && answer !== 'approve-task' && answer !== 'decline') throw new Error('Approve or decline.')
        let ready = false
        const task = await edit(id, (t) => {
          if (!['waiting', 'running'].includes(t.state) || t.question || stopped.has(channelOf(t))) return
          const a = t.approvals.find((one) => one.id === approvalId && !one.answer)
          if (!a) return
          a.answer = answer; logTask(t, `${answer !== 'decline' ? 'Approved' : 'Declined'}: "${a.words}"`)
          const follow = (held.get(id)?.get(a.id) ?? []).filter(f => !t.approvals.some(x => !x.settled && x.url === f.url && x.words === f.words))
          held.get(id)?.delete(a.id)
          if (answer !== 'approve-task' && follow.length) { const next = newCard(t, follow[0]!.url, follow[0]!.words); for (const f of follow.slice(1)) hold(id, next, f.url, f.words) }
          if (t.state !== 'waiting') return
          ready = t.approvals.every(one => !!one.answer)
          if (ready) t.state = 'queued'
        })
        if (!task || !ready) return
        void carryOn(id, 'approved').catch(error => flog('tasks', error))
      })
    },
  }
}
