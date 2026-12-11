import { LogIn, ShieldCheck, Workflow } from 'lucide-react'
import { botOfChannel } from '../lib/botThreads.js'
import { useThreadT } from '../lib/useThreadT.js'
import { useEntered } from '../lib/arrival.js'
import { useBotState } from '../state-slices.js'
import { DecisionCard } from './DecisionCard.js'

export function RoutineProgress({ channel }: { channel?: string }) {
  const { routine, routineWall, answerRoutineWall } = useBotState()
  const t = useThreadT(channel ? botOfChannel(channel) : null)
  const shown = routine.running && routine.channel === channel
  const wall = routineWall?.channel === channel ? routineWall : null
  const entered = useEntered(channel, shown ? [wall?.wall ?? 'live'] : []).length > 0
  if (!shown) return null
  const step = routine.step ? `${routine.step.label} · ${routine.step.index + 1}/${routine.step.total}` : undefined
  if (!wall) return (
    <div data-testid="routine-live" aria-live="polite">
      <DecisionCard entered={entered} role="status" tone="info" icon={<Workflow size={14} />} label={t('card.routine')} title={routine.name ?? t('routines.running')} sub={step} />
    </div>
  )
  return (
    <div data-testid="routine-live" aria-live="polite">
      <DecisionCard
        entered={entered}
        icon={wall.wall === 'login' ? <LogIn size={14} /> : <ShieldCheck size={14} />}
        label={t(wall.wall === 'login' ? 'card.signIn' : 'card.check')}
        title={t(wall.wall === 'login' ? 'routines.wallLogin' : 'routines.wallCaptcha')}
        sub={[routine.name, step].filter(Boolean).join(' · ')}
        actions={<>
          <button className="secondary errand-wall-skip" onClick={() => answerRoutineWall('skip')}>{t('routines.wallStop')}</button>
          <button className="primary errand-wall-done" data-testid="routine-wall-done-live" onClick={() => answerRoutineWall('resolved')}>{t('routines.wallDone')}</button>
        </>}
      />
    </div>
  )
}
