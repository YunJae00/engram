import { AlertTriangle, CircleHelp, PauseCircle } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { DelegatedTaskDto } from '../../../shared/types.js'
import { appGateTitle, commandGate, displayTaskAnswer, threadWords, type ThreadTranslate } from '../lib/threadLang.js'
import { api } from '../api.js'
import { webPane } from '../lib/webPane.js'
import { useThreadT } from '../lib/useThreadT.js'
import { answerText } from '../../../shared/answer-text.js'
import { renderMarkdown } from '../lib/markdown.js'
import { useEntered } from '../lib/arrival.js'
import { DecisionCard } from './DecisionCard.js'
import { Leaving } from './Leaving.js'
import { Choices, type ChoiceAsk } from './Choices.js'
import { awaitingEmployees, workState } from '../../../shared/task-waits.js'

const OWNER_CARD = 'engram://friends/owner'
const ASK = 'ask'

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

export interface GateHeld { loaded: boolean; task: DelegatedTaskDto | null }

export function useGateTask(botId: string): GateHeld {
  const [held, setHeld] = useState<{ botId: string; task: DelegatedTaskDto | null }>()
  useEffect(() => {
    let live = true
    const load = () => void api.tasksList().then((tasks) => {
      if (live) setHeld({ botId, task: tasks.filter((one) => one.botId === botId).at(-1) ?? null })
    }).catch(() => undefined)
    load()
    const off = api.onEvent((event) => { if (event.type === 'tasks:changed') load() })
    return () => { live = false; off() }
  }, [botId])
  const loaded = held?.botId === botId
  return { loaded, task: loaded ? held.task : null }
}

export function TaskApprovals({ botId, held: { loaded, task }, ask, questionShown, failureShown }: { botId: string; held: GateHeld; ask?: ChoiceAsk | undefined; questionShown?: string; failureShown?: boolean }) {
  const [pendingDecision, setPendingDecision] = useState(false)
  const [error, setError] = useState('')
  const t = useThreadT(botId)
  useEffect(() => {
    if (task && !awaitingEmployees(task) && (task.state === 'waiting' || task.state === 'running' && workState(task.team?.members ?? []) === 'waiting')) webPane.attention(`bot-${botId}`)
  }, [task, botId])
  const pending = task?.approvals.filter((a) => !a.answer) ?? []
  const hidden = !task || !['running', 'waiting', 'failed'].includes(task.state)
    || (task.state === 'failed' && (failureShown || questionShown !== undefined))
    || (!!task.question && answerText(task.question).trim() === answerText(questionShown ?? '').trim())
    || (task.state === 'running' && !pending.length)
    || awaitingEmployees(task)
  const said = !pending.length || !!task?.question
  const slotted = !!ask && (hidden || said)
  const entered = useEntered(loaded ? botId : undefined, slotted ? [ASK] : hidden ? [] : said ? [task.id] : pending.map((a) => a.id))
  if (slotted) return <Leaving scope={botId}>
    <div key={ASK} className="chat-approval decision-stack">
      <Choices room={botId} entered={entered.includes(ASK)} lang={t.lang} {...ask} question={displayTaskAnswer(answerText(ask.question).trim(), t.lang)} />
    </div>
  </Leaving>
  if (!task || hidden) return <Leaving scope={botId} />
  if (said) {
    const log = task.log.at(-1)?.line
    const said = displayTaskAnswer(answerText(task.question ?? (log === 'Stopped at the task token budget.' ? threadWords(t.lang).budgetStop : log) ?? 'Task paused.').trim(), t.lang)
    const short = !said.includes('\n') && said.length <= 140
    return <Leaving scope={botId}>
      <div key={`said-${task.id}`} className="chat-approval decision-stack">
        <DecisionCard
          entered={entered.includes(task.id)}
          role="status"
          icon={task.question ? <CircleHelp size={14} /> : <PauseCircle size={14} />}
          label={task.state === 'failed' ? threadWords(t.lang).stopped : task.question ? t('card.answerNeeded') : t('card.paused')}
          title={short ? said : undefined}
          sub={task.question ? t('card.replyBelow') : undefined}
        >
          {!short && <div className="bubble-msg-body">{renderMarkdown(said)}</div>}
        </DecisionCard>
      </div>
    </Leaving>
  }
  const decide = async (id: string, answer: 'approve' | 'approve-task' | 'decline') => {
    setPendingDecision(true); setError('')
    try { await api.taskDecide(task.id, id, answer) }
    catch (cause) { setError(String(cause)) }
    finally { setPendingDecision(false) }
  }
  return <Leaving scope={botId}>
    <div key={`asks-${task.id}`} className="chat-approval decision-stack" data-testid="task-approvals" role="region" aria-label={t('approvals.region')}>
      {error && <p role="alert">{error}</p>}
      <Leaving scope={task.id}>{pending.map((a) => a.url.startsWith(OWNER_CARD) ? <OwnerCard key={a.id} t={t} id={a.id} url={a.url} words={a.words} busy={pendingDecision} entered={entered.includes(a.id)} decide={decide} /> : (
        <DecisionCard
          key={a.id}
          entered={entered.includes(a.id)}
          testId={`task-approval-${a.id}`}
          hint={a.url.startsWith('engram://computer-control/') ? threadWords(t.lang).controlHint : a.url.startsWith('engram://preferences/') || a.url.startsWith('engram://friends/') ? undefined : t('card.pressHint')}
          icon={<AlertTriangle size={14} />}
          label={`${t('card.needsOk')}${pending.length > 1 ? ` · ${pending.length}` : ''}`}
          title={a.url.startsWith('engram://computer-control/') ? threadWords(t.lang).controlTitle : a.url === 'engram://friends/log' ? t('card.friendLog') : a.url.startsWith('engram://preferences/') || a.url.startsWith('engram://friends/') ? a.words : a.url.startsWith('file:') ? commandGate(a.words, t.lang).title : (a.url.startsWith('engram://app/') ? appGateTitle(a.words, t.lang) : null) ?? t('card.press', { words: a.words })}
          sub={a.url.startsWith('engram:') ? undefined : a.host}
          actions={<>
            <button className="secondary" disabled={pendingDecision} onClick={() => void decide(a.id, 'decline')}>{t('card.decline')}</button>
            {!a.url.startsWith('engram://computer-control/') && <button className="secondary" disabled={pendingDecision} onClick={() => void decide(a.id, 'approve-task')}>{threadWords(t.lang).approveTask}</button>}
            <button className="primary" disabled={pendingDecision} onClick={() => void decide(a.id, 'approve')}>{t('card.continue')}</button>
          </>}
        >
          {a.url.startsWith('file:') && commandGate(a.words, t.lang).body && <pre className="approval-command">{commandGate(a.words, t.lang).body}</pre>}
        </DecisionCard>
      ))}</Leaving>
    </div>
  </Leaving>
}
