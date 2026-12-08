import type { ListRow } from 'core'
import { t } from '../i18n.js'

export function RowLine({ row }: { row: ListRow }) {
  if (row.working) return <>{t('list.working')}</>
  if (!row.line) return null
  return <>{row.mine ? t('list.you', { text: row.line }) : row.line}</>
}
