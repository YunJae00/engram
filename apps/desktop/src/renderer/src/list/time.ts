import { t, uiLocale } from '../i18n.js'

const day = (date: Date): number => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()

export function rowTime(at: string | undefined, now: Date = new Date()): string {
  if (!at) return ''
  const when = new Date(at)
  if (!Number.isFinite(when.getTime())) return ''
  const days = Math.round((day(now) - day(when)) / 86_400_000)
  if (days <= 0) return when.toLocaleTimeString(uiLocale(), { hour: 'numeric', minute: '2-digit' })
  if (days === 1) return t('list.yesterday')
  return when.toLocaleDateString(uiLocale(), when.getFullYear() === now.getFullYear() ? { month: 'long', day: 'numeric' } : { year: 'numeric', month: 'numeric', day: 'numeric' })
}
