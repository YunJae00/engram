import { useMemo } from 'react'
import { BrainGraph } from '../components/TopicGraph.js'
import { useApp } from '../state.js'

export function SkyView({
  focus,
  onFocusConsumed,
}: {
  focus?: { ids: string[] } | null
  onFocusConsumed?: () => void
}) {
  const { notes, openNote, t } = useApp()
  const live = useMemo(
    () => notes.filter((n) => n.status === 'current' || n.status === 'disputed'),
    [notes],
  )

  return (
    <div className="sky-view" data-testid="sky-view">
      {live.length > 0 && (
        <BrainGraph notes={live} onOpen={openNote} focus={focus} onFocusConsumed={onFocusConsumed} />
      )}
      {live.length === 0 && (
        <div className="sky-empty" data-testid="sky-starter">
          <div className="sky-empty-title">{t('sky.empty')}</div>
          <div className="sky-empty-hint">{t('sky.emptyHint')}</div>
        </div>
      )}
      {live.length > 0 && (
        <div className="sky-legend" aria-hidden>
          <span className="sky-legend-item"><span className="sky-dot bright" /> {t('sky.legendFresh')}</span>
          <span className="sky-legend-item"><span className="sky-dot dim" /> {t('sky.legendFading')}</span>
          <span className="sky-legend-item"><span className="sky-dot halo" /> {t('sky.legendRecalled')}</span>
        </div>
      )}
    </div>
  )
}
