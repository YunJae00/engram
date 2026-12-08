import type { ListRow } from 'core'
import { t, uiLanguage } from '../i18n.js'
import { displayTaskAnswer } from '../lib/threadLang.js'

export function RowLine({ row }: { row: ListRow }) {
  if (row.working) return <>{t('list.working')}</>
  if (!row.line) return null
  return <>{row.mine ? t('list.you', { text: row.line }) : displayTaskAnswer(row.line, uiLanguage())}</>
}
