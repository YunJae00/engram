import type { ListRow } from 'core'
import { t } from '../i18n.js'
import { displayTaskAnswer } from '../lib/threadLang.js'
import { botState } from '../../../shared/bot-state.js'

export const rowPreview = (row: ListRow): string => rowLine(row) || row.role || ''
export const rowWaiting = (row: ListRow): string => row.waiting ? t('list.waiting') : !row.working && row.queued ? t('list.queued', { n: row.queued }) : ''

export function rowLabel(row: ListRow): string {
  const now = row.kind === 'friend' ? 'idle' : botState(row), state = now === 'waiting' ? 'presence.waiting' : now === 'working' || now === 'thinking' ? 'presence.working' : undefined
  return [row.name, ...state ? [t(state)] : [], ...row.queued ? [t('list.queued', { n: row.queued })] : [], ...row.unread ? [t('list.unread', { n: row.unread })] : []].join(', ')
}

export function rowLine(row: ListRow): string {
  if (row.working && row.speaker) return t('list.groupWorking', { name: row.speaker })
  if (row.working && row.saying) return displayTaskAnswer(row.saying, row.lang)
  if (row.working && !row.from) return t('list.working')
  if (row.failed) return t('list.failed')
  if (!row.line) return ''
  if (row.from) return t('list.from', { name: row.from, text: row.line })
  return row.mine ? t('list.you', { text: row.line }) : displayTaskAnswer(row.line, row.lang)
}
