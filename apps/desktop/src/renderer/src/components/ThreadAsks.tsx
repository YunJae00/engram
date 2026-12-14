import { botChannel } from '../lib/botThreads.js'
import { PressGate } from './PressGate.js'
import { RoutineProgress } from './RoutineProgress.js'
import { SubmitGate } from './SubmitGate.js'
import { TaskApprovals } from './TaskApprovals.js'
import type { RoomDecision } from '../../../shared/task-waits.js'

export function ThreadAsks({ botId, decision, failureShown }: { botId: string; decision?: RoomDecision | undefined; failureShown?: boolean }) {
  const channel = botChannel(botId)
  return <>
    <RoutineProgress channel={channel} />
    <SubmitGate channel={channel} />
    <PressGate channel={channel} />
    <TaskApprovals botId={botId} decision={decision} failureShown={failureShown} />
  </>
}
