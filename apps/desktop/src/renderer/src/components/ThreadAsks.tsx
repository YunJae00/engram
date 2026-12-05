import { cometChannel } from '../lib/cometThreads.js'
import { PressGate } from './PressGate.js'
import { RoutineProgress } from './RoutineProgress.js'
import { SubmitGate } from './SubmitGate.js'
import { TaskApprovals } from './TaskApprovals.js'
import { TeamSummary } from './TeamSummary.js'
import { useTeam } from '../lib/teamLive.js'
import { useThreadT } from '../lib/useThreadT.js'

export function ThreadAsks({ botId, questionShown, failureShown }: { botId: string; questionShown?: string; failureShown?: boolean }) {
  const channel = cometChannel(botId)
  const team = useTeam(botId)
  const lang = useThreadT(botId).lang
  return <>
    <RoutineProgress channel={channel} />
    <SubmitGate channel={channel} />
    <PressGate channel={channel} />
    <TeamSummary key={team?.taskId ?? 'none'} team={team} lang={lang} />
    <TaskApprovals botId={botId} questionShown={questionShown} failureShown={failureShown} />
  </>
}
