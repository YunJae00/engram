import { botChannel } from '../lib/botThreads.js'
import { PressGate } from './PressGate.js'
import { RoutineProgress } from './RoutineProgress.js'
import { SubmitGate } from './SubmitGate.js'
import { TaskApprovals } from './TaskApprovals.js'

export function ThreadAsks({ botId, spoken, settled, failureShown }: { botId: string; spoken: readonly string[]; settled: boolean; failureShown: boolean }) {
  const channel = botChannel(botId)
  return <>
    <RoutineProgress channel={channel} />
    <SubmitGate channel={channel} />
    <PressGate channel={channel} />
    <TaskApprovals botId={botId} spoken={spoken} settled={settled} failureShown={failureShown} />
  </>
}
