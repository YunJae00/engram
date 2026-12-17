import { AlertTriangle } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { CardMark } from 'core'
import type { DelegatedTaskDto } from '../../../shared/types.js'
import { cardFate } from '../../../shared/task-waits.js'
import { appGateTitle, commandGate, threadWords, type ThreadTranslate } from '../lib/threadLang.js'
import { api } from '../api.js'
import { DecisionCard } from './DecisionCard.js'

const OWNER_CARD = 'engram://friends/owner'

function OwnerCard({ t, id, url, words, busy, entered, decide }: { t: ThreadTranslate; id: string; url: string; words: string; busy: boolean; entered: boolean; decide(id: string, answer: 'approve' | 'approve-task' | 'decline'): Promise<void> }) {
  const asked = new URL(url).searchParams, item = asked.get('item')
  return <DecisionCard
    entered={entered}
    testId={`task-approval-${id}`}
    icon={<AlertTriangle size={14} />}
    label={t('shared.asked', { who: asked.get('from') ?? '' })}
    title={words}
    sub={item === null ? asked.get('says') ?? undefined : t('shared.tellItem', { title: item })}
    actions={<>
      <button className="secondary" disabled={busy} onClick={() => void decide(id, 'decline')}>{t('shared.tellNot')}</button>
      {item !== null && <button className="secondary" disabled={busy} onClick={() => void decide(id, 'approve-task')}>{t('shared.tellAlways')}</button>}
      <button className="primary" disabled={busy} onClick={() => void decide(id, 'approve')}>{t('shared.tell')}</button>
    </>}
  />
}

const FATE_WORD = { approved: 'card.approved', declined: 'card.declined', expired: 'card.expired', closed: 'card.closed' } as const

type Card = Pick<CardMark, 'id' | 'words' | 'url' | 'host'>

const cardTitle = (t: ThreadTranslate, a: Card): string =>
  a.url.startsWith(OWNER_CARD) ? a.words : a.url.startsWith('engram://computer-control/') ? threadWords(t.lang).controlTitle : a.url === 'engram://friends/log' ? t('card.friendLog') : a.url.startsWith('engram://preferences/') || a.url.startsWith('engram://friends/') ? a.words : a.url.startsWith('file:') ? commandGate(a.words, t.lang).title : (a.url.startsWith('engram://app/') ? appGateTitle(a.words, t.lang) : null) ?? t('card.press', { words: a.words })

function useTask(id: string): DelegatedTaskDto | null | undefined {
  const [task, setTask] = useState<DelegatedTaskDto | null>()
  useEffect(() => {
    let live = true
    const load = () => void api.tasksList().then(tasks => { if (live) setTask(tasks.find(one => one.id === id) ?? null) }).catch(() => undefined)
    load()
    const off = api.onEvent(event => { if (event.type === 'tasks:changed') load() })
    return () => { live = false; off() }
  }, [id])
  return task
}

export function ApprovalRow({ mark, t, arrived }: { mark: CardMark; t: ThreadTranslate; arrived: boolean }) {
  const task = useTask(mark.task)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const live = task?.approvals.find(one => one.id === mark.id)
  const fate = mark.fate ?? (task === null ? 'closed' : task && live ? cardFate(task, live) : undefined)
  if (fate) return <p className="card-line" role="note" data-testid={`card-line-${mark.id}`} data-fate={fate}>{cardTitle(t, mark)} · {t(FATE_WORD[fate])}</p>
  if (!task || !live) return null
  const decide = async (answer: 'approve' | 'approve-task' | 'decline') => {
    setBusy(true); setError('')
    try { await api.taskDecide(task.id, mark.id, answer) }
    catch (cause) { setError(String(cause)) }
    finally { setBusy(false) }
  }
  const open = task.approvals.filter(one => !one.answer)
  return (
    <div className="chat-approval decision-stack" data-testid="task-approvals" role="region" aria-label={t('approvals.region')}>
      {error && <p role="alert">{error}</p>}
      {mark.url.startsWith(OWNER_CARD) ? <OwnerCard t={t} id={mark.id} url={mark.url} words={mark.words} busy={busy} entered={arrived} decide={(_, answer) => decide(answer)} /> : (
        <DecisionCard
          entered={arrived}
          testId={`task-approval-${mark.id}`}
          hint={mark.url.startsWith('engram://computer-control/') ? threadWords(t.lang).controlHint : mark.url.startsWith('engram://preferences/') || mark.url.startsWith('engram://friends/') ? undefined : t('card.pressHint')}
          icon={<AlertTriangle size={14} />}
          label={`${t('card.needsOk')}${open.length > 1 ? ` · ${open.length}` : ''}`}
          title={cardTitle(t, mark)}
          sub={mark.url.startsWith('engram:') ? undefined : mark.host}
          actions={<>
            <button className="secondary" disabled={busy} onClick={() => void decide('decline')}>{t('card.decline')}</button>
            {!mark.url.startsWith('engram://computer-control/') && <button className="secondary" disabled={busy} onClick={() => void decide('approve-task')}>{threadWords(t.lang).approveTask}</button>}
            <button className="primary" disabled={busy} onClick={() => void decide('approve')}>{t('card.continue')}</button>
          </>}
        >
          {mark.url.startsWith('file:') && commandGate(mark.words, t.lang).body && <pre className="approval-command">{commandGate(mark.words, t.lang).body}</pre>}
        </DecisionCard>
      )}
    </div>
  )
}
