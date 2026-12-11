import type { ListRow } from 'core'
import { t } from '../i18n.js'
import { displayTaskAnswer } from '../lib/threadLang.js'

export const rowPreview = (row: ListRow): string => rowLine(row) || row.role || ''

export function rowLine(row: ListRow): string {
  if (row.needsPerson) return t('list.needsYou')
  if (row.working) return row.saying ? displayTaskAnswer(row.saying, row.lang) : t('list.working')
  if (row.failed) return t('list.failed')
  if (!row.line) return ''
  return row.mine ? t('list.you', { text: row.line }) : displayTaskAnswer(row.line, row.lang)
}
