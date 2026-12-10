export interface Schedule {
  days: number[]
  hour: number
  minute: number
  on?: string
  every?: number
}
export const EVERY_MIN = 5
export const EVERY_MAX = 1440

const DAY = /^\d{4}-\d{2}-\d{2}$/

export function isSchedule(value: unknown): value is Schedule {
  if (typeof value !== 'object' || value === null) return false
  const s = value as Record<string, unknown>
  return (
    Array.isArray(s['days']) &&
    s['days'].every((d) => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6) &&
    Number.isInteger(s['hour']) &&
    (s['hour'] as number) >= 0 &&
    (s['hour'] as number) <= 23 &&
    Number.isInteger(s['minute']) &&
    (s['minute'] as number) >= 0 &&
    (s['minute'] as number) <= 59 &&
    (s['every'] === undefined || (s['on'] === undefined && Number.isInteger(s['every']) && (s['every'] as number) >= EVERY_MIN && (s['every'] as number) <= EVERY_MAX)) &&
    (s['on'] === undefined || (typeof s['on'] === 'string' && DAY.test(s['on']) && !Number.isNaN(Date.parse(s['on'])) && new Date(s['on']).toISOString().slice(0, 10) === s['on']))
  )
}

export function localDay(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export function localTime(date: Date): string {
  return `${localDay(date)} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

export const LATE_MS = 5 * 60_000
export const LOOK_BACK_DAYS = 31

function dueOn(schedule: Schedule, day: Date): Date | undefined {
  if (schedule.on ? schedule.on !== localDay(day) : !schedule.days.includes(day.getDay())) return undefined
  const at = new Date(day)
  at.setHours(schedule.hour, schedule.minute, 0, 0)
  return at
}

function dayOf(date: Date, shift: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + shift)
}

function duesOn(schedule: Schedule, day: Date): Date[] {
  const start = dueOn(schedule, day)
  if (!start || !schedule.every) return start ? [start] : []
  const dues: Date[] = []
  for (let at = start, end = dayOf(day, 1); at < end; at = new Date(at.getTime() + schedule.every * 60_000)) dues.push(at)
  return dues
}

export function keptAt(now: Date): string {
  return new Date(Math.floor(now.getTime() / 60_000) * 60_000 - 1).toISOString()
}

export interface Owed { due: Date; missed: Date[] }

export function owed(schedule: Schedule, baseline: string | undefined, now: Date): Owed | undefined {
  const base = baseline ? Date.parse(baseline) : NaN
  if (Number.isNaN(base)) return undefined
  const floor = schedule.on ? base : Math.max(base, now.getTime() - LOOK_BACK_DAYS * 86_400_000)
  const days = schedule.on ? [new Date(`${schedule.on}T00:00:00`)] : Array.from({ length: LOOK_BACK_DAYS + 2 }, (_, i) => dayOf(now, i - LOOK_BACK_DAYS - 1))
  const dues = days.filter(day => dayOf(day, 1).getTime() > floor).flatMap(day => duesOn(schedule, day)).filter(due => due.getTime() > floor && due <= now)
  const due = dues.pop()
  return due ? { due, missed: schedule.every ? [] : dues } : undefined
}

export function nextDue(schedule: Schedule, now: Date): Date | undefined {
  for (let shift = 0; shift <= 7; shift++) {
    const due = duesOn(schedule, dayOf(now, shift)).find(at => at > now)
    if (due) return due
  }
  return undefined
}

export function lateLine(found: Owed, now: Date): string | undefined {
  const minutes = Math.round((now.getTime() - found.due.getTime()) / 60_000)
  if (minutes * 60_000 <= LATE_MS && !found.missed.length) return undefined
  const late = minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`
  const count = found.missed.length
  const passed = count ? ` ${count} earlier run${count > 1 ? 's were' : ' was'} passed over${count > 7 ? ', the latest on' : ''}: ${found.missed.slice(-7).map(localDay).join(', ')}.` : ''
  return `This run was due ${localTime(found.due)} and starts ${late} late.${passed} Say in a few words that it is late; if the lateness makes the work pointless, say so in one line instead of doing it.`
}

export const SCHEDULED_TURN = 'This runs a task the person already set up; never offer to set it up. Report only what is new since its last run; if nothing is, write nothing, not even a first line. Start from its saved procedure or the page already open here; when the sign-in has expired, ask the person and stop.'

export function keptRunLine(name: string, lastRunAt?: string): string {
  return `The task: "${name}". ${lastRunAt ? `Its last run was ${localTime(new Date(lastRunAt))}.` : 'This is its first run.'}`
}

export function scheduledTurn(context?: string): string {
  return context ? `${SCHEDULED_TURN}\n${context}` : SCHEDULED_TURN
}
