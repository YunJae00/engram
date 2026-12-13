import { whenReady } from './answer.js'
import { withModelCallContext } from './model-call-metrics.js'
import { lendingSlot } from './worker-pool.js'
import { hasUnread } from './record-store.js'
import { taskQueued } from './task-notify.js'
import { ipcMain } from 'electron'
import {
  backgroundOpen,
  EngineCallError,
  WAITING_ON_TEAM_LOG,
  closeJob,
  jobOpen,
  handedBackYet,
  jobParts,
  lateOwed,
  lateShown,
  markTold,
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
  partFate,
  playbookContext,
  readBotTranscript,
  recordPlaybook,
  restartJob,
  routineCardExpired,
  TASK_CLOSING_RESERVE,
  TASK_MAX_TURNS,
  TASK_TOKEN_BUDGET,
  updateTask,
  withoutReplies,
  withoutSecrets,
  type DelegatedTask,
  type EngineErrorKind,
  type MeaningScores,
  type ReviewRule,
  type TurnStep,
  type VaultPaths,
} from 'core'
import type { ChatRequestDto, EngramEvent } from '../shared/types.js'
import type { Ask } from './page-actions.js'
import { flog } from './flog.js'
import { READ_CARD } from './read-card.js'
import { allowedByRule, readRules, reviewAction } from './review-gate.js'
import { closeTask, closingCredits, closingLang, deliverClosingText, fixedClosing, modelClosing, ENDED_LOG, type ClosingText } from './task-closing.js'
import { CLOSING_TRIES, nextClosing, type ClosingEntry, type ClosingMove } from './closing-ledger.js'

export interface TurnOutcome { delivered?: boolean; unkept?: true; tokensUsed?: number; budgetExhausted?: boolean; answer: string; asked: boolean; unfinished: boolean; unfinishedReason?: string; steps: number; trail?: TurnStep[]; errored?: string; endReason?: EngineErrorKind }
export interface TaskTurn { asked?: string; report?: true; closing?: true; waits?: true; tokenBudget?: number; context?: string; quiet?: boolean; credit?: string[] }
type Reason = Parameters<typeof continuationPrompt>[1]
const AUTO_CONTINUE_MAX = 3
const CLOSING_CALLS = 2
const savedFile = (text = '') => /\]\(engram-artifact:/.test(text)
const WORTH_KEEPING_STEPS = 3
const exactKey = (url: string, words: string) => `${url}\n${words}`
const kindOf = (url: string, words: string): string => {
  if (!url.startsWith('file:')) return exactKey(url, words)
  try { const u = new URL(url); return u.hash === READ_CARD ? url : `file://${u.host}${u.hash ? '#' : ''}` } catch { return exactKey(url, words) }
}

type ClosingResult = { kind: 'answered' } | { kind: 'needsRetry' } | { kind: 'failedVisible' }

export function taskRunner(deps: {
  paths: VaultPaths
  send(request: ChatRequestDto, turn?: TaskTurn): Promise<void>
  outcome(channel: string): TurnOutcome | undefined
  abort(channel: string): void
  broadcast(event: EngramEvent): void
  remember(text: string): Promise<void>
  deliver(channel: string, answer: ClosingText, asked?: string, live?: () => boolean): Promise<void>
  learn?(question: string, answer: string, goal: string): void
  notify(task: DelegatedTask): void
  meaning?: MeaningScores
  reviewRules?: () => Promise<readonly ReviewRule[]>
  now?: () => number
  closing?: () => boolean
  readTranscript?: typeof readBotTranscript
}) {
  const { paths } = deps
  const running = new Set<string>()
  const channels = new Set<string>()
  const thisRun = new Set<string>()
  const acquire = (channel: string) => {
    if (channels.has(channel)) return
    channels.add(channel)
    deps.broadcast({ type: 'bot:working', channel, working: true })
  }
  const release = (channel: string) => {
    if (!channels.delete(channel)) return
    deps.broadcast({ type: 'bot:working', channel, working: false })
    const next = [...reports].find(([, one]) => one === channel)
    if (next) void report(next[0], channel).catch(error => flog('tasks', error))
  }
  const reports = new Map<string, string>()
  const closingLedger = new Map<string, ClosingEntry>()
  const closingKeys = (task: DelegatedTask): string[] => {
    const parts = jobParts(task).filter(part => !part.told).map(part => `${task.id}/${part.id}`)
    return parts.length ? parts : [task.id]
  }
  const closingEntry = (task: DelegatedTask): ClosingEntry | undefined => closingLedger.get(closingKeys(task)[0]!)
  const closingState = (task: DelegatedTask, move: ClosingMove): void => {
    const next = closingKeys(task).map(key => [key, nextClosing(closingLedger.get(key), move)] as const)
    for (const [key, entry] of next) closingLedger.set(key, entry)
  }
  const closingBusy = (id: string): boolean => [...closingLedger].some(([key, entry]) => (key === id || key.startsWith(`${id}/`)) && entry.state === 'retrying')
  const forPerson = (task: DelegatedTask) => !!task.question || task.approvals.some(a => !a.answer)
  const parked = (task: DelegatedTask) => task.state === 'waiting' && !task.question && (jobOpen(task) || resultOwed(task) || reports.has(task.id))
  const retried = new Set<string>()
  const rest = (t: DelegatedTask, line: string, reportFailed: boolean): void => {
    const again = resultOwed(t) && !(reportFailed && retried.has(t.id))
    if (!again && t.team?.members.some(m => m.state === 'waiting')) { t.state = 'waiting'; logTask(t, 'Waiting for your answer'); return }
    if (!again && (resultOwed(t) || !jobOpen(t))) { closeJob(t, 'delivered', line); return }
    if (again && reportFailed) retried.add(t.id)
    t.state = 'waiting'; t.awaitingEmployees = true; logTask(t, WAITING_ON_TEAM_LOG)
    if (again) reports.set(t.id, channelOf(t))
  }
  const silent = (t: DelegatedTask): void => { if (jobOpen(t) || resultOwed(t)) rest(t, ENDED_LOG, false); else { t.endReason = 'no-result'; closeJob(t, 'failed', ENDED_LOG) } }
  const stopped = new Set<string>()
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
    if (a.answer === 'approve-task') alwaysFor.set(id, (alwaysFor.get(id) ?? new Set()).add(kindOf(a.url, a.words)))
    if (a.answer === 'decline') declined.set(id, (declined.get(id) ?? new Set()).add(exactKey(a.url, a.words)))
  }
  const covered = (t: DelegatedTask, url: string, words: string) => !!alwaysFor.get(t.id)?.has(kindOf(url, words)) || (url.startsWith('file:') && t.approvals.some(a => a.answer === 'approve-task' && !(t.record?.resumedAt && a.at < t.record.resumedAt) && kindOf(a.url, a.words) === kindOf(url, words)))
  const refused = (t: DelegatedTask, url: string, words: string) => !!declined.get(t.id)?.has(exactKey(url, words)) || t.approvals.some(a => a.answer === 'decline' && a.settled && a.url === url && a.words === words)
  const blocker = (t: DelegatedTask, url: string, words: string) => url.startsWith('file:') ? t.approvals.find(a => !a.answer && !a.settled && (a.url !== url || a.words !== words) && kindOf(a.url, a.words) === kindOf(url, words)) : undefined
  const hold = (id: string, cardId: string, url: string, words: string) => { const byCard = held.get(id) ?? new Map<string, { url: string; words: string }[]>(); byCard.set(cardId, [...(byCard.get(cardId) ?? []).filter(h => h.url !== url || h.words !== words), { url, words }]); held.set(id, byCard) }
  const changed = () => deps.broadcast({ type: 'tasks:changed' })
  const channelOf = (task: DelegatedTask) => `bot-${task.botId}`
  const remaining = (task: DelegatedTask) => ({ turns: TASK_MAX_TURNS - task.turns, tokens: TASK_TOKEN_BUDGET - (task.tokensUsed ?? 0) })
  const callModel = async (task: DelegatedTask | undefined, request: ChatRequestDto, extra: TaskTurn, closing = false): Promise<{ task?: DelegatedTask; outcome?: TurnOutcome } | undefined> => {
    let budget: number | undefined
    if (task) {
      const limit = closing ? { turns: 0, tokens: 0 } : TASK_CLOSING_RESERVE
      let allowed = false
      task = await updateTask(paths, task.id, t => {
        const left = remaining(t)
        if (stopped.has(channelOf(t)) || (!closing && t.state !== 'running') || (closing && (t.closingCalls ?? 0) >= CLOSING_CALLS) || left.turns <= limit.turns || left.tokens <= limit.tokens) return
        allowed = true
        budget = left.tokens - limit.tokens
        t.turns++
        if (closing) t.closingCalls = (t.closingCalls ?? 0) + 1
        else { delete t.closingCalls; delete t.closingDraft; delete t.endReason; delete t.closingFailure }
      })
      if (!task || !allowed) return undefined
    }
    let outcome: TurnOutcome | undefined
    try {
      await withModelCallContext({ channel: request.channel ?? '', ...(task ? { task: task.id, turn: task.turns } : {}), purpose: 'task' }, () => deps.send(request, Object.defineProperties<TaskTurn>({}, { ...Object.getOwnPropertyDescriptors(extra), ...(budget === undefined ? {} : { tokenBudget: { value: budget, enumerable: true } }) })))
    } finally {
      outcome = deps.outcome(request.channel ?? '')
      if (task) await updateTask(paths, task.id, t => { t.tokensUsed = (t.tokensUsed ?? 0) + Math.max(0, outcome?.tokensUsed ?? 0) })
    }
    return { task, outcome }
  }
  const deliverClosing = async (task: DelegatedTask, line: ClosingText): Promise<boolean> => {
    try { await deliverClosingText(line, answer => deps.deliver(channelOf(task), answer, task.goal, () => !stopped.has(channelOf(task)))); return true }
    catch (error) { flog('tasks', error); return false }
  }
  const failureLine = async (task: DelegatedTask): Promise<boolean> => {
    if (!task.closingDraft && task.answered && !task.team?.members.some(m => !m.told)) return true
    if (closingKeys(task).every(key => closingLedger.get(key)?.state === 'delivered')) return true
    return deliverClosing(task, modelClosing(task.closingDraft ?? '') ?? fixedClosing('task-limit', closingLang([], task.goal) === 'ko'))
  }
  const close = async (task: DelegatedTask | undefined, channel = task && channelOf(task), error?: unknown, goal = task?.goal): Promise<ClosingResult> => {
    if (deps.closing?.() || !channel) return { kind: 'needsRetry' }
    const kind = error instanceof EngineCallError ? error.kind : undefined
    if (kind === 'auth' || kind === 'quota') { await closeTask(paths, deps.broadcast, { task, channel, error, goal }); return { kind: 'failedVisible' } }
    if (task?.closingDraft) return { kind: 'needsRetry' }
    if (task?.answered && !task.team?.members.some(m => !m.told)) return { kind: 'answered' }
    const botId = task?.botId ?? channel.replace(/^bot-/, '')
    let history: NonNullable<ChatRequestDto['history']>
    try { history = (await (deps.readTranscript ?? readBotTranscript)(paths, botId)).filter(one => !one.error && !one.sent).map(one => ({ role: one.role, text: one.text })) } catch { return { kind: 'needsRetry' } }
    const context = task?.team?.members.length ? continuationPrompt(task, 'report') : `The earlier request could not be completed. Tell the person plainly in their language. Original request: ${goal ?? task?.goal ?? ''}`
    const korean = closingLang([], goal ?? task?.goal ?? '') === 'ko'
    const credit = task ? closingCredits(task, korean) : []
    if (task?.closingCalls && (!credit.length || task.closingCalls >= CLOSING_CALLS)) return { kind: 'needsRetry' }
    let missing: string[] = []
    for (let attempt = 0; attempt < CLOSING_CALLS; attempt++) {
      try {
        const called = await callModel(task, { engineId: '', botId, channel, message: goal ?? task?.goal ?? '', history }, { quiet: true, closing: true, context: `${context}${missing.length ? `\nThe last draft missed these recorded actors: ${missing.join(', ')}. Name each in the answer.` : ''}`, asked: goal ?? task?.goal, credit }, true)
        if (!called) return { kind: 'needsRetry' }
        task = called.task
        const outcome = called.outcome
        if (outcome?.endReason === 'auth' || outcome?.endReason === 'quota') { await closeTask(paths, deps.broadcast, { task, channel, error: new EngineCallError(outcome.endReason, outcome.endReason), goal }); return { kind: 'failedVisible' } }
        if (outcome?.answer.trim() && !outcome.unkept && !outcome.errored && !outcome.asked && outcome.delivered && credit.every(name => outcome.answer.includes(name))) return { kind: 'answered' }
        missing = credit.filter(name => !outcome?.answer.includes(name))
        if (task && outcome?.answer.trim() && !outcome.errored && !outcome.asked && !outcome.unfinished && !outcome.budgetExhausted && !missing.length) task = await updateTask(paths, task.id, t => { t.closingDraft = outcome.answer })
        if (outcome?.unkept || outcome?.asked) { if (task) task = await updateTask(paths, task.id, t => { t.closingFailure = 'empty-closing-call' }); if (!missing.length) break }
        if (task) task = await updateTask(paths, task.id, t => { t.closingFailure = 'empty-closing-call' })
        if (!missing.length) break
      } catch (failure) {
        const blocked = failure instanceof EngineCallError ? failure.kind : undefined
        if (blocked === 'auth' || blocked === 'quota') { await closeTask(paths, deps.broadcast, { task, channel, error: failure, goal }); return { kind: 'failedVisible' } }
        flog('tasks', failure)
        if (task) task = await updateTask(paths, task.id, t => { t.closingFailure = 'closing-call-failed' })
        break
      }
    }
    return { kind: 'needsRetry' }
  }
  const settleClosing = async (task: DelegatedTask, ending: { channel?: string; error?: unknown; goal?: string }): Promise<DelegatedTask> => {
    const old = closingEntry(task)
    if (old?.state === 'delivered' || old?.state === 'given-up') return task
    if (!old) closingState(task, 'start')
    let result: ClosingResult = { kind: 'needsRetry' }
    for (let attempt = old?.attempts ?? 0; attempt < CLOSING_TRIES && result.kind === 'needsRetry'; attempt++) {
      closingState(task, 'attempt')
      try { result = await close(task, ending.channel, ending.error, ending.goal) }
      catch (error) { flog('tasks', error) }
      task = (await listTasks(paths).catch(() => [])).find(one => one.id === task.id) ?? task
      if (stopped.has(channelOf(task)) || task.state === 'stopped') { if (closingEntry(task)) closingState(task, 'give-up'); return task }
      if (result.kind === 'needsRetry' && attempt + 1 < CLOSING_TRIES) { closingState(task, 'defer'); await Promise.resolve() }
    }
    let delivered = result.kind !== 'needsRetry'
    for (let attempt = 0; !delivered && attempt < CLOSING_TRIES; attempt++) {
      if (stopped.has(channelOf(task))) break
      delivered = await failureLine(task)
    }
    if (stopped.has(channelOf(task))) { closingState(task, 'give-up'); return task }
    if (!delivered) { closingState(task, 'give-up'); return task }
    closingState(task, 'deliver')
    return await updateTask(paths, task.id, t => { delete t.closingDraft; if (t.state === 'waiting' || t.state === 'queued') closeJob(t, 'failed', t.log.at(-1)?.line ?? ENDED_LOG) }) ?? task
  }
  type Ending = { channel?: string; error?: unknown; goal?: string }
  const edit = async (id: string, change: (task: DelegatedTask) => void, ending?: (task: DelegatedTask) => Ending | undefined) => {
    if (deps.closing?.()) return undefined
    let was: string | undefined, failed = false, end: Ending | undefined
    let task = await updateTask(paths, id, (t) => { was = t.state; change(t); failed = t.state === 'failed' && was !== 'failed'; end = ending ? ending(t) : failed ? {} : undefined; if (failed && end) { t.endReason ??= jobParts(t).map(m => partFate(m)).find(fate => fate.as === 'ended')?.reason ?? 'failed'; t.state = t.team?.members.length ? 'waiting' : 'queued' } })
    if (task && end) task = await settleClosing(task, end)
    changed()
    return task
  }

  async function turn(id: string, request: ChatRequestDto, extra?: TaskTurn, told: readonly string[] = []): Promise<DelegatedTask | undefined> {
    let started = await edit(id, (t) => {
      if (stopped.has(channelOf(t))) { closeJob(t, 'stopped', 'Stopped by you'); return }
      if (!['queued', 'running', 'waiting'].includes(t.state)) return
      t.state = 'running'; if (!extra?.waits) delete t.question
    }, t => t.state === 'failed' ? {} : undefined)
    if (!started || started.state !== 'running' || stopped.has(channelOf(started))) return started
    if (extra?.quiet) deps.broadcast({ type: 'bot:continue', channel: channelOf(started), botId: started.botId })
    const earlier = trails.get(id) ?? []
    refusedThisTurn.delete(id)
    const called = await callModel(started, request, extra ?? {})
    if (!called) return edit(id, t => { const left = remaining(t); t.endReason = left.tokens <= TASK_CLOSING_RESERVE.tokens ? 'token-cap' : 'turn-cap'; closeJob(t, t.answered ? 'delivered' : 'failed', t.answered ? 'Done; the task limit was reached after the answer.' : 'Stopped at the task budget or fallback turn limit.') }, t => t.state === 'failed' ? {} : undefined)
    started = called.task!
    const outcome = called.outcome
    if (outcome?.endReason === 'auth' || outcome?.endReason === 'quota') {
      const reason = outcome.endReason
      await closeTask(paths, deps.broadcast, { task: started, channel: channelOf(started), error: new EngineCallError(reason, reason) })
      return edit(id, t => { t.endReason = reason; closeJob(t, 'failed', 'No model can answer.') }, () => undefined)
    }
    const refused = refusedThisTurn.delete(id)
    approved.set(id, (approved.get(id) ?? []).filter(grant => !grant.url.startsWith('engram://app/')))
    const trail = [...earlier, ...(outcome?.trail ?? [])]
    trails.set(id, trail)
    const spoke = !!outcome && !outcome.unkept && !outcome.asked && !outcome.errored && !outcome.budgetExhausted && !!outcome.answer.trim()
    const delivered = spoke && outcome.delivered === true && !extra?.report
    const after = await edit(id, (t) => {
      if (spoke) t.answered = true
      if (extra?.report && spoke) { markTold(t, told); if (lateOwed(t)) lateShown(t, started) }
      if (t.state !== 'running') return
      if (stopped.has(channelOf(t))) { closeJob(t, 'stopped', 'Stopped by you'); return }
      t.work = (t.work ?? 0) + (outcome?.steps ?? 0)
      const before = t.result
      if (outcome) t.result = outcome.answer
      if (delivered) noteDone(t, 'answer', outcome?.answer ?? '')
      delete t.awaitingEmployees
      const pending = t.approvals.filter((a) => !a.answer)
      if ((extra?.report || (t.answered && before?.trim())) && (!outcome || !!outcome.errored || (!!extra?.report && (!!outcome.unkept || outcome.asked)) || (!outcome.answer.trim() && !outcome.unfinished))) { if (before !== undefined) t.result = before; continuations.delete(id); rest(t, 'Done; a later turn ended without a new answer after the answer.', !!extra?.report) }
      else if (!outcome) silent(t)
      else if (outcome.errored) { t.endReason = 'error'; closeJob(t, 'failed', `Failed: ${outcome.errored}`) }
      else if (outcome.budgetExhausted && t.answered && before?.trim()) { t.result = before; continuations.delete(id); closeJob(t, 'delivered', 'Done; the task token budget was reached after the answer.') }
      else if (outcome.budgetExhausted) { t.endReason = 'token-cap'; closeJob(t, 'failed', 'Stopped at the task token budget.') }
      else if (outcome.asked || t.question) { t.state = 'waiting'; t.question = outcome.asked ? outcome.answer : t.question; logTask(t, 'Waiting for your answer') }
      else if (refused && outcome.unfinished) { t.state = 'waiting'; logTask(t, 'You declined a command, so this turn stopped. Waiting for your next instruction.') }
      else if (pending.length) { t.state = 'waiting'; logTask(t, `Waiting for your approval (${pending.length})`) }
      else if (t.approvals.some(a => a.answer && !a.settled)) { logTask(t, 'Continuing with your approval decisions') }
      else if (outcome.unfinished && !delivered) {
        const reason = (outcome.unfinishedReason || outcome.answer).trim()
        const previous = continuations.get(id)
        if (previous?.reason === reason || (previous?.count ?? 0) >= AUTO_CONTINUE_MAX) {
          t.state = 'waiting'
          logTask(t, 'The turn ended with unfinished work; waiting for your next instruction.')
        } else {
          const count = (previous?.count ?? 0) + 1
          continuations.set(id, { count, reason })
          logTask(t, `Continuing unfinished work (${count}/${AUTO_CONTINUE_MAX})`)
        }
      } else if (!outcome.answer.trim() && !t.scheduled) silent(t)
      else if (t.team?.members.some(m => m.state === 'waiting')) { t.state = 'waiting'; logTask(t, 'Waiting for your answer') }
      else { continuations.delete(id); rest(t, outcome.answer.trim() ? 'Done' : 'Done; nothing new to tell.', false) }
    }, t => t.state !== 'failed' || (outcome?.errored && !extra?.quiet) || (!!outcome?.answer.trim() && !outcome.unkept && !jobParts(t).some(m => !m.told)) ? undefined : {})
    if (after?.state === 'waiting' && !closingBusy(id) && !forPerson(after) && resultOwed(after)) reports.set(id, channelOf(after))
    return after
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
    if (['done', 'failed', 'stopped'].includes(task.state)) { for (const key of closingLedger.keys()) if (key === task.id || key.startsWith(`${task.id}/`)) closingLedger.delete(key); retried.delete(task.id); approvalScopes.delete(task.id); alwaysFor.delete(task.id); held.delete(task.id); declined.delete(task.id); approved.delete(task.id); continuations.delete(task.id) }
    const trail = trails.get(task.id) ?? []
    if (task.state !== 'waiting') trails.delete(task.id)
    if (['done', 'waiting', 'failed'].includes(task.state) && !parked(task) && !(task.scheduled && task.state === 'done' && !task.result?.trim())) {
      taskQueued(task.botId, await hasUnread(paths, task.botId))
      try { deps.notify(task) } catch (error) { flog('task-notify', error) }
    }
    if (task.state !== 'done' || !task.result) return
    await recordPlaybook(paths, task.goal, trail).catch((error) => flog('tasks', error))
    if ((task.work ?? 0) < WORTH_KEEPING_STEPS && !savedFile(task.result)) return
    await deps.remember([`Task finished ${localDay(new Date(task.updatedAt))}: ${withoutSecrets(task.goal, task.goal).slice(0, 400)}`, '', 'Result:', withoutSecrets(withoutReplies(task.result), task.goal).slice(0, 2000)].join('\n'))
      .catch((error) => flog('tasks', error))
  }

  async function carryOn(id: string, reason: Reason, detail = '', heldChannel?: string): Promise<void> {
    if (running.has(id)) return
    running.add(id)
    let channel = heldChannel, why = reason
    try {
      let note = detail
      for (;;) {
        const task = (await listTasks(paths)).find((t) => t.id === id)
        if (!task || !['running', 'queued'].includes(task.state)) return
        channel ??= channelOf(task)
        if (stopped.has(channel)) return
        if (channels.has(channel) && owners.get(channel) !== id) return
        acquire(channel)
        owners.set(channel, id)
        thisRun.add(id)
        if (why === 'approved' && task.approvals.some(a => a.answer && !a.settled)) note = await takeDecisions(task)
        const history = (await readBotTranscript(paths, task.botId)).filter(one => !one.error && !one.sent).map((one) => ({ role: one.role, text: one.text }))
        const after = await turn(id, { engineId: '', botId: task.botId, channel, message: continuationPrompt(task, why, note), history }, { quiet: true, asked: task.goal, ...(task.scheduled ? { context: scheduledTurn(task.context) } : {}), ...(why === 'report' ? { report: true as const } : {}), ...(why === 'report' || why === 'restart' ? { waits: true as const } : {}) }, why === 'report' ? toldBy(task) : [])
        if (after?.state !== 'running') { await finished(after); return }
        why = nextReason(after); note = ''
      }
    } catch (error) {
      const cancelled = !!channel && stopped.has(channel)
      const said = error instanceof Error ? error.message : String(error)
      const after = await edit(id, (t) => {
        if (t.state !== 'running') return
        if (cancelled) closeJob(t, 'stopped', 'Stopped by you')
        else if (why === 'report' || (t.answered && t.result?.trim())) rest(t, `Done; a later turn failed after the answer: ${said}`, why === 'report')
        else { t.endReason = 'error'; closeJob(t, 'failed', `Failed: ${said}`) }
      }, t => cancelled || t.state === 'done' || t.state === 'waiting' ? undefined : { channel, error })
      if (!after && !cancelled) await close(after, channel, error).catch(failure => flog('tasks', failure))
      await finished(after)
    } finally { running.delete(id); if (channel && !heldChannel) release(channel); approved.delete(id) }
  }

  async function report(id: string, channel: string): Promise<void> {
    reports.set(id, channel)
    if (channels.has(channel)) return
    const current = (await listTasks(paths)).find(t => t.id === id)
    if (channels.has(channel) || (current?.state === 'waiting' && forPerson(current) && !stopped.has(channel))) return
    acquire(channel)
    try {
      if (stopped.has(channel)) { reports.delete(id); return }
      const task = await edit(id, t => {
        if (t.state !== 'waiting' || forPerson(t)) return
        if (((backgroundOpen(t) || resultOwed(t)) && handedBackYet(t)) || (resultOwed(t) && !jobOpen(t)) || !jobParts(t).length) t.state = 'queued'
        else if (!jobOpen(t) && t.awaitingEmployees && !t.team?.members.some(m => m.state === 'waiting')) closeJob(t, 'delivered', 'Done; every part was already reported.')
      })
      if (task?.state !== 'waiting' || !forPerson(task)) reports.delete(id)
      if (task?.state === 'done') await finished(task)
      if (task?.state !== 'queued') return
      owners.set(channel, id)
      await carryOn(id, 'report', '', channel)
    } catch (error) { reports.delete(id); throw error } finally { release(channel) }
  }

  return {
    report,
    activeChannels: (): string[] => [...channels],
    async chat(request: ChatRequestDto): Promise<void> {
      const botId = request.botId!, channel = `bot-${botId}`
      if (request.channel && request.channel !== channel) throw new Error('The conversation channel does not match.')
      if (channels.has(channel)) throw new Error('This conversation is still working. Stop it or wait for it to finish.')
      acquire(channel)
      stopped.delete(channel)
      let task: DelegatedTask | undefined
      let after: DelegatedTask | undefined
      try {
        const history = (await listTasks(paths)).filter(t => t.botId === botId)
        const active = history.filter(t => ['queued', 'running', 'waiting'].includes(t.state) && !parked(t) && !closingBusy(t.id))
        for (const t of history) if (t.state === 'waiting' && !forPerson(t) && resultOwed(t)) reports.set(t.id, channel)
        if (active.some((t) => t.state !== 'waiting')) throw new Error('This conversation is still working. Stop it or wait for it to finish.')
        const asked = active.find((t) => t.question)
        const resumed = asked ?? active.find(t => t.approvals.every(a => a.answer))
        if (asked?.question) deps.learn?.(asked.question, request.message, asked.goal)
        for (const t of active) if (t !== resumed) {
          const aside = await edit(t.id, (x) => { approvalScopes.delete(t.id); alwaysFor.delete(t.id); held.delete(t.id); declined.delete(t.id); approved.delete(t.id); if (!setAside(x, 'Set aside by a new message; its parts still get their result.')) closeJob(x, 'failed', 'Replaced by a new message') })
          if (aside?.state === 'waiting' && resultOwed(aside)) reports.set(t.id, channel)
        }
        task ??= resumed ?? await createTask(paths, request.message, botId)
        if (task !== resumed && request.scheduled === true) task = await edit(task.id, t => { t.scheduled = true; if (request.context) t.context = request.context }) ?? task
        owners.set(channel, task.id)
        thisRun.add(task.id)
        const playbook = whenReady(asked ? Promise.resolve(undefined) : findPlaybook(paths, request.message, deps.meaning).catch((error) => { flog('tasks', error); return undefined }))
        const hint = (): string => { const found = playbook(); return found ? playbookContext(found) : '' }
        const extra: TaskTurn | undefined = asked
          ? { context: withScheduled(asked, `This message answers your question in the task below; continue that task with it.\nThe task, verbatim:\n${asked.goal}`) }
          : resumed ? { context: withScheduled(resumed, `Continue the original task with this new instruction. Inspect the current state before repeating any action.\nOriginal task: ${resumed.goal}`) }
          : request.scheduled ? { get context() { return [scheduledTurn(request.context), hint()].filter(Boolean).join('\n\n') } }
          : { get context() { return hint() || undefined } }
        after = await turn(task.id, { ...request, channel }, extra)
        if (after?.state === 'running') await carryOn(after.id, nextReason(after), '', channel)
        else await finished(after)
      } catch (error) {
        const cancelled = stopped.has(channel)
        const failed = task ? await edit(task.id, t => { if (t.state === 'running' || t.state === 'queued') closeJob(t, cancelled ? 'stopped' : 'failed', cancelled ? 'Stopped by you' : `Failed: ${error instanceof Error ? error.message : String(error)}`) }, () => cancelled ? undefined : { channel, error, goal: request.message }) : undefined
        if (!failed && !cancelled) await close(undefined, channel, error, request.message).catch(failure => flog('tasks', failure))
        await finished(failed)
        if (cancelled) return
        throw error
      } finally {
        try {
          taskQueued(botId, await hasUnread(paths, botId))
        } finally { release(channel) }
      }
    },
    stopChannel: async (channel: string): Promise<void> => {
      stopped.add(channel)
      deps.abort(channel)
      for (const task of (await listTasks(paths)).filter(t => channelOf(t) === channel && ['queued', 'running', 'waiting'].includes(t.state))) {
        approvalScopes.delete(task.id); approved.delete(task.id); alwaysFor.delete(task.id); held.delete(task.id); declined.delete(task.id); trails.delete(task.id)
        await edit(task.id, t => { if (['queued', 'running', 'waiting'].includes(t.state)) closeJob(t, 'stopped', 'Stopped by you') })
      }
    },
    async resume(settled?: () => Promise<void>): Promise<void> {
      const tasks = await listTasks(paths)
      for (const task of tasks) if (['queued', 'running', 'waiting'].includes(task.state)) owners.set(channelOf(task), task.id)
      const shown = new Set<string>()
      for (const task of tasks) if (task.unshown !== undefined) {
        const key = `${channelOf(task)}\n${task.unshown}`
        if (!shown.has(key)) { const selected = task.unshownKind === 'stop' ? fixedClosing('stop', closingLang([], task.unshown) === 'ko') : modelClosing(task.unshown); if (!selected || !await deliverClosing(task, selected)) continue; shown.add(key) }
        await edit(task.id, t => { delete t.unshown; delete t.unshownKind; t.answered = true; if (['running', 'queued'].includes(t.state)) t.state = 'waiting' })
      }
      const decided: [DelegatedTask, ReturnType<typeof restartJob>][] = []
      for (const task of tasks.filter(t => ['queued', 'running', 'waiting'].includes(t.state))) {
        const mine = (): boolean => thisRun.has(task.id) || channels.has(channelOf(task))
        if (mine()) continue
        if (task.endReason && (task.state === 'queued' || task.state === 'waiting') && (!task.answered || task.team?.members.some(m => !m.told))) {
          await edit(task.id, () => undefined, t => t.state === 'queued' || t.state === 'waiting' ? { channel: channelOf(t) } : undefined)
          continue
        }
        await edit(task.id, t => { if (!mine() && ['queued', 'running', 'waiting'].includes(t.state)) decided.push([task, restartJob(t, new Date((deps.now ?? Date.now)()))]) })
      }
      await settled?.()
      for (const [task, decision] of decided) {
        if (decision === 'resume') void carryOn(task.id, 'restart').catch(error => flog('tasks', error))
        else if (decision === 'report') void report(task.id, channelOf(task)).catch(error => flog('tasks', error))
      }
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
    async lend(botId: string, goal: string, what: { words: string; url: string }, waitMs: number, signal: AbortSignal): Promise<'approve' | 'always' | 'cancel' | 'later'> {
      const channel = `bot-${botId}`
      if (channels.has(channel)) return 'cancel'
      const task = await createTask(paths, goal, botId)
      await edit(task.id, t => { t.state = 'running'; t.lent = true })
      owners.set(channel, task.id)
      acquire(channel)
      const stop = () => void edit(task.id, t => { if (t.state === 'running') closeJob(t, 'failed', 'The waiting card was closed.') })
      signal.addEventListener('abort', stop, { once: true })
      try {
        const said = await this.askFor(channel, async () => 'approve', waitMs)!(what)
        return said === 'approve' && (await listTasks(paths)).find(t => t.id === task.id)?.approvals.some(a => a.url === what.url && a.answer === 'approve-task') ? 'always' : said
      } finally {
        signal.removeEventListener('abort', stop)
        await edit(task.id, t => { if (t.state === 'running') closeJob(t, 'delivered', 'Done') })
        owners.delete(channel)
        release(channel)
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
