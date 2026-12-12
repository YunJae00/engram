import { addressable, askPart, jobPart, partName, askTeammateTool, changeLinks, classifyEngineError, closeJob, directPart, EngineCallError, jobParts, hireRefusal, linkDecision, linkRoster, readLinks, recover, UNNAMED, ANSWER_NOW, backgroundOpen, jobDueMs, RESULT_STEP_MS, handBackTool, keepRead, timeBoxed, keepSources, LATE_CEILING_MS, listTasks, LOOKUP_MAX_CALLS, LOOKUP_TOOLS, MEMBER_BLOCKED, memberLifecycle, memberPersona, memberTask, noteDone, runBot, skipWalls, TASK_TOKEN_BUDGET, TEAM_ANSWER_MS, teamNote, updateTask, type AgentTool, type DelegatedTask, type Engine, type HealReason, type MemberOutcome, type TeamMember, type FileCard, type ToolSessionJob, type VaultPaths } from 'core'
import type { Ask } from './page-actions.js'
import { asBackground, inCallerSlot } from './worker-pool.js'
import { flog } from './flog.js'
import { withModelCallContext } from './model-call-metrics.js'
import { isKorean } from './task-closing.js'
import { assignTool, steerTool, stopTool, type AssignHost, checkedSearch, teammateOf, employeeWriteBack, isSearchPage, chainPart, lateParts, partOutcome, markLate, friendPart, friendLanded, handedBackYet, handsOn, partFate, slotNamed, backToWork, loadBots, notePartEnd, partRoom, recordSent, type Friend, type FriendBot, type OutboxEntry } from 'core'
import { chatMenu } from './tool-kit.js'

const MIN_PART_MS = TEAM_ANSWER_MS / 2
const SOFT_SHARE = 0.5
const RESERVE_SHARE = 0.25
const REPORT_ROUND_MS = 6_000
const PART_START_MS = 15_000
const PART_STALL_MS = 25_000
const ASK_MS = 12_000
const MIN_ASK_MS = 4_000
const providerKind = (error: unknown): 'auth' | 'quota' | undefined => {
  if (error instanceof EngineCallError) return error.kind === 'auth' || error.kind === 'quota' ? error.kind : undefined
  if (!(error instanceof Error)) return undefined
  const kind = classifyEngineError(error.message)
  return kind === 'auth' || kind === 'quota' ? kind : undefined
}
const tapped = (tool: AgentTool, progressed: () => void): AgentTool => ({
  ...tool,
  run: async (args, context) => { try { return await tool.run(args, context) } finally { progressed() } },
  ...(tool.runRich ? { runRich: async (args: Record<string, unknown>, context: Parameters<AgentTool['run']>[1]) => { try { return await tool.runRich!(args, context) } finally { progressed() } } } : {}),
})
function supervise(control: AbortController, scale: number, held: () => boolean): { started(): void; progressed(): void; release(): void; reason(): 'never-started' | 'stalled' | undefined } {
  let why: 'never-started' | 'stalled' | undefined, alive = false, stallTimer: ReturnType<typeof setTimeout> | undefined
  const stall = (): void => {
    clearTimeout(stallTimer)
    stallTimer = setTimeout(() => {
      if (control.signal.aborted || why) return
      if (held()) { stall(); return }
      why = 'stalled'
      control.abort()
    }, PART_STALL_MS * scale)
  }
  const startTimer = setTimeout(() => {
    if (control.signal.aborted || alive || why) return
    why = 'never-started'
    control.abort()
  }, PART_START_MS * scale)
  return {
    started() { if (alive || control.signal.aborted || why) return; alive = true; clearTimeout(startTimer); stall() },
    progressed() { if (alive && !control.signal.aborted && !why) stall() },
    release() { clearTimeout(startTimer); clearTimeout(stallTimer) },
    reason: () => why,
  }
}

type Deps = Parameters<typeof runBot>[0]
export const memberLane = (channel: string, id: string): string => `${channel}~team-${id}`
const laneMember = (lane: string): RegExpExecArray | null => /^(bot-[^~]+)~team-(m\d+)$/.exec(lane)
export const leadOf = (lane: string): string => laneMember(lane)?.[1] ?? lane

export interface TurnKit {
  engine: Deps['engine']; workdir: Deps['workdir']; guided: boolean; said(): string
  toolsFor(lane: string): Promise<AgentTool[]>
}

const TERMINAL = ['done', 'failed', 'stopped']
const takesThen = (m: TeamMember | undefined, botId: string): boolean => m?.botId === botId && !m.then && ['hired', 'working'].includes(m.state)

export function teamRunner(deps: {
  paths: VaultPaths
  askFor(channel: string, confirm: Ask, waitMs?: number): Ask | undefined
  waitingForPerson(channel: string): boolean
  closeSession(key: string): void
  endLane(lane: string): void
  step(channel: string, line: string): void
  changed(): void
  memberStarted?(taskId: string, id: string): void
  stop?(channel: string): Promise<void>
  run?: typeof runBot
  answerMs?: number
  blocked?(channel: string, error: unknown): void
  peer?(entry: { friend: string; bot?: string; text: string; from: 'bot'; thread: string; job: string; part: string }): Promise<{ reachable: boolean } | { refused: string }>
  owner?(channel: string, working: boolean): void
  closing?(): boolean
}) {
  const { paths } = deps
  const answerMs = deps.answerMs ?? TEAM_ANSWER_MS, scale = answerMs / TEAM_ANSWER_MS
  const taskDue = (task: DelegatedTask): number => Math.max(Date.parse(task.record?.resumedAt ?? task.createdAt) + (task.team?.members.some(m => m.background) ? jobDueMs(task.team.members) * scale : answerMs), ...(task.team?.members ?? []).filter(m => m.parentId === null && (!!m.botId || !!m.givenOver) && m.background && !m.givenBy).map(m => Date.parse(m.hiredAt) + answerMs))
  const ends = (task: DelegatedTask, m: TeamMember, until?: number): number => {
    const base = until ?? taskDue(task)
    if (!slotNamed(m)) return base - RESULT_STEP_MS * scale
    return m.background && until === undefined && (m.late || !(task.team?.lateTold || task.team?.members.some(one => one.late))) ? base + LATE_CEILING_MS * scale : base
  }
  const reading = new Map<string, Set<string>>()
  const live = new Map<string, { control: AbortController; channel: string; release(): void }>()
  const holds = new Map<string, number>()
  const holding = (key: string): boolean => (holds.get(key) ?? 0) > 0
  const hold = async <T>(key: string, work: () => Promise<T>): Promise<T> => {
    holds.set(key, (holds.get(key) ?? 0) + 1)
    try { return await work() } finally { const left = (holds.get(key) ?? 1) - 1; if (left > 0) holds.set(key, left); else holds.delete(key) }
  }
  const inflight = new Map<string, number>()
  const notes = new Map<string, string>()
  const roles = new Map<string, string>()
  const owning = new Map<string, Set<string>>()
  const own = (botId: string, key: string, working: boolean) => {
    const parts = owning.get(botId) ?? new Set<string>(), was = parts.size > 0
    if (working) parts.add(key); else parts.delete(key)
    if (parts.size) owning.set(botId, parts); else owning.delete(botId)
    if (was !== parts.size > 0) deps.owner?.(`bot-${botId}`, working)
  }
  const halting = new Set<string>()
  const leads = new Map<string, { job: ToolSessionJob; spent: number }>()
  let report: ((channel: string, taskId: string) => void | Promise<void>) | undefined
  const laterKits = new Map<string, TurnKit>()
  const told = new Set<string>()
  const leadWaits = new Map<string, (() => void)[]>()
  const pendingReports = new Map<string, Promise<void>>()
  const charge = (leadChannel: string, tokens: number) => { const lead = leads.get(leadChannel); if (!lead) return false; lead.spent += tokens; lead.job.onUsage?.(tokens); return true }
  const channelOf = (task: DelegatedTask) => `bot-${task.botId}`
  const now = () => new Date().toISOString()
  const find = async (taskId: string) => (await listTasks(paths)).find(t => t.id === taskId)
  const remember = (task: DelegatedTask) => { if (task.team && !TERMINAL.includes(task.state)) notes.set(channelOf(task), teamNote(task.team)); else notes.delete(channelOf(task)) }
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
  const tokensLeft = async (taskId: string) => { const task = await find(taskId); return TASK_TOKEN_BUDGET - (task?.tokensUsed ?? 0) - (task ? leads.get(channelOf(task))?.spent ?? 0 : 0) - (inflight.get(taskId) ?? 0) }

  async function noteEnded(taskId: string, ids: readonly string[]): Promise<void> {
    const task = await find(taskId)
    if (task) for (const id of ids) await notePartEnd(paths, task, id).catch(error => flog('team', error))
  }
  async function release(taskId: string, ids: string[]): Promise<void> {
    if (!ids.length) return
    const keys = await change(taskId, task => (task.team?.members ?? []).filter(m => ids.includes(m.id)).map(m => { memberLifecycle.release(m, now()); return m.sessionKey }))
    for (const key of keys ?? []) deps.closeSession(key)
    for (const id of ids) { const one = live.get(`${taskId}/${id}`); one?.release(); one?.control.abort() }
    await noteEnded(taskId, ids)
  }

  async function runOne(taskId: string, leadChannel: string, id: string, signal: AbortSignal | undefined, kit: TurnKit, budget: number, until?: number): Promise<{ retry: boolean; used: number; next?: string }> {
    const key = `${taskId}/${id}`, lane = memberLane(leadChannel, id)
    const control = new AbortController(), stop = () => control.abort()
    if (signal?.aborted) control.abort(); else signal?.addEventListener('abort', stop, { once: true })
    let watch: ReturnType<typeof supervise> | undefined
    live.set(key, { control, channel: leadChannel, release: () => watch?.release() })
    let retry = false, limit: number | undefined, next: string | undefined, used = 0, role = id, goal = '', due = Date.now() + answerMs, ended: TeamMember['state'] | undefined, ownerId = '', handedOn = false, done: { botId: string; brief: string; result: string; title?: string; data?: TeamMember['data'] } | undefined
    let chained: { from: { id: string; name: string }; to: { id: string; name: string }; brief: string; part: string } | undefined
    let charged = leads.has(leadChannel)
    const partKey = `${leadChannel}/${id}`
    try {
      const me = await change(taskId, task => {
        const m = task.team?.members.find(one => one.id === id); goal = task.goal; due = taskDue(task)
        if (halting.has(leadChannel) || control.signal.aborted) return undefined
        if (m?.state === 'hired' && (task.state === 'running' || (m.background && !TERMINAL.includes(task.state)))) { m.attempts = (m.attempts ?? 0) + 1; if (!m.lookup || until !== undefined || m.attempts > 1) limit = ends(task, m, until); return memberLifecycle.start(m)! }
        return undefined
      })
      if (!me) return { retry, used }
      if (me.botId) { ownerId = me.botId; own(me.botId, key, true) }
      if (until) due = until
      deps.memberStarted?.(taskId, id)
      role = partName(me, false); roles.set(key, role)
      if (me.background) charged = false
      watch = supervise(control, scale, () => holding(partKey) || deps.waitingForPerson(leadChannel))
      const gone = new Promise<never>((_, fail) => { const go = () => fail(control.signal.reason); if (control.signal.aborted) go(); else control.signal.addEventListener('abort', go, { once: true }) })
      gone.catch(() => undefined)
      const ready = <T>(work: Promise<T>): Promise<T> => Promise.race([work, gone])
      let mate: Awaited<ReturnType<typeof teammateOf>> = {}, persona = memberPersona(me)
      let answer = '', asked = false, errored = false, caught: unknown
      let handed: NonNullable<MemberOutcome['handBack']> | undefined, candidate: NonNullable<MemberOutcome['handBack']> | undefined, handBackAttempted = false, handBackRefusal = ''
      let timedOut = false, hardStop: ReturnType<typeof setTimeout> | undefined
      const sources = new Set<string>(), kept: string[] = []
      reading.set(key, sources)
      let startedAt: number | undefined, reserveMs = 0
      const toolRound = new AbortController()
      control.signal.addEventListener('abort', () => toolRound.abort(), { once: true })
      if (!slotNamed(me)) due -= RESULT_STEP_MS * scale
      let answering = false, reserve: ReturnType<typeof setTimeout> | undefined
      const readSome = (): boolean => kept.length > 0 || [...sources].some(url => !isSearchPage(url))
      const answerNow = () => {
        if (control.signal.aborted || !readSome()) return
        answering = true; toolRound.abort()
      }
      const cut = (): void => { timedOut = true; control.abort() }
      const ceiling = limit === undefined ? undefined : setTimeout(cut, Math.max(0, limit - Date.now()))
      const atDue = async (): Promise<void> => {
        const task = await find(taskId).catch(() => undefined), m = task?.team?.members.find(one => one.id === id)
        if (!task || !m?.background || !slotNamed(me) || control.signal.aborted || !(m.late || lateParts(task).includes(id))) return cut()
        hardStop = setTimeout(cut, Math.max(0, due + LATE_CEILING_MS * scale - Date.now()))
      }
      const begun = () => {
        if (!me.lookup || startedAt !== undefined) return
        startedAt = Date.now()
        if ((me.attempts ?? 1) <= 1 && !until) due = Math.max(due, startedAt + (me.botId && me.background ? answerMs : MIN_PART_MS * scale))
        const window = due - startedAt
        reserveMs = Math.min(window, Math.max(REPORT_ROUND_MS * scale, window * RESERVE_SHARE))
        hardStop = setTimeout(() => void atDue(), window)
        if (me.botId) reserve = setTimeout(answerNow, window - reserveMs)
      }
      const left = (): number => (due - Date.now()) / scale
      let opener: AgentTool | undefined
      const helperJudged = (tool: AgentTool): AgentTool => tool.name === 'search_web' && me.lookup ? checkedSearch(tool, {
        ask: () => me.brief, due: () => due - reserveMs,
        ...(opener ? { read: (url: string, signal?: AbortSignal) => opener!.run({ url }, { task: me.brief, ...(signal ? { signal } : {}) }) } : {}),
      }) : tool
      const soft = (): number => { const from = startedAt ?? Date.now(); return Math.max(0, (Math.max(due, from + MIN_PART_MS * scale) - from) * SOFT_SHARE) }
      let tools: AgentTool[] = [], readTool = false
      const cards: FileCard[] = []
      const asker = { id: me.botId ?? '', depth: me.depth, ...(me.askedBy ? { askedBy: me.askedBy } : {}) }
      const ask = async (who: string, question: string, toolSignal?: AbortSignal): Promise<string> => {
        const mates = await linkRoster(paths), target = mates.find(mate => mate.name === who), to = target?.id ?? who
        const line = (outcome: 'delivered' | 'blocked', reason?: string) => ({ at: now(), from: asker.id, to, outcome, ...(reason ? { reason } : {}) })
        const refuse = async (reason: string): Promise<string> => { await changeLinks(paths, l => { l.log.push(line('blocked', reason)) }); return JSON.stringify({ delivered: false, reason }) }
        const window = Math.min(ASK_MS * scale, due - reserveMs - Date.now())
        if (window < MIN_ASK_MS * scale) return refuse('no time')
        const stored = await readLinks(paths), peek = linkDecision(stored.rules, mates, stored.log, asker, to)
        if (!peek.ok || !target) return refuse(peek.ok ? 'target gone' : peek.reason)
        const job = await find(taskId)
        const full = job && hireRefusal(job, id, 1, 0, await listTasks(paths))
        if (!job || full) return refuse(full ?? 'job gone')
        if (peek.rule.approve) {
          const card = deps.askFor(leadChannel, async () => 'approve', window)
          const said = card ? await hold(partKey, () => card({ words: `${partName(me, false)} → ${target.name}: ${question}`, url: 'engram://team/ask' }).catch(() => 'cancel' as const)) : 'cancel'
          if (said !== 'approve' && said !== 'always') return refuse('declined')
        }
        const part = await changeLinks(paths, async l => {
          const d = linkDecision(l.rules, mates, l.log, asker, to)
          const made = !d.ok ? { refused: d.reason } : d.rule.approve && !peek.rule.approve ? { refused: 'needs approval' }
            : await change(taskId, (task, all) => { const m = task.team?.members.find(one => one.id === id); return m ? askPart(task, m, target, question, now(), all) : { refused: 'asker gone' } }) ?? { refused: 'job gone' }
          l.log.push('refused' in made ? line('blocked', made.refused) : line('delivered'))
          return made
        })
        if ('refused' in part) return JSON.stringify({ delivered: false, reason: part.refused })
        await recordSent(paths, { from: { id: asker.id, name: me.role }, job: taskId, to: { id: target.id, name: target.name }, parts: [{ id: part.id, brief: question }] }).catch(error => flog('team', error))
        await runPart(taskId, leadChannel, part.id, AbortSignal.any([control.signal, ...(toolSignal ? [toolSignal] : [])]), kit, Math.max(0, budget - used), Date.now() + window)
        const answered = (await find(taskId))?.team?.members.find(one => one.id === part.id)
        for (const item of answered?.handBack?.items ?? []) { kept.push([item.text, ...item.sources].join('\n')); for (const source of item.sources) sources.add(source) }
        return JSON.stringify({ delivered: true, from: target.name, ...(answered?.handBack ? { status: answered.handBack.status, items: answered.handBack.items } : { answered: false }) })
      }
      try {
        if (me.botId) { mate = await ready(teammateOf(paths, me.botId, me.brief)); persona = memberPersona(me, mate) }
        const links = me.botId ? await ready(readLinks(paths).catch(() => ({ rules: [], log: [] }))) : { rules: [], log: [] }
        const askable = links.rules.length ? addressable(links.rules, await ready(linkRoster(paths)), links.log, asker).map(one => one.name) : []
        const pure = directPart(me)
        const menu = chatMenu(await ready(kit.toolsFor(lane))).filter(tool => !MEMBER_BLOCKED.test(tool.name) && (pure ? tool.name === 'work_calculate' : !me.lookup || LOOKUP_TOOLS.has(tool.name)))
        const open = menu.find(tool => tool.name === 'open_page')
        if (open) opener = keepRead(keepSources(skipWalls(open), sources), kept)
        const boxed = (tool: AgentTool): AgentTool => timeBoxed(keepRead(keepSources(skipWalls(helperJudged(tool)), sources), kept), left)
        const handBack = handBackTool(me, left, (back, ready) => { candidate = back; if (ready) { handed = back; toolRound.abort() } })
        const backTool: AgentTool = { ...handBack, run: async (args, context) => {
          handBackAttempted = true
          const out = await handBack.run(args, context)
          handBackRefusal = out
          return out
        } }
        const roundTools: AgentTool[] = [...menu.map(tool => me.lookup ? boxed(tool) : tool), ...(!pure && askable.length ? [askTeammateTool({ ask })] : []), ...(pure ? [] : [backTool])]
        tools = roundTools.map(tool => tapped(tool, () => { if (tool.name !== 'hand_back' && tool.name !== 'work_calculate') readTool = true; watch?.progressed() }))
        let prompt = memberTask(me, goal, undefined, undefined, mate, askable)
        control.signal.throwIfAborted()
        for (let round = 0; ; round++) {
          const stepAt = Date.now()
          handBackRefusal = ''
          const result = await ready((deps.run ?? runBot)({ engine: kit.engine, workdir: kit.workdir, tools }, prompt, {
            signal: toolRound.signal, persona, session: me.sessionKey, guided: kit.guided, tokenBudget: Math.max(0, budget - used), role: 'teammate',
            onStart: () => { begun(); watch?.started() },
            onToken: () => { begun(); watch?.started(); watch?.progressed() },
            onUsage: tokens => { used += tokens; if (!(charged && charge(leadChannel, tokens))) inflight.set(taskId, (inflight.get(taskId) ?? 0) + tokens) },
            waitingForPerson: () => deps.waitingForPerson(leadChannel),
            onStep: line => { watch?.progressed(); if (me.botId) deps.step(`bot-${me.botId}`, line) },
            ...(me.lookup ? { lookup: true, maxCalls: LOOKUP_MAX_CALLS, deadlineMs: soft() } : {}),
          }))
          if (!round && me.lookup) flog('team', `first-step role=${role} ms=${Date.now() - stepAt} answered=${!!result.answer.trim()}`)
          answer = result.answer; asked = !!result.asked; cards.push(...result.files ?? [])
          if (handed) break
          if (round < Math.floor(left() / REPORT_ROUND_MS) && !control.signal.aborted && !result.asked && !result.budgetExhausted) {
            if (handBackRefusal) { prompt = handBackRefusal; continue }
          }
          break
        }
      } catch (error) { caught = error; errored = true; flog('team', error) }
      const provider = providerKind(caught)
      const turn = (task: string, roundTools: AgentTool[]) => (deps.run ?? runBot)({ engine: kit.engine, workdir: kit.workdir, tools: roundTools }, task, {
        signal: control.signal, persona, session: me.sessionKey, guided: kit.guided, tokenBudget: Math.max(0, budget - used), role: 'teammate' as const,
        onStart: () => { watch?.started() },
        onToken: () => { watch?.started(); watch?.progressed() },
        onStep: line => { watch?.progressed(); if (me.botId) deps.step(`bot-${me.botId}`, line) },
        onUsage: tokens => { used += tokens; if (!(charged && charge(leadChannel, tokens))) inflight.set(taskId, (inflight.get(taskId) ?? 0) + tokens) },
      })
      if (answering && !control.signal.aborted && !handed && !provider) {
        asked = false
        await ready(turn(`${ANSWER_NOW} What you read:\n${kept.join('\n\n').slice(0, 6000)}`, tools.filter(tool => tool.name === 'hand_back'))).then(result => { cards.push(...result.files ?? []) }, error => flog('team', error))
      }
      clearTimeout(reserve)
      watch?.release()
      const watched = watch?.reason()
      const halted = halting.has(leadChannel)
      const back = (handed || candidate && handBackAttempted) && !halting.has(leadChannel) && !signal?.aborted ? handed ?? candidate : undefined
      const outcome: MemberOutcome = { ...(back ? { answer: '', handBack: back } : asked && !control.signal.aborted ? { answer, asked: true } : !readTool && !handBackAttempted && !control.signal.aborted && !errored ? { answer } : { answer: '' }), files: cards }
      clearTimeout(hardStop)
      clearTimeout(ceiling)
      reading.delete(key)
      let reopen: string | undefined, drop: string[] | undefined
      await change(taskId, task => {
        if (!charged) task.tokensUsed = (task.tokensUsed ?? 0) + used
        const m = task.team?.members.find(one => one.id === id)
        if (m && m.state !== 'released' && !(control.signal.aborted && !timedOut && halted)) {
          memberLifecycle.finish(m, outcome, now())
          const fate = partFate(m)
          const cutOff = control.signal.aborted && !timedOut && !watched
          const reason: HealReason | undefined = provider ?? (halted || cutOff ? 'stopped' : watched ?? (timedOut || answering ? 'timed-out' : errored ? 'error' : fate.as === 'ended' || fate.as === 'nothing' ? 'no-result' : undefined))
          if (reason && fate.as !== 'found' && fate.as !== 'asking' && fate.as !== 'running') {
            const move = recover(reason, m.attempts ?? 1, (ends(task, m, until) - Date.now()) / scale, m.botId ? 'named' : 'helper')
            if (reason === 'auth' || reason === 'quota') {
              m.ended = 'error'
              if (!jobParts(task).some(one => one !== m && ['running', 'asking', 'found'].includes(partFate(one).as))) {
                closeJob(task, 'failed', 'No model can answer.')
                drop = task.team ? memberLifecycle.cancel(task.team, now()) : []
              }
            } else if (move === 'fail' || halted) { if (fate.as !== 'nothing') m.ended = reason }
            else {
              reopen = m.sessionKey
              m.misses = [...m.misses ?? [], reason]
              if (move === 'reassign') { m.givenOver = m.role; m.role = UNNAMED; delete m.botId; delete m.voice; handedOn = true }
              m.sessionKey = `team-${taskId}-${m.id}~${m.attempts ?? 1}`
              backToWork(task, m, 'hired')
              retry = true
            }
          }
        }
        ended = m?.state
        if (m && !retry && m.state !== 'hired' && m.state !== 'released') noteDone(task, 'part', `${partName(m, false)}: ${m.handBack ? `${m.handBack.status}, ${m.handBack.items.length} items` : m.state}`)
        if (!retry && m && handsOn(m) && m.then?.botId && !task.team!.members.some(one => one.givenBy?.task === taskId && one.givenBy.part === id)) {
          next = chainPart(task, { ...m, then: m.then }, now())
          chained = { from: { id: m.botId ?? task.botId, name: m.botId ? m.role : '' }, to: { id: m.then.botId, name: m.then.who }, brief: m.then.brief, part: next }
        }
        if (!retry && m?.botId && ended === 'done') done = { botId: m.botId, brief: m.brief, result: partOutcome(m) !== 'unfinished' ? m.result ?? '' : '', ...(m.title ? { title: m.title } : {}), ...(ended === 'done' && m.data ? { data: m.data } : {}) }
      })
      if (reopen) deps.closeSession(reopen)
      if (drop) {
        for (const session of drop) deps.closeSession(session)
        deps.blocked?.(leadChannel, caught)
      }
      if (!retry) {
        if (done) await employeeWriteBack(paths, done).catch(error => flog('team', error))
        await noteEnded(taskId, [id])
        if (chained) {
          if (!chained.from.name) chained.from.name = (await loadBots(paths)).find(bot => bot.id === chained!.from.id)?.name ?? '팀'
          await recordSent(paths, { from: chained.from, job: taskId, to: chained.to, parts: [{ id: chained.part, brief: chained.brief }] }).catch(error => flog('team', error))
        }
      }
    } catch (error) { await endPart(taskId, id, error) } finally {
      watch?.release()
      signal?.removeEventListener('abort', stop)
      live.delete(key)
      if (!charged) { const left = (inflight.get(taskId) ?? 0) - used; if (left > 0) inflight.set(taskId, left); else inflight.delete(taskId) }
      deps.endLane(lane)
      if (ownerId && (!retry || handedOn)) own(ownerId, key, false)
      if (!retry) deps.step(leadChannel, isKorean(goal) ? `${role} 끝` : `${role} finished`)
    }
    return { retry, used, ...(next ? { next } : {}) }
  }

  const friendWaits = new Map<string, { channel: string; go(): void }>()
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
    const wait = friendWaits.get(`${taskId}/${part}`)
    friendWaits.delete(`${taskId}/${part}`)
    wait?.go()
    if (landed! === 'late') await report?.(channel, taskId)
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
    const waited = new Promise<void>(go => friendWaits.set(`${taskId}/${m.id}`, { channel: leadChannel, go }))
    await change(taskId, task => { const one = task.team?.members.find(x => x.id === m.id); if (one?.state === 'hired') one.state = 'working' })
    await sendFriend({ friend: m.friend!, ...m.friendBot ? { bot: m.friendBot } : {}, text: m.brief, from: 'bot', thread: leadChannel, job: taskId, part: m.id })
    await waited
  }

  async function runPart(taskId: string, leadChannel: string, id: string, signal: AbortSignal | undefined, kit: TurnKit, budget: number, until?: number): Promise<void> {
    let current = id, cap = until, left = budget
    for (;;) {
      if (halting.has(leadChannel)) return
      const out = await withModelCallContext({ channel: memberLane(leadChannel, current), task: taskId, purpose: 'task' }, () => runOne(taskId, leadChannel, current, signal, kit, left, cap))
      left = Math.max(0, left - out.used)
      if (out.next) { current = out.next; cap = undefined; continue }
      if (!out.retry || halting.has(leadChannel)) return
    }
  }

  async function dispatch(taskId: string, leadChannel: string, ids: string[], kit: TurnKit): Promise<() => Promise<void[]>> {
    const share = Math.floor(Math.max(0, await tokensLeft(taskId)) / ids.length)
    const members = (await find(taskId))?.team?.members ?? []
    const light = new Set(members.filter(m => m.lookup && ids.includes(m.id)).map(m => m.id))
    const friend = (id: string) => deps.peer ? members.find(m => m.id === id && m.friend) : undefined
    const start = (id: string): Promise<void> => friend(id) ? waitFriend(taskId, leadChannel, friend(id)!) : (light.has(id) ? inCallerSlot : asBackground)(() => runPart(taskId, leadChannel, id, undefined, kit, share))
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
      for (const id of late?.ids ?? []) { const wait = friendWaits.get(`${taskId}/${id}`); friendWaits.delete(`${taskId}/${id}`); wait?.go() }
      if (late?.ids.length && late.tell) void tell(taskId, leadChannel, true).catch(error => flog('team', error))
    }
    await arm()
    let resolveReport!: () => void
    pendingReports.set(taskId, new Promise<void>(resolve => { resolveReport = resolve }))
    void all().finally(() => { closed = true; clearTimeout(cap) }).then(() => tell(taskId, leadChannel)).catch(error => flog('team', error)).finally(() => { pendingReports.delete(taskId); resolveReport() })
  }

  async function halt(channel: string): Promise<string[]> {
    const stopped: string[] = []
    halting.add(channel)
    try {
      for (const one of live.values()) if (one.channel === channel) { one.release(); one.control.abort() }
      for (const task of (await listTasks(paths)).filter(t => channelOf(t) === channel && t.team?.members.some(m => m.state !== 'released'))) {
        told.add(task.id)
        const keys = await change(task.id, t => {
          if (!t.team) return []
          stopped.push(...t.team.members.filter(m => jobPart(m) && ['hired', 'working', 'waiting', 'reviewing'].includes(m.state)).map(m => m.topic || partName(m, false)))
          return memberLifecycle.cancel(t.team, now())
        })
        for (const key of keys ?? []) deps.closeSession(key)
        await noteEnded(task.id, (task.team?.members ?? []).map(m => m.id))
      }
      notes.delete(channel)
      for (const [key, wait] of friendWaits) if (wait.channel === channel) { friendWaits.delete(key); wait.go() }
    } finally { halting.delete(channel) }
    return stopped
  }

  async function settle(task: DelegatedTask): Promise<void> {
    if (!task.team) return
    if (TERMINAL.includes(task.state)) for (const [key, one] of live) if (key.startsWith(`${task.id}/`)) { one.release(); one.control.abort() }
    for (const m of task.team.members) deps.closeSession(m.sessionKey)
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
      const leadChannel = leadOf(channel)
      if (!/^bot-[^~]+$/.test(leadChannel) || laneMember(channel)) return []
      const load = async () => (await listTasks(paths)).find(t => t.state === 'running' && channelOf(t) === leadChannel)
      void load().then(task => {
        const ids = task?.record?.resumedAt && !laterKits.has(task.id) ? (task.team?.members ?? []).filter(m => m.state === 'hired' && m.background && !live.has(`${task.id}/${m.id}`)).map(m => m.id) : []
        return task && ids.length ? later(task.id, leadChannel, ids, kit) : undefined
      }).catch(error => flog('team', error))
      const jobHost: AssignHost = {
        change: async work => { const task = await load(); return task ? change(task.id, work) : undefined },
        release: async ids => { const task = await load(); if (task) await release(task.id, ids) },
        later: async ids => { const task = await load(); if (task) await later(task.id, leadChannel, ids, kit) },
        running: async () => (await listTasks(paths)).filter(t => channelOf(t) === leadChannel && !TERMINAL.includes(t.state)).flatMap(job => {
          const jobKit = laterKits.get(job.id)
          return jobKit ? [{ parts: job.team?.members ?? [], change: <T>(work: (task: DelegatedTask) => T) => change(job.id, work), later: (ids: string[]) => later(job.id, leadChannel, ids, jobKit), release: (ids: string[]) => release(job.id, ids) }] : []
        }),
        held: (botId, tasks) => {
          for (const [key, one] of live) {
            const [taskId, id] = key.split('/') as [string, string], task = tasks.find(t => t.id === taskId), member = task?.team?.members.find(x => x.id === id)
            if (one.channel === leadChannel && task && member && takesThen(member, botId)) return { task, member }
          }
          return undefined
        },
        job: taskId => ({ change: work => change(taskId, work), later: ids => later(taskId, leadChannel, ids, laterKits.get(taskId) ?? kit) }),
      }
      return [assignTool(paths, jobHost, staffChanged), steerTool(paths, jobHost, staffChanged), ...(deps.stop ? [stopTool(async () => { const stopped = await halt(leadChannel); void deps.stop!(leadChannel).catch(error => flog('team', error)); return stopped })] : [])]
    },
    async askFriend(channel: string, kit: TurnKit, friend: Pick<Friend, 'id'>, bot: FriendBot, question: string, reachable: boolean): Promise<{ id: string } | { refused: string }> {
      const leadChannel = leadOf(channel)
      const task = (await listTasks(paths)).find(t => t.state === 'running' && channelOf(t) === leadChannel)
      if (!task || !deps.peer || laneMember(channel)) return { refused: 'No running work in this thread to bring the answer back to.' }
      const made = await change(task.id, (t, all) => friendPart(t, friend, bot, question, now(), all, !reachable)) ?? { refused: 'The work in this thread ended.' }
      if ('refused' in made) return made
      if (reachable) { await later(task.id, leadChannel, [made.id], kit); return made }
      const queued = await sendFriend({ friend: friend.id, ...bot.lead ? {} : { bot: bot.id }, text: question, from: 'bot', thread: leadChannel, job: task.id, part: made.id })
      return 'refused' in queued ? queued : made
    },
    async askCard(channel: string): Promise<string> {
      return (await listTasks(paths)).find(t => t.state === 'running' && channelOf(t) === leadOf(channel))?.team?.ask ?? ''
    },
    async landed(entry: OutboxEntry): Promise<void> {
      if (entry.job && entry.part) await settleFriend(entry.job, entry.part, entry.state === 'answered' ? { answer: entry.answer ?? '' } : { reason: entry.state === 'undelivered' ? 'not_delivered' : entry.reason ?? 'no_answer' })
    },
    askFor(channel: string, confirm: Ask, waitMs?: number): Ask | undefined {
      const lane = laneMember(channel)
      if (!lane) return deps.askFor(channel, confirm, waitMs)
      const [, leadChannel, id] = lane as unknown as [string, string, string]
      return (async what => {
        const task = (await listTasks(paths)).find(t => t.state === 'running' && channelOf(t) === leadChannel)
        const part = task?.team?.members.find(m => m.id === id), prefix = `${part ? partName(part, false) : id}: `
        const ask = deps.askFor(leadChannel, own => confirm({ ...own, words: own.words.startsWith(prefix) ? own.words.slice(prefix.length) : own.words }), waitMs)
        return hold(`${leadChannel}/${id}`, async () => ask ? ask({ ...what, words: `${prefix}${what.words}` }) : 'cancel')
      }) as Ask
    },
    reportTo(tell: (channel: string, taskId: string) => void | Promise<void>): void { report = tell },
    reportPending(taskId: string): Promise<void> | undefined { return pendingReports.get(taskId) },
    note: (channel: string): string => notes.get(channel) ?? '',
    async stop(channel: string): Promise<void> { await halt(channel) },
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
        for (const m of task.team!.members) deps.closeSession(m.sessionKey)
        if (!TERMINAL.includes(task.state)) remember(task)
        else if (task.team!.members.some(m => m.state !== 'released')) await change(task.id, t => { if (t.team) memberLifecycle.cancel(t.team, now()) })
      }
    },
  }
}
