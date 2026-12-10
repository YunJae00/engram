import { Pencil } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { BOT_NAME_CHARS, botNameKey } from '../../../../../../packages/core/src/bot-fields.js'
import { api } from '../api.js'
import { t } from '../i18n.js'

interface BotNameProps { id: string; name: string; taken: readonly string[]; naming?: boolean; onNamed?(): void }

export function BotName({ id, name, taken, naming = false, onNamed }: BotNameProps) {
  const [draft, setDraft] = useState<string | null>(naming ? '' : null)
  const [failed, setFailed] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const editing = draft !== null
  useEffect(() => { if (editing) field.current?.focus() }, [editing])
  const next = draft?.replace(/\s+/g, ' ').trim() ?? ''
  const clash = next !== name && taken.some(one => botNameKey(one) === botNameKey(next))
  const save = () => {
    if (!editing || clash) return
    if (!next || next === name) { setDraft(null); return }
    void api.botUpdate(id, { name: next }).then(() => { if (!naming) setDraft(null); onNamed?.() }, () => setFailed(true))
  }
  const keys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Enter') { event.preventDefault(); save() }
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setDraft(null); setFailed(false) }
  }
  if (!editing) return <h2 className="bot-name" data-testid="bot-name">
    <span className="bot-name-text">{name}</span>
    <button className="list-icon small" data-testid="bot-rename" aria-label={t('botName.rename')} title={t('botName.rename')} onClick={() => setDraft(name)}><Pencil size={13} aria-hidden /></button>
  </h2>
  return <div className="bot-name-edit">
    <input ref={field} className="bot-name-field" data-testid="bot-name-field" value={draft} maxLength={BOT_NAME_CHARS} placeholder={t('botName.hint')} aria-label={t('botName.label')} aria-invalid={clash || failed || undefined} onChange={event => { setDraft(event.target.value); setFailed(false) }} onKeyDown={keys} onBlur={save} />
    {(clash || failed) && <p className="bot-name-note" role="status" data-testid="bot-name-note">{t(clash ? 'botName.taken' : 'botName.failed')}</p>}
  </div>
}
