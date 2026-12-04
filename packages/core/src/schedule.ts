export interface Schedule {
  days: number[]
  hour: number
  minute: number
  on?: string
  every?: number
}
export const EVERY_MIN = 5
export const EVERY_MAX = 1440
export const DUE_WINDOW_MS = 2 * 3_600_000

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

function sameLocalDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

export function localDay(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export function dueNow(schedule: Schedule, lastRunAt: string | undefined, now: Date): boolean {
  if (schedule.on ? schedule.on !== localDay(now) : !schedule.days.includes(now.getDay())) return false
  const at = new Date(now)
  at.setHours(schedule.hour, schedule.minute, 0, 0)
  const since = now.getTime() - at.getTime()
  if (schedule.every) return since >= 0 && (!lastRunAt || now.getTime() - Date.parse(lastRunAt) >= schedule.every * 60_000 - 30_000)
  if (since < 0 || since > DUE_WINDOW_MS) return false
  if (lastRunAt && sameLocalDay(new Date(lastRunAt), now)) return false
  return true
}

export function scheduleOver(schedule: Schedule, now: Date): boolean {
  if (!schedule.on) return false
  const end = new Date(`${schedule.on}T00:00:00`)
  end.setHours(schedule.hour, schedule.minute, 0, 0)
  return now.getTime() - end.getTime() > DUE_WINDOW_MS
}
