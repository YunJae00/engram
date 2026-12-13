import { botChannel } from '../lib/botThreads.js'
import { PressGate } from './PressGate.js'
import { RoutineProgress } from './RoutineProgress.js'
import { SubmitGate } from './SubmitGate.js'
import { TaskApprovals } from './TaskApprovals.js'

export function ThreadAsks({ botId, questionShown, failureShown }: { botId: string; questionShown?: string; failureShown?: boolean }) {
  const channel = botChannel(botId)
  return <>
    <RoutineProgress channel={channel} />
    <SubmitGate channel={channel} />
    <PressGate channel={channel} />
    <TaskApprovals botId={botId} questionShown={questionShown} failureShown={failureShown} />
  </>
}
