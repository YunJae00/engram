import { useEffect, useState } from 'react'
import type { DelegatedTaskDto } from '../../../shared/types.js'
import { answerText } from '../../../shared/answer-text.js'
import { waitingParts } from '../../../shared/task-waits.js'
import { api } from '../api.js'
import { useBotState } from '../state-slices.js'
import { useEntered } from '../lib/arrival.js'
import { displayTaskAnswer } from '../lib/threadLang.js'
import { useThreadT } from '../lib/useThreadT.js'
import { webPane } from '../lib/webPane.js'
import { Choices, decisionPlacement, type ChoiceAsk } from './Choices.js'
import { Leaving } from './Leaving.js'
import type { PermissionHeld } from './PermissionCard.js'
import { ThreadAsks } from './ThreadAsks.js'

export function useGateTask(botId: string): DelegatedTaskDto | null {
  const [held, setHeld] = useState<{ botId: string; task: DelegatedTaskDto | null }>()
  useEffect(() => {
    let live = true
    const load = () => void api.tasksList().then(tasks => {
      if (live) setHeld({ botId, task: tasks.filter(one => one.botId === botId).at(-1) ?? null })
    }).catch(() => undefined)
    load()
    const off = api.onEvent(event => { if (event.type === 'tasks:changed') load() })
    return () => { live = false; off() }
  }, [botId])
  const task = held?.botId === botId ? held.task : null
  useEffect(() => {
    if (task?.state === 'running' && waitingParts(task.team?.members ?? []).length) webPane.attention(`bot-${botId}`)
  }, [task, botId])
  return task
}

export function useGateOpen(channel: string, permission: PermissionHeld | undefined): boolean {
  const { pressAsks, routineSubmit, routineWall } = useBotState()
  return pressAsks.some(one => one.channel === channel) || [routineSubmit, routineWall].some(one => one?.channel === channel) || !!permission?.card
}

export function OpenChoice({ botId, ask }: { botId: string; ask: ChoiceAsk | undefined }) {
  const t = useThreadT(botId)
  const entered = useEntered(botId, ask ? ['ask'] : [])
  return <Leaving scope={botId}>{ask && <div key="ask" className="chat-approval decision-stack">
    <Choices room={botId} entered={entered.includes('ask')} lang={t.lang} {...ask} question={displayTaskAnswer(answerText(ask.question).trim(), t.lang)} />
  </div>}</Leaving>
}

export function DecisionCards({ botId, task, ask, gate, questionShown, failureShown }: { botId: string; task: DelegatedTaskDto | null; ask: ChoiceAsk | undefined; gate: boolean; questionShown?: string; failureShown?: boolean }) {
  const place = decisionPlacement(ask, task, gate)
  return <>
    {place.thread && <ThreadAsks botId={botId} questionShown={questionShown} failureShown={failureShown} />}
    <OpenChoice botId={botId} ask={place.choice ? ask : undefined} />
  </>
}
