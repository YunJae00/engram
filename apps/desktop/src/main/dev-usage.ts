import type { DevUsage } from '../shared/developers.js'

const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const count = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
const percent = (value: unknown): number | undefined => { const number = count(value); return number === undefined ? undefined : Math.min(100, number) }

export function codexUsage(value: unknown): DevUsage {
  const data = record(value), buckets = record(data['rateLimitsByLimitId'])
  const limits = Object.keys(buckets).length ? Object.entries(buckets) : [['Account', data['rateLimits']]] as [string, unknown][]
  const windows: NonNullable<DevUsage['windows']> = []
  for (const [id, raw] of limits) {
    const limit = record(raw)
    for (const key of ['primary', 'secondary']) {
      if (!limit[key]) continue
      const window = record(limit[key]), minutes = count(window['windowDurationMins']), seconds = count(window['resetsAt'])
      const duration = minutes ? (minutes >= 1440 && minutes % 1440 === 0 ? `${minutes / 1440}d` : minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`) : key
      windows.push({ name: `${typeof limit['limitName'] === 'string' ? limit['limitName'] : id} · ${duration}`, used: percent(window['usedPercent']), resetsAt: seconds === undefined ? undefined : seconds * 1000 })
    }
  }
  return { windows, updatedAt: Date.now(), ...(windows.length ? {} : { unavailable: 'Account limits are not available for this connection.' }) }
}

export function claudeUsage(value: unknown): DevUsage {
  const data = record(value), limits = record(data['rate_limits']), windows: NonNullable<DevUsage['windows']> = []
  for (const [key, raw] of Object.entries(limits)) {
    if (!raw || key === 'extra_usage' || key === 'model_scoped') continue
    const window = record(raw), reset = typeof window['resets_at'] === 'string' ? Date.parse(window['resets_at']) : NaN
    if (!('utilization' in window) && !('resets_at' in window)) continue
    windows.push({ name: key === 'five_hour' ? '5-hour limit' : key === 'seven_day' ? 'Weekly limit' : key.replaceAll('_', ' '), used: percent(window['utilization']), resetsAt: Number.isFinite(reset) ? reset : undefined })
  }
  return { windows, updatedAt: Date.now(), ...(windows.length ? {} : { unavailable: 'Account limits are not available for this connection.' }) }
}

