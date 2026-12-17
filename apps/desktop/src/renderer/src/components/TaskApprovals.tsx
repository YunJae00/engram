import { botChannel } from '../../../shared/place.js'
import { CircleHelp, PauseCircle } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { DelegatedTaskDto } from '../../../shared/types.js'
import { displayTaskAnswer, threadWords } from '../lib/threadLang.js'
import { api } from '../api.js'
import { webPane } from '../lib/webPane.js'
import { useThreadT } from '../lib/useThreadT.js'
import { answerText } from '../markdown.js'
import { renderMarkdown } from '../lib/markdown.js'
import { useEntered } from '../lib/arrival.js'
import { DecisionCard } from './DecisionCard.js'
import { approvalView, awaitingEmployees, type RoomShown } from '../../../shared/task-waits.js'

export function TaskApprovals({ botId, shown }: { botId: string; shown?: RoomShown | undefined }) {
  const [held, setHeld] = useState<{ botId: string; task: DelegatedTaskDto | null }>()
  const t = useThreadT(botId)
  useEffect(() => {
    let live = true
    const load = () => void api.tasksList().then((tasks) => {
      if (live) setHeld({ botId, task: tasks.filter((one) => one.botId === botId).at(-1) ?? null })
    }).catch(() => undefined)
    load()
    const off = api.onEvent((event) => { if (event.type === 'tasks:changed') load() })
    return () => { live = false; off() }
  }, [botId])
  const loaded = held?.botId === botId, task = loaded ? held.task : null
  useEffect(() => {
    if (task?.state === 'waiting' && !awaitingEmployees(task)) webPane.attention(botChannel(botId))
  }, [task, botId])
  const view = approvalView(task, shown && { ...shown, repeats: answerText(task?.question ?? '').trim() === answerText(shown.question).trim() })
  const hidden = !task || view === 'hidden', said = view === 'status'
  const entered = useEntered(loaded ? botId : undefined, said && task ? [task.id] : [])
  if (!task || hidden) return null
  if (said) {
    const log = task.log.at(-1)?.line
    const said = displayTaskAnswer(answerText(task.question ?? (log === 'Stopped at the task token budget.' ? threadWords(t.lang).budgetStop : log) ?? 'Task paused.').trim(), t.lang)
    const short = !said.includes('\n') && said.length <= 140
    return (
      <div className="chat-approval decision-stack">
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
    )
  }
  return null
}
