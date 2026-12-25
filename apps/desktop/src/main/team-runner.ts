import { botOfPlace, roomOfChannel, workChannel } from '../shared/place.js'
import { ANSWER_NOW, EngineCallError, jobBoard, landedLine, withNotes, continuationPrompt, outputCards, addressable, askPart, dropPart, jobPart, partName, askTeammateTool, changeLinks, linkDecision, linkRoster, readLinks, backgroundOpen, jobDueMs, LATE_CEILING_MS, RESULT_STEP_MS, handBackTool, inboxItem, keepNames, listTasks, LOOKUP_MAX_CALLS, memberLifecycle, memberOpen, memberPersona, memberTask, noteDone, peerLanded, rootLeft, rootOf, runBot, TEAM_ANSWER_MS, teamNote, updateTask, type AgentLoopResult, type AgentTool, type DelegatedTask, type Engine, type EnqueueResult, type MemberOutcome, type MemberRedo, type PeerBack, type PeerSend, type SentWho, type TeamMember, type FileCard, type ToolSessionJob, type VaultPaths } from 'core'
import { withAttached } from 'core/src/attached-names'
import type { Ask } from './page-actions.js'
import { asBackground, inCallerSlot, workerPool } from './worker-pool.js'
import { flog } from './flog.js'
import { askedIn, isKorean } from './task-closing.js'
import { asides, endPartStep, notePartStep, turnGoals } from './turn-state.js'
import { closeFollowUps, followUp, followUpSaid, followUpsWaiting, leaveNote, openFollowUps, readingFollowUps, takeFollowUps, takeNotes } from './midstream-followup.js'
import { PART_WATCH_MS, settled, stallWatch, type WatchEnd } from './stall-watch.js'
import { assignTool, buildTool, steerTool, stopTool, tellParts, jobParts, jobRoom, openJobOf, ROOM_JOB_OPEN, PART_RETRIES, causeOfKind, partView, retryPart, sameWork, type PartCause, type AssignHost, employeeWriteBack, chainPart, partOutcome, markLate, friendPart, friendLanded, handedBackYet, partFact, backToWork, loadBots, notePartEnd, partRoom, recordSent, type Friend, type FriendBot, type OutboxEntry } from 'core'
import { roleMenu } from './tool-kit.js'
import { partTools, REPORT_ROUND_MS, reserveOf } from './part-tools.js'

const MIN_PART_MS = TEAM_ANSWER_MS / 2
const SOFT_SHARE = 0.5
const RETRY_MS = 9_000
const RETRIED: readonly (string | undefined)[] = ['never-started', 'stalled', 'error', 'no-result']
const ASK_CARD_MS = 12_000
const FAILING_CHARS = 160
export const emptyRetryNote = (words: readonly string[], others: readonly string[]): string => [
  'Your part came back with nothing. What the person said for this work, a line each:', ...words.map(line => `- ${line.slice(0, 400)}`),
  ...(others.length ? [`The other parts: ${others.join(', ')}.`] : []),
  'Your part is the piece of their words your brief is about. Search for it again in their words: the place, thing or name exactly as the person wrote it, not as your brief or your last search spelled it.',
].join('\n')

type Deps = Parameters<typeof runBot>[0]
export const memberLane = (channel: string, taskId: string, id: string): string => `${channel}~team-${taskId}-${id}`
const laneMember = (lane: string): RegExpExecArray | null => /^(bot-[^~]+)~team-([^~]+)-(m\d+)$/.exec(lane)
export const leadOf = (lane: string): string => laneMember(lane)?.[1] ?? lane
export const rebriefLine = (brief: string): string => `Your part changed. Work to this brief now, in place of the one before:\n${brief}`
export const tellLine = (line: string): string => `The person added this for the whole job. Keep your part and work to it from now on:\n${line}`
export interface PeerReach { reads(job: string, part: string): boolean; brief(job: string, part: TeamMember, line: string): Promise<void>; note(job: string, part: string, line: string): void; drop(job: string, parts: readonly string[]): Promise<void> }

export interface MakeJob { what: string; lane: string; signal: AbortSignal; tokenBudget: number; onStart(): void; onToken(): void; onStep(line: string): void; onUsage(tokens: number): void; waitingForPerson(): boolean; takeSteer(): string[]; steered(signal: AbortSignal): Promise<void>; onObservation(tool: string, observation: string): Promise<void>; resumed?: Resumed }
export interface Resumed { prompt: string; since: number; made: readonly FileCard[] }
export interface Made { answer: string; files?: FileCard[]; asked?: boolean }
export interface TurnKit {
  engine: Deps['engine']; workdir: Deps['workdir']; guided: boolean; said(): string
  toolsFor(lane: string): Promise<AgentTool[]>
  make?(job: MakeJob): Promise<Made>
}
export interface PartCards { ask(confirm: Ask, waitMs?: number): Ask; waiting(): boolean; end(): Promise<void> }

const TERMINAL = ['done', 'failed', 'stopped']
const newest = (before: readonly FileCard[], after: readonly FileCard[]): FileCard[] => [...before.filter(one => !after.some(card => card.name === one.name)), ...after]
const resumedPart = (task: DelegatedTask, m: TeamMember): Resumed | undefined => m.own && task.record?.resumedAt && m.hiredAt <= task.record.resumedAt ? { prompt: m.attempts?.length ? continuationPrompt(task, 'limit') : task.goal, since: Date.parse(m.hiredAt), made: m.cards ?? [] } : undefined

export function teamRunner(deps: {
  paths: VaultPaths
  askFor(channel: string, confirm: Ask, waitMs?: number): Ask | undefined
  partCards?(job: { botId: string; goal: string; scheduled: boolean; room?: string | undefined }): PartCards
  closeSession(key: string): void
  endLane(lane: string): void
  step(channel: string, line: string): void
  changed(): void
  memberStarted?(taskId: string, id: string): void
  stop?(channel: string): Promise<void>
  run?: typeof runBot
  answerMs?: number
  peer?(entry: { friend: string; bot?: string; text: string; from: 'bot'; thread: string; job: string; part: string }): Promise<{ reachable: boolean } | { refused: string }>
  sendPeer?(send: PeerSend): Promise<EnqueueResult>
  peers?: PeerReach
  pageDown?(lane: string): string | undefined
  closing?(): boolean
  person?(): string
}) {
  const { paths } = deps
  const answerMs = deps.answerMs ?? TEAM_ANSWER_MS, scale = answerMs / TEAM_ANSWER_MS
  const taskDue = (task: DelegatedTask): number => Math.max(Date.parse(task.record?.resumedAt ?? task.createdAt) + (task.team?.members.some(m => m.background) ? jobDueMs(task.team.members) * scale : answerMs), ...(task.team?.members ?? []).filter(m => m.parentId === null && !!m.botId && m.background && !m.givenBy).map(m => Date.parse(m.hiredAt) + answerMs))
  const reading = new Map<string, Set<string>>()
  const live = new Map<string, { control: AbortController; channel: string; me?: TeamMember }>()
  const inflight = new Map<string, number>()
  const notes = new Map<string, string>()
  const roles = new Map<string, string>()
  const halting = new Set<string>()
  const leads = new Map<string, { job: ToolSessionJob; spent: number }>()
  let report: ((channel: string, taskId: string) => void | Promise<void>) | undefined
  const laterKits = new Map<string, TurnKit>()
  const kits = new Map<string, TurnKit>()
  const told = new Set<string>()
  const leadWaits = new Map<string, (() => void)[]>()
  const pendingReports = new Map<string, Promise<void>>()
  const charge = (leadChannel: string, tokens: number) => { const lead = leads.get(leadChannel); if (!lead) return false; lead.spent += tokens; lead.job.onUsage?.(tokens); return true }
  const channelOf = workChannel
  const now = () => new Date().toISOString()
  const looked = new Map<string, { sources: string[]; names: Set<string>; kept: string[] }>()
  const partCards = new Map<string, PartCards>()
  const waitsForPerson = (key: string): boolean => partCards.get(key)?.waiting() ?? false
  const find = async (taskId: string) => (await listTasks(paths)).find(t => t.id === taskId)
  const jobIn = async (leadChannel: string): Promise<{ mine?: DelegatedTask; job?: DelegatedTask; task?: DelegatedTask; owner?: string }> => {
    const tasks = await listTasks(paths), mine = tasks.find(t => t.state === 'running' && channelOf(t) === leadChannel)
    const job = mine?.from ? (jobParts(mine).length ? mine : undefined) : openJobOf(tasks, roomOfChannel(leadChannel) ?? '')
    const task = job ?? mine, theirs = job && job.botId !== botOfPlace(leadChannel)
    return { ...(mine ? { mine } : {}), ...(job ? { job } : {}), ...(task ? { task } : {}), ...(theirs ? { owner: (await named(job.botId)).name } : {}) }
  }
  const mineIn = async (leadChannel: string): Promise<DelegatedTask | undefined> => { const { task, owner } = await jobIn(leadChannel); return owner ? undefined : task }
  const noteKey = (channel: string, room?: string): string => room ? `${channel}#${room}` : channel
  const remember = (task: DelegatedTask) => { const key = noteKey(channelOf(task), task.room); if (task.team && !TERMINAL.includes(task.state)) notes.set(key, teamNote(task.team)); else notes.delete(key) }
  async function change<T>(taskId: string, work: (task: DelegatedTask, tasks: readonly DelegatedTask[]) => T): Promise<T | undefined> {
    if (deps.closing?.()) return undefined
    let out: T | undefined
    const task = await updateTask(paths, taskId, (t, all) => { out = work(t, all) })
    if (task) remember(task)
    deps.changed()
    return task ? out : undefined
  }
  async function tell(taskId: string, leadChannel: string, due = false): Promise<void> {
    while (leads.has(leadChannel)) await new Promise<void>(go => leadWaits.set(leadChannel, [...(leadWaits.get(leadChannel) ?? []), go]))
    const task = await find(taskId)
    if (!task || TERMINAL.includes(task.state) || halting.has(leadChannel) || told.has(taskId)) return
    const open = backgroundOpen(task)
    if (open && !due) return
    if (!open) told.add(taskId)
    await report?.(leadChannel, taskId)
  }
  function leadDone(leadChannel: string): void {
    const waits = leadWaits.get(leadChannel) ?? []
    leadWaits.delete(leadChannel)
    for (const go of waits) go()
  }
  const tokensLeft = async (taskId: string) => { const tasks = await listTasks(paths), task = tasks.find(t => t.id === taskId); return (task ? rootLeft(tasks, rootOf(task)) - (leads.get(channelOf(task))?.spent ?? 0) : 0) - (inflight.get(taskId) ?? 0) }

  async function noteEnded(taskId: string, ids: readonly string[]): Promise<void> {
    const task = await find(taskId)
    if (task) for (const id of ids) await notePartEnd(paths, task, id).catch(error => flog('team', error))
  }
  async function release(taskId: string, ids: string[]): Promise<void> {
    if (!ids.length) return
    const freed = await change(taskId, task => (task.team?.members ?? []).filter(m => ids.includes(m.id)).map(m => { memberLifecycle.release(m, now()); return { key: m.sessionKey, id: m.id, peer: !!m.botId && !m.friend } })) ?? []
    for (const one of freed) if (one.key) deps.closeSession(one.key)
    for (const id of ids) { live.get(`${taskId}/${id}`)?.control.abort(); const wait = partWaits.get(`${taskId}/${id}`); partWaits.delete(`${taskId}/${id}`); wait?.go() }
    await deps.peers?.drop(taskId, freed.filter(one => one.peer).map(one => one.id))
    await noteEnded(taskId, ids)
  }

  async function noteSaved(taskId: string, id: string, files: readonly FileCard[], before?: readonly FileCard[]): Promise<void> {
    if (files.length) await change(taskId, task => { const m = task.team?.members.find(one => one.id === id); if (m) m.cards = newest(before ?? m.cards ?? [], files) }).catch(error => flog('team', error))
  }

  async function runOne(taskId: string, leadChannel: string, id: string, signal: AbortSignal | undefined, kit: TurnKit, budget: number, redo?: MemberRedo, until?: number): Promise<{ retry: boolean; used: number; due: number; next?: string }> {
    const key = `${taskId}/${id}`, lane = memberLane(leadChannel, taskId, id)
    const control = new AbortController(), stop = () => control.abort()
    if (signal?.aborted) control.abort(); else signal?.addEventListener('abort', stop, { once: true })
    const entry: { control: AbortController; channel: string; me?: TeamMember } = { control, channel: leadChannel }
    live.set(key, entry)
    if (!control.signal.aborted) openFollowUps(lane)
    control.signal.addEventListener('abort', () => closeFollowUps(lane), { once: true })
    let handed: NonNullable<MemberOutcome['handBack']> | undefined, candidate: NonNullable<MemberOutcome['handBack']> | undefined, handBackAttempted = false, handBackRefusal = ''
    const takeSteer = (): string[] => { const said = takeFollowUps(lane); if (said.length) { handed = candidate = undefined; handBackAttempted = false } return said }
    const steering = { takeSteer, steered: (heard: AbortSignal) => followUpSaid(lane, heard) }
    const stepped = (line: string): void => { notePartStep(key, line) }
    let retry = false, next: string | undefined, used = 0, role = id, goal = '', askRoom = { botId: '' } as { room?: string | undefined; botId: string }, board = '', source: { botId: string; id: string } | undefined, due = Date.now() + answerMs
    let resumed: Resumed | undefined
    let watched: WatchEnd | undefined, refusedKind = false, acted = false, inTools = 0, cause: PartCause | undefined, failing = ''
    const watch = stallWatch({ start: PART_WATCH_MS.start * scale, silence: PART_WATCH_MS.silence * scale }, () => inTools > 0 || waitsForPerson(key), reason => { watched = reason; control.abort() })
    let charged = leads.has(leadChannel)
    try {
      const me = await change(taskId, task => { const m = task.team?.members.find(one => one.id === id); goal = task.goal; askRoom = { room: task.room, botId: task.botId }; source = task.inbox ? { botId: task.botId, id: task.inbox } : undefined; due = taskDue(task); if (m?.state === 'hired' && !m.botId && (task.state === 'running' || (m.background && !TERMINAL.includes(task.state)))) { resumed = resumedPart(task, m); board = jobBoard(task, id); return memberLifecycle.start(m)! } return undefined })
      if (!me) return { retry, used, due }
      entry.me = me
      if (resumed && source) resumed = { ...resumed, prompt: withAttached(resumed.prompt, (await inboxItem(paths, source.botId, source.id))?.request?.attachments) }
      if (until) due = until
      deps.memberStarted?.(taskId, id)
      role = partName(me, false); roles.set(key, role)
      if (me.background) charged = false
      const session = `${me.sessionKey}${me.attempts?.length ? `-${me.attempts.length}` : ''}`
      let answer = '', asked = false, errored = false
      let timedOut = false, hardStop: ReturnType<typeof setTimeout> | undefined
      const sources = new Set<string>(), names = new Set<string>(), kept: string[] = []
      const before = redo && looked.get(key)
      if (before) { looked.delete(key); for (const url of before.sources) sources.add(url); for (const name of before.names) names.add(name); kept.push(...before.kept) }
      reading.set(key, sources)
      let startedAt: number | undefined, reserveMs = 0
      const toolRound = new AbortController()
      control.signal.addEventListener('abort', () => toolRound.abort(), { once: true })
      due -= RESULT_STEP_MS * scale
      const cut = (): void => { timedOut = true; control.abort() }
      const ceiling = (ms: number): void => { hardStop = setTimeout(() => waitsForPerson(key) ? ceiling(LATE_CEILING_MS * scale) : cut(), ms) }
      ceiling(Math.max(due, Date.now() + answerMs) + LATE_CEILING_MS * scale - Date.now())
      const sent = (): void => { watch.dispatched() }
      const heard = (): void => { watch.responded() }
      const begun = () => {
        if (!me.lookup || startedAt !== undefined) return
        startedAt = Date.now()
        if (!redo && !until) due = Math.max(due, startedAt + MIN_PART_MS * scale)
        const window = due - startedAt
        reserveMs = reserveOf(window, scale)
        clearTimeout(hardStop)
        hardStop = setTimeout(cut, window)
      }
      const left = (): number => (due - Date.now()) / scale
      const soft = (): number => { const from = startedAt ?? Date.now(); return Math.max(0, (Math.max(due, from + MIN_PART_MS * scale) - from) * SOFT_SHARE) }
      const cards: FileCard[] = []
      let closeNow: (() => Promise<void>) | undefined
      try {
        control.signal.throwIfAborted()
        let saved = resumed?.made ?? []
        if (me.own) do {
          const made = await settled(kit.make!({ what: me.brief, lane, signal: control.signal, tokenBudget: Math.max(0, budget - used), waitingForPerson: () => waitsForPerson(key), ...steering, ...(resumed ? { resumed } : {}),
            onObservation: (tool, observation) => noteSaved(taskId, id, outputCards([{ tool, args: {}, observation }], '')),
            onStart: sent,
            onToken: () => { inTools = 0; heard() },
            onStep: line => { acted = true; inTools = 1; heard(); stepped(line); deps.step(leadChannel, line) },
            onUsage: tokens => { inTools = 0; heard(); used += tokens; inflight.set(taskId, (inflight.get(taskId) ?? 0) + tokens) },
          }), control.signal)
          answer = made.answer; asked = !!made.asked
          if (made.files?.length) { await noteSaved(taskId, id, made.files, saved); saved = newest(saved, made.files) }
        } while (!control.signal.aborted && takeSteer().length)
        else {
          const menu = roleMenu(await kit.toolsFor(lane), 'teammate', me.lookup)
          const handBack = handBackTool(me, left, (back, ready) => { candidate = back; if (ready) handed = back }, names)
          const timed = async <T>(tool: AgentTool, work: () => Promise<T>): Promise<T> => {
            if (tool.effect !== 'read') acted = true
            inTools++
            try { return await work() } finally { inTools--; heard() }
          }
          const noted = (tool: AgentTool): AgentTool => ({
            ...tool, run: (args, context) => timed(tool, () => tool.run(args, context)),
            ...(tool.runRich ? { runRich: (args, context) => timed(tool, () => tool.runRich!(args, context)) } : {}),
          })
          const tools = [...(me.lookup ? partTools(menu, () => me.brief, { left, searchDue: () => due - reserveMs }, sources, kept) : menu).map(tool => withNotes(keepNames(tool, names), () => takeNotes(lane))), { ...handBack, run: async (args: Record<string, unknown>, context: Parameters<AgentTool['run']>[1]) => {
            handBackAttempted = true
            const out = await handBack.run(args, context)
            handBackRefusal = out
            if (!handed) flog('team', `hand-back not taken role=${role}: ${out.slice(0, 200)}`)
            if (handed && followUpsWaiting(lane)) { handed = candidate = undefined; handBackAttempted = false }
            else if (handed) { closeFollowUps(lane); toolRound.abort() }
            return out
          } }].map(noted)
          let prompt = memberTask(me, goal, redo, new Date(), {}, board)
          const language = await askedIn(deps.paths, { ...askRoom, goal })
          closeNow = async () => {
            const last = new AbortController(), end = (): void => last.abort()
            let expired = false
            entry.control = last
            signal?.addEventListener('abort', end, { once: true })
            const over = setTimeout(() => { expired = true; end() }, LATE_CEILING_MS * scale)
            try {
              answer = (await settled((deps.run ?? runBot)({ engine: kit.engine, workdir: kit.workdir, tools: tools.filter(tool => tool.name === 'hand_back') }, `${ANSWER_NOW} What you read:\n${kept.join('\n\n').slice(0, 6000)}`, {
                signal: last.signal, persona: memberPersona(me), context: { language }, session: `${session}-last`, guided: kit.guided, tokenBudget: Math.max(0, budget - used), role: 'teammate',
                onUsage: tokens => { used += tokens; if (!(charged && charge(leadChannel, tokens))) inflight.set(taskId, (inflight.get(taskId) ?? 0) + tokens) },
              }), last.signal)).answer
            } finally {
              clearTimeout(over)
              signal?.removeEventListener('abort', end)
              if (last.signal.aborted && !expired) timedOut = false
            }
          }
          for (let round = 0; ; round++) {
            const stepAt = Date.now()
            const helper = { engine: kit.engine, workdir: kit.workdir, tools }
            const result = await settled((deps.run ?? runBot)(helper, prompt, {
              signal: toolRound.signal, persona: memberPersona(me), context: { language }, session, guided: kit.guided, tokenBudget: Math.max(0, budget - used), role: 'teammate',
              onStart: () => { sent(); begun() },
              onUsage: tokens => { heard(); begun(); used += tokens; if (!(charged && charge(leadChannel, tokens))) inflight.set(taskId, (inflight.get(taskId) ?? 0) + tokens) },
              waitingForPerson: () => waitsForPerson(key), ...steering,
              onStep: line => { heard(); stepped(line) },
              onToken: () => { heard(); begun() },
              ...(me.lookup ? { lookup: true, maxCalls: LOOKUP_MAX_CALLS, deadlineMs: soft() } : {}),
            }).catch((error: unknown): AgentLoopResult => { if (handed && !control.signal.aborted) return { answer: '', steps: [], fellBack: false }; throw error }), control.signal)
            if (!round && me.lookup) flog('team', `first-step role=${role} ms=${Date.now() - stepAt} answered=${!!result.answer.trim()}`)
            answer = result.answer; asked = !!result.asked; cards.push(...result.files ?? [])
            const late = control.signal.aborted ? [] : takeSteer()
            if (late.length) { prompt = late.join('\n\n'); continue }
            if (handed) break
            if (round < Math.floor(left() / REPORT_ROUND_MS) && !control.signal.aborted && !result.asked && !result.budgetExhausted) {
              if (handBackAttempted) { prompt = handBackRefusal; continue }
            }
            break
          }
        }
      } catch (error) { errored = true; refusedKind = error instanceof EngineCallError && (error.kind === 'auth' || error.kind === 'quota' || error.kind === 'rate'); if (error instanceof EngineCallError) cause = causeOfKind(error.kind); failing = error instanceof Error ? error.message : String(error); flog('team', error) }
      closeFollowUps(lane)
      if (timedOut && !handed && !candidate && kept.length && closeNow && !signal?.aborted && !halting.has(leadChannel)) await closeNow().catch((error: unknown) => flog('team', error))
      watch.release()
      const back = (handed || candidate && handBackAttempted) && !halting.has(leadChannel) && !signal?.aborted ? handed ?? candidate : undefined
      const outcome: MemberOutcome = { ...(back ? { answer: '', handBack: back } : asked && !control.signal.aborted ? { answer, asked: true } : { answer }), files: cards }
      clearTimeout(hardStop)
      reading.delete(key)
      const down = deps.pageDown?.(lane)
      await change(taskId, task => {
        if (!charged) task.tokensUsed = (task.tokensUsed ?? 0) + used
        const m = task.team?.members.find(one => one.id === id)
        if (m && m.state !== 'released' && !(control.signal.aborted && !timedOut && halting.has(leadChannel))) {
          memberLifecycle.finish(m, outcome, now())
          if (partFact(m).as === 'ended') {
            m.ended = timedOut ? 'timed-out' : watched ?? (control.signal.aborted ? 'stopped' : errored ? 'error' : 'no-result')
            const line = (m.ended === 'error' ? failing : '') || down
            Object.assign(m, { cause: m.ended === 'timed-out' || m.ended === 'stopped' ? m.ended : cause && cause !== 'other' ? cause : down ? 'page-tool' : 'other', ...(line ? { failing: line.replace(/\s+/g, ' ').trim().slice(0, FAILING_CHARS) } : {}) })
          }
          const fact = partFact(m), tried = m.attempts?.length ?? 0
          const open = (fact.as === 'nothing' || RETRIED.includes(fact.reason)) && !refusedKind && !timedOut && !signal?.aborted && !halting.has(leadChannel) && !TERMINAL.includes(task.state)
          if (open && !acted && tried < PART_RETRIES && due - Date.now() >= RETRY_MS * scale && budget - used > 0) {
            m.attempts = [...(m.attempts ?? []), { by: fact.by, ended: fact.reason ?? 'no-result' }]
            backToWork(task, m, 'hired'); retry = true
            looked.set(key, { sources: [...sources], names, kept: [...kept] })
          }
        }
        if (m && !retry && m.state !== 'hired') noteDone(task, 'part', `${partName(m, false)}: ${m.handBack ? `${m.handBack.status}, ${m.handBack.items.length} items` : m.state}`)
        if (m && !retry) next = chained(task, m)
      })
      if (!retry) { await noteEnded(taskId, [id]); await spread(taskId, id) }
    } catch (error) { await endPart(taskId, id, error) } finally {
      watch.release()
      closeFollowUps(lane)
      endPartStep(key)
      signal?.removeEventListener('abort', stop)
      live.delete(key)
      const cards = partCards.get(key)
      partCards.delete(key)
      await cards?.end()
      if (!charged) { const left = (inflight.get(taskId) ?? 0) - used; if (left > 0) inflight.set(taskId, left); else inflight.delete(taskId) }
      deps.endLane(lane)
      if (!retry) deps.step(leadChannel, isKorean(goal) ? `${role} 끝` : `${role} finished`)
    }
    return { retry, used, due, ...(next ? { next } : {}) }
  }

  function say(taskId: string, leadChannel: string, parts: readonly TeamMember[], line: (part: TeamMember) => string): void {
    for (const part of parts) {
      if (part.botId) { void deps.peers?.brief(taskId, part, line(part)).catch(error => flog('team', error)); continue }
      const me = live.get(`${taskId}/${part.id}`)?.me
      if (me) { delete me.want; delete me.period; Object.assign(me, { brief: part.brief, ...(part.want ? { want: part.want } : {}), ...(part.period ? { period: part.period } : {}) }) }
      void followUp(memberLane(leadChannel, taskId, part.id), line(part))
    }
  }
  async function spread(taskId: string, id: string): Promise<void> {
    const task = await find(taskId), landed = task?.team?.members.find(m => m.id === id)
    if (!task || !landed || partFact(landed).as !== 'found') return
    const line = landedLine(landed), channel = channelOf(task)
    for (const m of jobParts(task)) {
      if (m.id === id || m.friend || m.own || !memberOpen(m)) continue
      if (m.botId) deps.peers?.note(taskId, m.id, line)
      else leaveNote(memberLane(channel, taskId, m.id), line)
    }
  }
  async function tellAll(taskId: string, line: string, card: string): Promise<string[]> {
    let channel = ''
    const told = await change(taskId, task => { channel = channelOf(task); return tellParts(task, line, card) }) ?? []
    say(taskId, channel, told, () => tellLine(line))
    const names = told.map(m => partName(m, false))
    for (const passed of (await listTasks(paths)).filter(t => t.from?.job === taskId && !TERMINAL.includes(t.state) && told.some(m => m.id === t.from!.part))) names.push(...await tellAll(passed.id, line, ''))
    return names
  }

  const chained = (task: DelegatedTask, m: TeamMember): string | undefined => partFact(m).as === 'found' && m.then?.botId && !task.team!.members.some(one => one.givenBy?.task === task.id && one.givenBy.part === m.id) ? chainPart(task, { ...m, then: m.then }, now()) : undefined
  const partWaits = new Map<string, { channel: string; go(next?: string): void }>()
  const named = async (botId: string): Promise<SentWho> => ({ id: botId, name: (await loadBots(paths)).find(one => one.id === botId)?.name.trim() ?? botId })
  async function sendPart(taskId: string, id: string, options: { from?: SentWho; perHour?: number } = {}): Promise<EnqueueResult> {
    const task = await find(taskId), m = task?.team?.members.find(one => one.id === id)
    if (!task || !m?.botId || !deps.sendPeer) return { ok: false, reason: 'target-gone' }
    const from = options.from ?? await named(m.givenBy?.botId ?? task.botId)
    const split = !m.askedBy && !task.from && !task.scheduled
    const sent = await deps.sendPeer({ task, part: { id, brief: m.brief, ...(m.attempts?.length ? { attempt: m.attempts.length } : {}) }, from, to: { id: m.botId, name: m.role }, ...(split ? { split } : {}), ...(options.perHour === undefined ? {} : { perHour: options.perHour }) })
    if (TERMINAL.includes((await find(taskId))?.state ?? '')) await noteEnded(taskId, [id])
    return sent
  }
  async function startPeer(taskId: string, leadChannel: string, id: string): Promise<{ posted: EnqueueResult; landed: Promise<void> }> {
    const key = `${taskId}/${id}`
    const waited = new Promise<string | undefined>(go => partWaits.set(key, { channel: leadChannel, go }))
    const posted = await sendPart(taskId, id)
    if (!posted.ok) {
      partWaits.delete(key)
      await change(taskId, task => { const m = task.team?.members.find(one => one.id === id); if (m?.state === 'hired') Object.assign(m, { state: 'failed', ended: 'never-started', cause: 'other', result: `Failed: not posted (${posted.reason}).`, finishedAt: now() }) })
      await noteEnded(taskId, [id])
      return { posted, landed: Promise.resolve() }
    }
    const landed = (await find(taskId))?.team?.members.find(one => one.id === id)
    if (landed && !memberOpen(landed) && partWaits.delete(key)) return { posted, landed: Promise.resolve() }
    return { posted, landed: waited.then(next => next ? waitPeer(taskId, leadChannel, next) : undefined) }
  }
  async function waitPeer(taskId: string, leadChannel: string, id: string): Promise<void> {
    await (await startPeer(taskId, leadChannel, id)).landed
  }
  async function retry(taskId: string, id: string): Promise<{ ok: true } | { ok: false; reason: string }> {
    let channel = ''
    const again = await change(taskId, task => { channel = channelOf(task); return retryPart(task, id) }) ?? { refused: 'job-gone' }
    if ('refused' in again) return { ok: false, reason: again.refused }
    told.delete(taskId)
    await noteEnded(taskId, [id])
    const { posted, landed } = await startPeer(taskId, channel, id)
    if (!posted.ok) return { ok: false, reason: posted.reason }
    void landed.then(() => tell(taskId, channel)).catch(error => flog('team', error))
    return { ok: true }
  }
  async function peerBack(taskId: string, part: string, back: PeerBack): Promise<void> {
    let landed: ReturnType<typeof peerLanded>, channel = '', next: string | undefined
    let done: Parameters<typeof employeeWriteBack>[1] | undefined
    await change(taskId, task => {
      landed = peerLanded(task, part, back, now()); channel = channelOf(task)
      const m = task.team?.members.find(one => one.id === part)
      if (!landed || !m) return
      noteDone(task, 'part', `${partName(m, false)}: ${m.handBack ? `${m.handBack.status}, ${m.handBack.items.length} items` : m.state}`)
      next = chained(task, m)
      if (m.botId && (m.state === 'done' || m.ended === 'error' || m.ended === 'no-result' || m.ended === 'timed-out')) done = { botId: m.botId, brief: m.brief, result: m.state === 'done' && partOutcome(m) !== 'unfinished' ? m.result ?? '' : '', ...(m.title ? { title: m.title } : {}), ...(m.data ? { data: m.data } : {}) }
    })
    if (!landed!) return
    endPartStep(`${taskId}/${part}`)
    if (done) await employeeWriteBack(paths, done).catch(error => flog('team', error))
    await noteEnded(taskId, [part])
    await spread(taskId, part)
    const wait = partWaits.get(`${taskId}/${part}`)
    partWaits.delete(`${taskId}/${part}`)
    if (wait) wait.go(next)
    else if (next) void waitPeer(taskId, channel, next).then(() => tell(taskId, channel)).catch(error => flog('team', error))
    if (landed! === 'late') told.delete(taskId)
    if (!wait && !next) await tell(taskId, channel)
  }

  async function endPart(taskId: string, id: string, error: unknown): Promise<void> {
    flog('team', error)
    if ((await find(taskId))?.team?.members.find(one => one.id === id)?.friend) return settleFriend(taskId, id, { reason: 'no_answer' })
    await change(taskId, task => {
      const m = task.team?.members.find(one => one.id === id)
      if (m?.state === 'hired' || m?.state === 'working') { memberLifecycle.finish(m, { answer: '' }, now()); m.ended = 'error' }
    })
    await noteEnded(taskId, [id])
  }
  async function settleFriend(taskId: string, part: string, back: { answer?: string; reason?: string }): Promise<void> {
    let landed: ReturnType<typeof friendLanded>, channel = ''
    await change(taskId, task => { landed = friendLanded(task, part, back, now()); channel = channelOf(task) })
    await noteEnded(taskId, [part])
    await spread(taskId, part)
    const wait = partWaits.get(`${taskId}/${part}`)
    partWaits.delete(`${taskId}/${part}`)
    wait?.go()
    if (landed! === 'late') { told.delete(taskId); await tell(taskId, channel) }
  }
  async function sendFriend(entry: Parameters<NonNullable<typeof deps.peer>>[0]): Promise<{ reachable: boolean } | { refused: string }> {
    const queued = await deps.peer!(entry).catch((error: unknown) => { flog('team', error); return { refused: 'no_answer' } })
    if ('refused' in queued) { await settleFriend(entry.job, entry.part, { reason: 'no_answer' }); return queued }
    const task = await find(entry.job), m = task?.team?.members.find(one => one.id === entry.part)
    const lead = task && (await loadBots(paths)).find(one => one.id === task.botId), to = m && partRoom(m)
    if (lead && m && to) await recordSent(paths, { from: { id: lead.id, name: lead.name.trim() }, job: entry.job, to, parts: [{ id: m.id, brief: m.brief }] }).then(() => noteEnded(entry.job, [m.id])).catch(error => flog('team', error))
    return queued
  }
  async function waitFriend(taskId: string, leadChannel: string, m: TeamMember): Promise<void> {
    const waited = new Promise<void>(go => partWaits.set(`${taskId}/${m.id}`, { channel: leadChannel, go: () => go() }))
    await change(taskId, task => { const one = task.team?.members.find(x => x.id === m.id); if (one?.state === 'hired') one.state = 'working' })
    await sendFriend({ friend: m.friend!, ...m.friendBot ? { bot: m.friendBot } : {}, text: m.brief, from: 'bot', thread: leadChannel, job: taskId, part: m.id })
    await waited
  }

  async function supervise(taskId: string, leadChannel: string, id: string, kit: TurnKit, budget: number): Promise<void> {
    let left = budget, last = await runOne(taskId, leadChannel, id, undefined, kit, left)
    while (last.retry) {
      left -= last.used
      const task = await find(taskId), me = task?.team?.members.find(m => m.id === id), others = (task?.team?.members ?? []).filter(m => m.id !== id && m.lookup).map(m => m.role)
      const words = [...new Set([turnGoals.get(leadChannel) || task?.goal || '', ...(asides.get(leadChannel) ?? []).filter(one => one.role === 'user').map(one => one.text)].map(line => line.trim()).filter(Boolean))]
      if (me) deps.closeSession(me.sessionKey)
      last = await runOne(taskId, leadChannel, id, undefined, kit, left, { note: emptyRetryNote(words, others) }, last.due)
    }
    if (last.next) await waitPeer(taskId, leadChannel, last.next)
  }

  const making = new Map<string, Promise<void>>()
  function nextMake(leadChannel: string, work: () => Promise<void>): Promise<void> {
    const bot = botOfPlace(leadChannel) ?? leadChannel, next = (making.get(bot) ?? Promise.resolve()).then(async () => { const free = await workerPool.buildSlot(); try { await work() } finally { free() } })
    making.set(bot, next.catch(() => undefined))
    return next
  }

  async function dispatch(taskId: string, leadChannel: string, ids: string[], kit: TurnKit): Promise<() => Promise<void[]>> {
    const share = Math.floor(Math.max(0, await tokensLeft(taskId)) / ids.length)
    const members = (await find(taskId))?.team?.members ?? []
    const light = new Set(members.filter(m => m.lookup && ids.includes(m.id)).map(m => m.id))
    const friend = (id: string) => deps.peer ? members.find(m => m.id === id && m.friend) : undefined
    const peer = (id: string) => members.some(m => m.id === id && !!m.botId && !m.friend)
    const own = (id: string) => members.some(m => m.id === id && m.own)
    const start = (id: string): Promise<void> => friend(id) ? waitFriend(taskId, leadChannel, friend(id)!) : peer(id) ? waitPeer(taskId, leadChannel, id) : own(id) ? nextMake(leadChannel, () => asBackground(() => supervise(taskId, leadChannel, id, kit, share))) : (light.has(id) ? inCallerSlot : asBackground)(() => supervise(taskId, leadChannel, id, kit, share))
    return () => Promise.all(ids.map(id => start(id).catch(error => endPart(taskId, id, error)).catch(error => flog('team', error))))
  }

  async function later(taskId: string, leadChannel: string, ids: string[], kit: TurnKit): Promise<void> {
    laterKits.set(taskId, kit)
    told.delete(taskId)
    const all = await dispatch(taskId, leadChannel, ids, kit)
    let cap: ReturnType<typeof setTimeout> | undefined, closed = false
    const arm = async (): Promise<void> => {
      const task = await find(taskId)
      if (!task || closed) return
      const wait = taskDue(task) - Date.now()
      if (wait > 0) { cap = setTimeout(() => void arm().catch(error => flog('team', error)), wait); return }
      const late = await change(taskId, t => {
        const ids = markLate(t)
        for (const m of t.team?.members ?? []) { const read = reading.get(`${taskId}/${m.id}`); if (ids.includes(m.id) && read?.size) m.sources = [...read] }
        return { ids, tell: handedBackYet(t) }
      })
      for (const id of late?.ids ?? []) { const wait = partWaits.get(`${taskId}/${id}`); partWaits.delete(`${taskId}/${id}`); wait?.go() }
      if (late?.ids.length && late.tell) void tell(taskId, leadChannel, true).catch(error => flog('team', error))
    }
    await arm()
    let resolveReport!: () => void
    pendingReports.set(taskId, new Promise<void>(resolve => { resolveReport = resolve }))
    void all().finally(() => { closed = true; clearTimeout(cap) }).then(() => tell(taskId, leadChannel)).catch(error => flog('team', error)).finally(() => { pendingReports.delete(taskId); resolveReport() })
  }

  async function halt(channel: string, only?: string): Promise<string[]> {
    const stopped: string[] = [], mine = (key: string): boolean => !only || key.startsWith(`${only}/`)
    halting.add(channel)
    try {
      for (const [key, one] of live) if (one.channel === channel && mine(key)) one.control.abort()
      for (const task of (await listTasks(paths)).filter(t => channelOf(t) === channel && (!only || t.id === only) && t.team?.members.some(m => m.state !== 'released'))) {
        told.add(task.id)
        const keys = await change(task.id, t => {
          if (!t.team) return []
          const open = t.team.members.filter(m => ['hired', 'working', 'waiting', 'reviewing'].includes(m.state))
          for (const m of open) m.ended = 'stopped'
          stopped.push(...open.filter(jobPart).map(m => m.topic || partName(m, false)))
          return memberLifecycle.cancel(t.team, now())
        })
        for (const key of keys ?? []) if (key) deps.closeSession(key)
        await noteEnded(task.id, (task.team?.members ?? []).map(m => m.id))
      }
      if (!only) notes.delete(channel)
      for (const [key, wait] of partWaits) if (wait.channel === channel && mine(key)) { partWaits.delete(key); wait.go() }
    } finally { halting.delete(channel) }
    return stopped
  }

  async function settle(task: DelegatedTask): Promise<void> {
    if (!task.team) return
    for (const m of task.team.members) if (!m.peer) deps.closeSession(m.sessionKey)
    if (TERMINAL.includes(task.state)) { laterKits.delete(task.id); told.delete(task.id); if (task.team.members.some(m => m.state !== 'released')) { await change(task.id, t => { if (t.team) memberLifecycle.cancel(t.team, now()) }); await noteEnded(task.id, task.team.members.map(m => m.id)) } notes.delete(channelOf(task)) }
  }

  return {
    leadEngine(channel: string, engine: Engine): Engine {
      if (laneMember(channel) || !/^bot-[^~]+$/.test(channel) || !engine.runTools) return engine
      const runTools = async (job: ToolSessionJob) => {
        const lead = { job, spent: 0 }
        leads.set(channel, lead)
        try { return await engine.runTools!({ ...job, onUsage: tokens => { lead.spent += tokens; job.onUsage?.(tokens) } }) } finally { if (leads.get(channel) === lead) { leads.delete(channel); leadDone(channel) } }
      }
      return new Proxy(engine, { get: (target, prop) => { if (prop === 'runTools') return runTools; const value = Reflect.get(target, prop, target) as unknown; return typeof value === 'function' ? value.bind(target) : value } })
    },
    tools(channel: string, kit: TurnKit, staffChanged: () => void): AgentTool[] {
      const leadChannel = leadOf(channel), self = botOfPlace(leadChannel) ?? ''
      if (!/^bot-[^~]+$/.test(leadChannel) || laneMember(channel)) return []
      const load = () => mineIn(leadChannel)
      void jobIn(leadChannel).then(({ mine: task }) => {
        const ids = task?.record?.resumedAt && !laterKits.has(task.id) ? (task.team?.members ?? []).filter(m => m.state === 'hired' && m.background && !live.has(`${task.id}/${m.id}`)).map(m => m.id) : []
        return task && ids.length ? later(task.id, leadChannel, ids, kit) : undefined
      }).catch(error => flog('team', error))
      const jobHost: AssignHost = {
        ...(deps.person ? { person: deps.person } : {}),
        change: async work => { const task = await load(); return task ? change(task.id, work) : undefined },
        release: async ids => { const task = await load(); if (task) await release(task.id, ids) },
        later: async ids => { const task = await load(); if (task) await later(task.id, channelOf(task), ids, laterKits.get(task.id) ?? kit) },
        running: async () => {
          const { job, owner } = await jobIn(leadChannel)
          if (!job) return []
          const at = channelOf(job), jobKit = laterKits.get(job.id) ?? kits.get(at) ?? kit
          return [{ parts: job.team?.members ?? [], ...(owner ? { owner } : {}), steerable: (id: string) => job.team?.members.some(m => m.id === id && !!m.botId) ? !!deps.peers?.reads(job.id, id) : readingFollowUps(memberLane(at, job.id, id)), rebrief: (parts: readonly TeamMember[]) => say(job.id, at, parts, part => rebriefLine(part.brief)), tell: (line: string, card: string) => tellAll(job.id, line, card), change: <T>(work: (task: DelegatedTask) => T) => change(job.id, work), later: (ids: string[]) => later(job.id, at, ids, jobKit), release: (ids: string[]) => release(job.id, ids) }]
        },
        self,
        again: async (who, part) => {
          const room = roomOfChannel(leadChannel) ?? ''
          const hit = (await listTasks(paths)).filter(t => jobRoom(t) === room && t.botId === self && !t.from && t.state !== 'stopped').sort((a, b) => b.createdAt.localeCompare(a.createdAt))
            .flatMap(t => (t.team?.members ?? []).filter(m => !!m.botId && !m.friend && m.role === who && partView(m) === 'failed' && sameWork({ covers: m.title ?? '', brief: m.brief }, part)).map(m => ({ t, m })))[0]
          return hit && retry(hit.t.id, hit.m.id)
        },
        peer: async (to, part, options = {}) => {
          const task = options.job ? await find(options.job) : await load(), from = options.from ?? await named(self)
          if (!task || !deps.sendPeer) return { ok: false, reason: 'target-gone' }
          return options.note ? deps.sendPeer({ task, part, from, to, note: true }) : sendPart(task.id, part.id, options.from ? { from: options.from } : {})
        },
        job: taskId => ({ change: work => change(taskId, work), later: async ids => { const task = await find(taskId); if (task) await later(taskId, channelOf(task), ids, laterKits.get(taskId) ?? kit) } }),
      }
      kits.set(leadChannel, kit)
      return [assignTool(paths, jobHost, staffChanged), steerTool(paths, jobHost, staffChanged), ...(deps.stop ? [stopTool(async () => { const room = roomOfChannel(leadChannel), lanes = new Set([leadChannel, ...(await listTasks(paths)).filter(t => jobRoom(t) === room && !TERMINAL.includes(t.state)).map(channelOf)]); const stopped: string[] = []; for (const lane of lanes) stopped.push(...await halt(lane)); void deps.stop!(leadChannel).catch(error => flog('team', error)); return stopped })] : []), ...(kit.make ? [buildTool(jobHost)] : [])]
    },
    async asking(channel: string): Promise<AgentTool[]> {
      const leadChannel = leadOf(channel), self = botOfPlace(leadChannel) ?? '', kit = kits.get(leadChannel)
      if (!kit || laneMember(channel)) return []
      const links = await readLinks(paths).catch(() => ({ rules: [], log: [] }))
      const names = addressable(links.rules, await linkRoster(paths), links.log, { id: self, hop: 0, path: [self] }).filter(mate => mate.id !== self).map(mate => mate.name)
      if (!names.length) return []
      const ask = async (who: string, question: string): Promise<string> => {
        const { task, owner } = await jobIn(leadChannel), mates = await linkRoster(paths), target = mates.find(mate => mate.name === who && mate.id !== self), to = target?.id ?? who
        const line = (outcome: 'delivered' | 'blocked', reason?: string) => ({ at: now(), from: self, to, outcome, ...(reason ? { reason } : {}) })
        const refuse = async (reason: string): Promise<string> => { await changeLinks(paths, links => { links.log.push(line('blocked', reason)) }); return JSON.stringify({ delivered: false, reason }) }
        if (owner) return JSON.stringify({ delivered: false, reason: ROOM_JOB_OPEN, owner })
        if (!task) return refuse('no running work')
        const stored = await readLinks(paths), decided = linkDecision(stored.rules, mates, stored.log, { id: self, hop: task.from?.hop ?? 0, path: [...(task.from?.path ?? []), self] }, to)
        if (!decided.ok || !target) return refuse(decided.ok ? 'target-gone' : decided.reason)
        if (decided.rule.approve) {
          const card = deps.askFor(leadChannel, async () => 'approve', ASK_CARD_MS * scale)
          const said = card ? await card({ words: `${(await named(self)).name} → ${target.name}: ${question}`, url: 'engram://team/ask' }).catch(() => 'cancel' as const) : 'cancel'
          if (said !== 'approve' && said !== 'always') return refuse('declined')
        }
        const id = await change(task.id, t => TERMINAL.includes(t.state) ? undefined : askPart(t, target, question, now()))
        if (!id) return refuse('job gone')
        const sent = await sendPart(task.id, id, decided.rule.perHour === undefined ? {} : { perHour: decided.rule.perHour })
        if (!sent.ok) { await change(task.id, t => dropPart(t, [id])); return refuse(sent.reason) }
        await later(task.id, channelOf(task), [id], laterKits.get(task.id) ?? kit)
        return JSON.stringify({ delivered: true, answers: 'comes back to this room by itself' })
      }
      return [askTeammateTool(names, { ask })]
    },
    async askFriend(channel: string, kit: TurnKit, friend: Pick<Friend, 'id'>, bot: FriendBot, question: string, reachable: boolean): Promise<{ id: string } | { refused: string }> {
      const leadChannel = leadOf(channel)
      const { task, owner } = await jobIn(leadChannel)
      if (owner) return { refused: `${ROOM_JOB_OPEN}: this room's job is ${owner}'s, so the question was not sent.` }
      if (!task || !deps.peer || laneMember(channel)) return { refused: 'No running work in this thread to bring the answer back to.' }
      const made = await change(task.id, (t, all) => friendPart(t, friend, bot, question, now(), all, !reachable)) ?? { refused: 'The work in this thread ended.' }
      if ('refused' in made) return made
      if (reachable) { await later(task.id, channelOf(task), [made.id], kit); return made }
      const queued = await sendFriend({ friend: friend.id, ...bot.lead ? {} : { bot: bot.id }, text: question, from: 'bot', thread: leadChannel, job: task.id, part: made.id })
      return 'refused' in queued ? queued : made
    },
    async askCard(channel: string): Promise<string> {
      return (await jobIn(leadOf(channel))).task?.team?.ask ?? ''
    },
    async landed(entry: OutboxEntry): Promise<void> {
      if (entry.job && entry.part) await settleFriend(entry.job, entry.part, entry.state === 'answered' ? { answer: entry.answer ?? '' } : { reason: entry.state === 'undelivered' ? 'not_delivered' : entry.reason ?? 'no_answer' })
    },
    askFor(channel: string, confirm: Ask, waitMs?: number): Ask | undefined {
      const lane = laneMember(channel)
      if (!lane) return deps.askFor(channel, confirm, waitMs)
      const [, leadChannel, taskId, id] = lane as unknown as [string, string, string, string]
      const key = `${taskId}/${id}`
      return (async what => {
        const task = await find(taskId), part = task?.team?.members.find(m => m.id === id && memberOpen(m))
        if (!task || TERMINAL.includes(task.state) || channelOf(task) !== leadChannel || !part || !deps.partCards) return 'cancel'
        const cards = partCards.get(key) ?? partCards.set(key, deps.partCards({ botId: task.botId, goal: task.goal, scheduled: !!(task.scheduled || task.from), room: task.room })).get(key)!
        const prefix = `${partName(part, false)}: `
        return cards.ask(own => confirm({ ...own, words: own.words.startsWith(prefix) ? own.words.slice(prefix.length) : own.words }), waitMs)({ ...what, words: `${prefix}${what.words}` })
      }) as Ask
    },
    reportTo(tell: (channel: string, taskId: string) => void | Promise<void>): void { report = tell },
    peerBack,
    retry,
    async peerState(taskId: string, part: string, state: 'working' | 'waiting'): Promise<void> {
      await change(taskId, task => { const m = task.team?.members.find(one => one.id === part && !!one.peer); if (m && ['hired', 'working', 'waiting'].includes(m.state) && !TERMINAL.includes(task.state)) m.state = state })
      if (state === 'working') deps.memberStarted?.(taskId, part)
      await noteEnded(taskId, [part])
    },
    reportPending(taskId: string): Promise<void> | undefined { return pendingReports.get(taskId) },
    note: (channel: string, room?: string): string => notes.get(noteKey(channel, room)) ?? '',
    async stop(channel: string, only?: string): Promise<void> { await halt(channel, only) },
    settled: settle,
    async turnEnded(channel: string): Promise<void> {
      for (const task of (await listTasks(paths)).filter(t => channelOf(t) === channel && t.team)) {
        if (TERMINAL.includes(task.state)) { if (task.team!.members.some(m => m.state !== 'released')) await settle(task); continue }
        const lost = task.team!.members.filter(m => ['hired', 'working'].includes(m.state) && !m.background && !live.has(`${task.id}/${m.id}`))
        if (lost.length) await change(task.id, t => { for (const m of t.team?.members ?? []) if (lost.some(l => l.id === m.id) && ['hired', 'working'].includes(m.state)) { m.state = 'failed'; m.ended = 'stopped'; m.result = 'Failed: its lead\'s turn ended.'; m.finishedAt = now() } })
      }
    },
    async resume(): Promise<void> {
      for (const task of (await listTasks(paths)).filter(t => t.team)) {
        if (laterKits.has(task.id) || task.team!.members.some(m => live.has(`${task.id}/${m.id}`))) continue
        for (const m of task.team!.members) if (!m.peer) deps.closeSession(m.sessionKey)
        if (!TERMINAL.includes(task.state)) remember(task)
        else if (task.team!.members.some(m => m.state !== 'released')) await change(task.id, t => { if (t.team) memberLifecycle.cancel(t.team, now()) })
      }
    },
  }
}
