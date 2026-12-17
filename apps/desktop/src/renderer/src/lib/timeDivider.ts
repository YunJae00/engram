import { threadWords, type ThreadLang } from './threadLang.js'

export const DIVIDER_GAP_MS = 15 * 60 * 1000

const timeOf = (at: unknown): number | null => {
  if (typeof at !== 'string') return null
  const t = Date.parse(at)
  return Number.isFinite(t) ? t : null
}

export function dividerBefore(messages: readonly { at?: string }[]): boolean[] {
  const out: boolean[] = []
  let last: number | null = null
  for (let i = 0; i < messages.length; i++) {
    const t = timeOf(messages[i]!.at)
    out.push(i > 0 && t !== null && last !== null && (t - last >= DIVIDER_GAP_MS || new Date(t).toDateString() !== new Date(last).toDateString()))
    if (t !== null) last = t
  }
  return out
}

export function dividerLabel(at: string, lang: ThreadLang, now: Date): string {
  const d = new Date(Date.parse(at))
  const locale = lang === 'ko' ? 'ko-KR' : 'en-US'
  if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate())
    return `${threadWords(lang).today} ${new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(d)}`
  return new Intl.DateTimeFormat(locale, { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' as const } : {}) }).format(d)
}

export function bubbleTime(at: string, lang: ThreadLang): string {
  const d = new Date(Date.parse(at))
  return Number.isFinite(d.getTime()) ? new Intl.DateTimeFormat(lang === 'ko' ? 'ko-KR' : 'en-US', { hour: 'numeric', minute: '2-digit' }).format(d) : ''
}

export function runEnds<T>(messages: readonly T[], inRun: readonly boolean[], dividers: readonly boolean[], sender: (message: T) => string): boolean[] {
  const out: boolean[] = []
  let next = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    out[i] = inRun[i]! && (next < 0 || dividers[next]! || sender(messages[next]!) !== sender(messages[i]!))
    if (inRun[i]) next = i
  }
  return out
}
