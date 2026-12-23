import { endRun, isSchedule, keptAt, keptItem, keptRunLine, LATE_MS, lateLine, loadBotsStrict, markBotTask, noteRuns, outside, owed, readRuns, removeBotTask, SEEN_CAP, type Bot, type BotTask, type RunLine, type TaskWatch, type VaultPaths } from 'core'
import type { Peek, WatchItem } from './watch-files.js'

export const STANDING_TICK_MS = 60_000

export interface ScheduledRun { id: string; room: string; name: string; goal: string; context: string }
export interface RunEnd { state: 'done' | 'failed' | 'stopped' }

interface StandingDeps {
  paths: VaultPaths
  runRoutine(id: string): Promise<{ ok: boolean; blocked?: boolean }>
  runPrompt?(run: ScheduledRun): Promise<{ ok: false } | { ok: true; started?: Promise<void>; ended: Promise<RunEnd> }>
  peek?: Peek
  now?(): Date
  log?(error: unknown): void
  track?(finish: Promise<void>): void
}

const warned = new Set<string>()
let outage = false

const isWatch = (value: unknown): value is TaskWatch => typeof value === 'object' && value !== null && typeof (value as TaskWatch).tool === 'string' && typeof (value as TaskWatch).args === 'object' && (value as TaskWatch).args !== null
const shaped = (task: unknown): task is BotTask => {
  const one = task as BotTask | null
  return typeof one === 'object' && one !== null && typeof one.id === 'string' && typeof one.goal === 'string' && (one.schedule === undefined || isSchedule(one.schedule)) && (one.watch === undefined || isWatch(one.watch))
}

async function readBots(deps: StandingDeps): Promise<Bot[] | undefined> {
  try {
    const bots = await loadBotsStrict(deps.paths)
    outage = false
    return bots
  } catch (error) {
    if (!outage) {
      deps.log?.(error)
      await noteRuns(deps.paths, [{ task: '', bot: '', what: '', at: (deps.now?.() ?? new Date()).toISOString(), state: 'unread' }]).catch(failed => deps.log?.(failed))
    }
    outage = true
    return undefined
  }
}

export async function standingTick(deps: StandingDeps): Promise<string[]> {
  const now = deps.now?.() ?? new Date()
  const bots = await readBots(deps)
  if (!bots) return []
  const rooms = new Set(bots.map(bot => bot.id))
  const begun = await Promise.all(bots.map(async bot => {
    const ids: string[] = []
    for (const task of Array.isArray(bot.tasks) ? bot.tasks as unknown[] : []) {
      if (!shaped(task)) {
        const key = `${bot.id}/${String((task as { id?: unknown } | null)?.id)}`
        if (!warned.has(key)) deps.log?.(new Error(`a kept task could not be read and was skipped: ${key}`))
        warned.add(key)
        continue
      }
      try {
        if (await started(deps, bot, task, rooms, now)) ids.push(task.id)
      } catch (error) { deps.log?.(error) }
    }
    return ids
  }))
  return begun.flat()
}

const going = new Set<string>()
const ENDS = new Set<RunLine['state']>(['started', 'done', 'failed', 'stopped'])
export const RUNS_PER_HOUR = 6
const SHOWN_NEW = 20

export function newItemsLine(items: WatchItem[], source: string): string {
  const named = items.flatMap(item => { const label = [item.id, item.about].filter(Boolean).join(': '); return label ? [label] : [] })
  const more = named.length > SHOWN_NEW ? `\n- and ${named.length - SHOWN_NEW} more` : ''
  return outside(`${items.length} new since the last look${named.length ? `:\n${named.slice(0, SHOWN_NEW).map(one => `- ${one}`).join('\n')}${more}` : ''}`, source)
}

async function started(deps: StandingDeps, bot: Bot, task: BotTask, rooms: Set<string>, now: Date): Promise<boolean> {
  if (task.paused === true || going.has(task.id) || (!task.schedule && (!task.watch || task.routineId))) return false
  if (!task.lastRunAt && !task.since) { await markBotTask(deps.paths, bot.id, task.id, { since: keptAt(now) }); return false }
  const found = task.schedule ? owed(task.schedule, (task.since ?? '') > (task.lastRunAt ?? '') ? task.since : task.lastRunAt, now) : { due: now, missed: [] }
  if (!found) return false
  const at = now.toISOString()
  const line = (state: RunLine['state'], extra: Partial<RunLine> = {}): RunLine => ({ task: task.id, bot: bot.id, what: task.goal, ...(task.schedule ? { due: found.due.toISOString() } : {}), at, state, ...extra })
  const begun = [...found.missed.map(due => line('missed', { due: due.toISOString() })), line('started', { ...(now.getTime() - found.due.getTime() > LATE_MS ? { late: true as const } : {}), ...(found.missed.length ? { missed: found.missed.length } : {}) })]
  if (task.routineId) {
    const reply = await deps.runRoutine(task.routineId)
    if (!reply.ok && !reply.blocked) return false
    await markBotTask(deps.paths, bot.id, task.id, { lastRunAt: at })
    await noteRuns(deps.paths, [...begun.slice(0, -1), { ...begun.at(-1)!, state: reply.ok ? 'done' : 'failed' }])
    return reply.ok
  }
  const run = deps.runPrompt
  if (!run) return false
  let fresh: WatchItem[] = []
  let seen: string[] | undefined
  if (task.watch) {
    const hour = new Date(now)
    hour.setMinutes(0, 0, 0)
    const thisHour = (await readRuns(deps.paths)).filter(one => one.task === task.id && Date.parse(one.at) >= hour.getTime())
    const capped = async () => { if (!thisHour.some(one => one.state === 'capped')) await noteRuns(deps.paths, [line('capped')]); return false }
    if (!task.schedule && thisHour.filter(one => ENDS.has(one.state)).length >= RUNS_PER_HOUR) return capped()
    const items = deps.peek ? await deps.peek(task.watch).catch(() => null) : null
    if (!items) return false
    if (items.length > SEEN_CAP) return capped()
    seen = items.map(item => item.key)
    if (!task.schedule && !task.seen) { await markBotTask(deps.paths, bot.id, task.id, { seen }); return false }
    const known = new Set(task.seen ?? [])
    fresh = task.seen ? items.filter(item => !known.has(item.key)) : items
    if (!fresh.length) { if (task.schedule) await markBotTask(deps.paths, bot.id, task.id, { lastRunAt: at, seen }); return false }
    begun[begun.length - 1]!.fresh = fresh.length
  }
  const late = lateLine(found, now)
  const context = [keptRunLine(task.name, task.lastRunAt), task.watch && fresh.length ? newItemsLine(fresh, task.watch.tool) : '', late ?? ''].filter(Boolean).join('\n')
  const taken = () => task.schedule?.on ? removeBotTask(deps.paths, bot.id, task.id) : markBotTask(deps.paths, bot.id, task.id, { lastRunAt: at, ...(seen ? { seen } : {}) })
  return launch(deps, run, { bot, task, room: task.chat && rooms.has(task.chat) ? task.chat : bot.id, begun, context, taken, ...(seen ? { seen } : {}) })
}

export async function runNow(deps: StandingDeps, taskId: string): Promise<boolean> {
  const run = deps.runPrompt, bots = run && await readBots(deps)
  const bot = bots?.find(one => (one.tasks ?? []).some(task => task.id === taskId))
  const task = bot?.tasks?.find(one => one.id === taskId)
  if (!run || !bots || !bot || !task || !shaped(task) || !keptItem(task)) return false
  if (going.has(task.id)) return true
  const begun: RunLine[] = [{ task: task.id, bot: bot.id, what: task.goal, at: (deps.now?.() ?? new Date()).toISOString(), state: 'started' }]
  const room = task.chat && bots.some(one => one.id === task.chat) ? task.chat : bot.id
  return launch(deps, run, { bot, task, room, begun, context: keptRunLine(task.name, task.lastRunAt), taken: async () => undefined })
}

interface Launch { bot: Bot; task: BotTask; room: string; begun: RunLine[]; context: string; taken(): Promise<void>; seen?: string[] }

async function launch(deps: StandingDeps, run: NonNullable<StandingDeps['runPrompt']>, { bot, task, room, begun, context, taken, seen }: Launch): Promise<boolean> {
  const begin = Date.now(), at = begun.at(-1)!.at
  const reply = await run({ id: task.id, room, name: task.name, goal: task.goal, context })
  if (!reply.ok) return false
  const ended = reply.ended.catch((): RunEnd => ({ state: 'failed' }))
  going.add(task.id)
  await taken()
  const finish = (reply.started ?? Promise.resolve()).then(() => noteRuns(deps.paths, begun)).then(() => ended).then(async end => {
    await endRun(deps.paths, task.id, at, end.state)
    if (task.watch && seen) await keepOwn(deps, bot, task.id, task.watch, seen, { room, since: begin })
  }).catch(error => deps.log?.(error)).finally(() => going.delete(task.id))
  deps.track?.(finish)
  return true
}

async function keepOwn(deps: StandingDeps, bot: Bot, taskId: string, watch: TaskWatch, seen: string[], run: { room: string; since: number }): Promise<void> {
  const items = await deps.peek?.(watch).catch(() => null)
  if (!items) return
  const known = new Set(seen)
  const own = items.filter(item => !known.has(item.key) && item.made?.by === run.room && item.made.at >= run.since)
  if (own.length) await markBotTask(deps.paths, bot.id, taskId, { seen: [...seen, ...own.map(item => item.key)] })
}

let timer: NodeJS.Timeout | null = null

export function startStanding(deps: StandingDeps, intervalMs = STANDING_TICK_MS): void {
  stopStanding()
  let running = false
  timer = setInterval(() => {
    if (running) return
    running = true
    void standingTick(deps).catch(error => deps.log?.(error)).finally(() => { running = false })
  }, intervalMs)
  timer.unref?.()
}

export function stopStanding(): void {
  if (timer) clearInterval(timer)
  timer = null
}
