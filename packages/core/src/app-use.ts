export interface ActivityStep { app: string; title: string; start: string; end: string }
interface UsedApp { app: string; label: string; ms: number; days: number; lastAt: string }

const PRIVATE = '(private)'
const TITLE_SPLIT = /\s+[-|—–]\s+/

export const appKey = (app: string): string => app.trim().toLowerCase()

const SCREENS = new Set(['lockapp', 'logonui'])
export const isScreen = (app: string): boolean => SCREENS.has(appKey(app))
const titled = (spans: ActivityStep[]) => spans.filter(span => span.title.trim() && !isScreen(span.app))
const cleanLabel = (label: string): string => label.replace(/[?\u200b-\u200d\u2060\ufeff]/g, '').replace(/\s+/g, ' ').trim()
export function appLabels(spans: ActivityStep[]): Map<string, string> {
  const tails = new Map<string, Map<string, number>>()
  const totals = new Map<string, number>()
  for (const span of spans) {
    const key = appKey(span.app)
    totals.set(key, (totals.get(key) ?? 0) + 1)
    const parts = span.title.split(TITLE_SPLIT)
    const tail = cleanLabel(parts.at(-1)!)
    if (!tail || tail.length > 40 || span.title === PRIVATE) continue
    const counts = tails.get(key) ?? new Map<string, number>()
    counts.set(tail, (counts.get(tail) ?? 0) + 1)
    tails.set(key, counts)
  }
  const labels = new Map<string, string>()
  for (const [key, total] of totals) {
    const best = [...(tails.get(key) ?? new Map<string, number>()).entries()].sort((a, b) => b[1] - a[1])[0]
    const original = spans.find(span => appKey(span.app) === key)!.app
    labels.set(key, best && best[1] > total * 0.5 ? best[0] : original)
  }
  return labels
}

export function usedApps(all: ActivityStep[]): UsedApp[] {
  const spans = titled(all)
  const labels = appLabels(spans)
  const byApp = new Map<string, { ms: number; days: Set<string>; lastAt: string }>()
  for (const span of spans) {
    const key = appKey(span.app)
    const entry = byApp.get(key) ?? { ms: 0, days: new Set<string>(), lastAt: span.end }
    entry.ms += Math.max(0, Date.parse(span.end) - Date.parse(span.start))
    entry.days.add(span.start.slice(0, 10))
    if (span.end > entry.lastAt) entry.lastAt = span.end
    byApp.set(key, entry)
  }
  return [...byApp.entries()]
    .map(([app, entry]) => ({ app, label: labels.get(app) ?? app, ms: entry.ms, days: entry.days.size, lastAt: entry.lastAt }))
    .sort((a, b) => b.ms - a.ms)
}
