import { AlertTriangle } from 'lucide-react'
import { botOfChannel } from '../lib/botThreads.js'
import { useThreadT } from '../lib/useThreadT.js'
import { useEntered } from '../lib/arrival.js'
import { useBotState } from '../state-slices.js'
import { DecisionCard } from './DecisionCard.js'
import { Leaving } from './Leaving.js'

export function PressGate({ channel }: { channel: string }) {
  const { pressAsks, answerPressAsk } = useBotState()
  const t = useThreadT(botOfChannel(channel))
  const pressAsk = pressAsks.find((ask) => ask.channel === channel)
  const entered = useEntered(channel, pressAsk ? [pressAsk.words] : []).length > 0
  return <Leaving scope={channel}>{pressAsk && (
    <DecisionCard
      key={pressAsk.words}
      entered={entered}
      testId="press-ask"
      icon={<AlertTriangle size={14} />}
      label={t('card.needsOk')}
      title={t('card.press', { words: pressAsk.words })}
      hint={t('press.askHint')}
      sub={pressAsk.host && <details className="decision-card-more"><summary>{pressAsk.host}</summary><button className="decision-card-link" data-testid="press-ask-always" onClick={() => answerPressAsk(channel, 'always')}>{t('press.always', { host: pressAsk.host })}</button></details>}
      actions={<>
        <button className="secondary" data-testid="press-ask-mine" onClick={() => answerPressAsk(channel, 'cancel')}>{t('press.mine')}</button>
        <button className="primary" data-testid="press-ask-go" onClick={() => answerPressAsk(channel, 'approve')}>{t('press.go')}</button>
      </>}
    />
  )}</Leaving>
}
