import { botChannel } from '../lib/botThreads.js'
import { PressGate } from './PressGate.js'
import { RoutineProgress } from './RoutineProgress.js'
import { SubmitGate } from './SubmitGate.js'
import { TaskApprovals, type GateHeld } from './TaskApprovals.js'
import { Choices, type ChoiceAsk } from './Choices.js'
import type { PermissionHeld } from './PermissionCard.js'
import { useBotState } from '../state-slices.js'
import { useEntered } from '../lib/arrival.js'
import { useThreadT } from '../lib/useThreadT.js'
import { displayTaskAnswer } from '../lib/threadLang.js'
import { answerText } from '../../../shared/answer-text.js'
import { Leaving } from './Leaving.js'

function OpenChoice({ botId, ask }: { botId: string; ask: ChoiceAsk | undefined }) {
  const t = useThreadT(botId)
  const entered = useEntered(botId, ask ? ['ask'] : [])
  return <Leaving scope={botId}>{ask && <div key="ask" className="chat-approval decision-stack">
    <Choices room={botId} entered={entered.includes('ask')} lang={t.lang} {...ask} question={displayTaskAnswer(answerText(ask.question).trim(), t.lang)} />
  </div>}</Leaving>
}

export function DecisionCards({ botId, held, ask, questionShown, failureShown }: { botId: string; held: GateHeld; ask: ChoiceAsk | undefined; questionShown: string | undefined; failureShown: boolean }) {
  return <>
    {(!ask || (!held.task?.question && held.task?.approvals.some(approval => !approval.answer))) && <TaskApprovals botId={botId} held={held} {...questionShown === undefined ? {} : { questionShown }} failureShown={failureShown} />}
    <OpenChoice botId={botId} ask={ask} />
  </>
}

export function ThreadAsks({ botId, held, ask, questionShown, failureShown }: { botId: string; held: GateHeld; ask: ChoiceAsk | undefined; questionShown: string | undefined; failureShown: boolean }) {
  const channel = botChannel(botId)
  return <>
    <RoutineProgress channel={channel} />
    <SubmitGate channel={channel} />
    <PressGate channel={channel} />
    <DecisionCards botId={botId} held={held} ask={ask} questionShown={questionShown} failureShown={failureShown} />
  </>
}

export function useGateOpen(channel: string, permission: PermissionHeld | undefined): boolean {
  const { pressAsks, routineSubmit, routineWall } = useBotState()
  return pressAsks.some(one => one.channel === channel) || [routineSubmit, routineWall].some(one => one?.channel === channel) || !!permission?.card
}
