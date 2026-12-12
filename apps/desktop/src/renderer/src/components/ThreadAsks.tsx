import { botChannel } from '../lib/botThreads.js'
import { PressGate } from './PressGate.js'
import { RoutineProgress } from './RoutineProgress.js'
import { SubmitGate } from './SubmitGate.js'
import { TaskApprovals, type GateHeld } from './TaskApprovals.js'
import type { ChoiceAsk } from './Choices.js'
import type { PermissionHeld } from './PermissionCard.js'
import { useBotState } from '../state-slices.js'

export function ThreadAsks({ botId, held, ask, questionShown, failureShown }: { botId: string; held: GateHeld; ask: ChoiceAsk | undefined; questionShown: string | undefined; failureShown: boolean }) {
  const channel = botChannel(botId)
  return <>
    <RoutineProgress channel={channel} />
    <SubmitGate channel={channel} />
    <PressGate channel={channel} />
    <TaskApprovals botId={botId} held={held} ask={ask} {...questionShown === undefined ? {} : { questionShown }} failureShown={failureShown} />
  </>
}

export function useGateOpen(channel: string, permission: PermissionHeld | undefined): boolean {
  const { pressAsks, routineSubmit, routineWall } = useBotState()
  return pressAsks.some(one => one.channel === channel) || [routineSubmit, routineWall].some(one => one?.channel === channel) || !!permission?.card
}
