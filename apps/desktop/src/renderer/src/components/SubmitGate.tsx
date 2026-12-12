import { Send } from 'lucide-react'
import { botOfChannel } from '../lib/botThreads.js'
import { useThreadT } from '../lib/useThreadT.js'
import { useEntered } from '../lib/arrival.js'
import { useBotState } from '../state-slices.js'
import { DecisionCard } from './DecisionCard.js'
import { Leaving } from './Leaving.js'

export function SubmitGate({ channel }: { channel?: string }) {
  const { routineSubmit, answerRoutineSubmit } = useBotState()
  const t = useThreadT(channel ? botOfChannel(channel) : null)
  const asked = routineSubmit && routineSubmit.channel === channel ? routineSubmit : null
  const entered = useEntered(channel, asked ? [asked.name] : []).length > 0
  return <Leaving scope={channel}>{asked && (
    <DecisionCard
      key={asked.name}
      entered={entered}
      testId="routine-submit"
      icon={<Send size={14} />}
      label={t('card.post')}
      title={asked.name}
      sub={asked.host ?? undefined}
      actions={<>
        <button className="secondary" data-testid="routine-submit-cancel" onClick={() => answerRoutineSubmit('cancel')}>{t('routines.submitCancel')}</button>
        <button className="primary" data-testid="routine-submit-approve" onClick={() => answerRoutineSubmit('approve')}>{t('routines.submitApprove')}</button>
      </>}
    >
      <ul className="routine-submit-fields">
        {asked.filled.map((field, i) => (
          <li key={`${i}-${field.label}`}>
            <span className="routine-submit-label">{field.label}</span>
            <span className="routine-submit-value">{field.text}</span>
          </li>
        ))}
      </ul>
      {asked.canRemember && asked.host && (
        <button className="decision-card-link" data-testid="routine-submit-always" onClick={() => answerRoutineSubmit('always')}>{t('routines.submitAlways', { host: asked.host })}</button>
      )}
    </DecisionCard>
  )}</Leaving>
}
