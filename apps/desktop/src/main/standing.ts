import { endRun, isSchedule, LATE_MS, lateLine, loadBotsStrict, markBotTask, noteRuns, owed, removeBotTask, type Bot, type BotTask, type RunLine, type TaskWatch, type VaultPaths } from 'core'

export const STANDING_TICK_MS = 60_000

export interface ScheduledRun { room: string; name: string; goal: string; late?: string }
export interface RunEnd { state: 'done' | 'failed' | 'stopped' }

interface StandingDeps {
  paths: VaultPaths
  runRoutine(id: string): Promise<{ ok: boolean; blocked?: boolean }>
  runPrompt?(run: ScheduledRun): Promise<{ ok: false } | { ok: true; ended: Promise<RunEnd> }>
  peek?(watch: TaskWatch): Promise<{ key: string; id?: string }[] | null>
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
  for (const bot of bots) {
    for (const task of Array.isArray(bot.tasks) ? bot.tasks as unknown[] : []) {
      if (!shaped(task)) {
        const key = `${bot.id}/${String((task as { id?: unknown } | null)?.id)}`
        if (!warned.has(key)) deps.log?.(new Error(`a kept task could not be read and was skipped: ${key}`))
        warned.add(key)
        continue
      }
      try {
        if (await started(deps, bot, task, rooms, now)) return [task.id]
      } catch (error) { deps.log?.(error) }
    }
  }
  return []
}

async function started(deps: StandingDeps, bot: Bot, task: BotTask, rooms: Set<string>, now: Date): Promise<boolean> {
  if (!task.schedule || task.paused === true) return false
  if (!task.lastRunAt && !task.since) { await markBotTask(deps.paths, bot.id, task.id, { since: now.toISOString() }); return false }
  const found = owed(task.schedule, task.lastRunAt ?? task.since, now)
  if (!found) return false
  const at = now.toISOString()
  const line = (state: RunLine['state'], extra: Partial<RunLine> = {}): RunLine => ({ task: task.id, bot: bot.id, what: task.goal, due: found.due.toISOString(), at, state, ...extra })
  const begun = [...found.missed.map(due => line('missed', { due: due.toISOString() })), line('started', { ...(now.getTime() - found.due.getTime() > LATE_MS ? { late: true as const } : {}), ...(found.missed.length ? { missed: found.missed.length } : {}) })]
  if (task.routineId) {
    const reply = await deps.runRoutine(task.routineId)
    if (!reply.ok && !reply.blocked) return false
    await markBotTask(deps.paths, bot.id, task.id, { lastRunAt: at })
    await noteRuns(deps.paths, [...begun.slice(0, -1), { ...begun.at(-1)!, state: reply.ok ? 'done' : 'failed' }])
    return reply.ok
  }
  if (!deps.runPrompt) return false
  let message = task.goal
  let seen: string[] | undefined
  if (task.watch) {
    const items = deps.peek ? await deps.peek(task.watch).catch(() => null) : null
    if (!items) return false
    seen = items.map(item => item.key)
    const fresh = task.seen ? items.filter(item => !task.seen!.includes(item.key)) : items
    if (!fresh.length) { await markBotTask(deps.paths, bot.id, task.id, { lastRunAt: now.toISOString(), seen }); return false }
    const ids = fresh.flatMap(item => item.id ? [item.id] : [])
    message = `${task.goal}\n\n(${fresh.length} new in ${task.watch.tool} since the last look${ids.length ? `; ids: ${ids.join(', ')}` : ''})`
  }
  const late = lateLine(found, now)
  const reply = await deps.runPrompt({ room: task.chat && rooms.has(task.chat) ? task.chat : bot.id, name: task.name, goal: message, ...(late ? { late } : {}) })
  if (!reply.ok) return false
  if (task.schedule.on) await removeBotTask(deps.paths, bot.id, task.id)
  else await markBotTask(deps.paths, bot.id, task.id, { lastRunAt: at, ...(seen ? { seen } : {}) })
  await noteRuns(deps.paths, begun)
  const finish = reply.ended.then(end => endRun(deps.paths, task.id, at, end.state), () => endRun(deps.paths, task.id, at, 'failed')).catch(error => deps.log?.(error))
  deps.track?.(finish)
  return true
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
