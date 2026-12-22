import { useRef } from 'react'
import { draggedWidth, keyedWidth, within, type PaneSide, type PaneSpan } from '../lib/paneWidth.js'
import { t } from '../i18n.js'

export function PaneGrip({ side, width, span, onWidth }: { side: PaneSide; width: number; span: PaneSpan; onWidth(width: number): void }) {
  const from = useRef({ x: 0, width: 0 })
  return <div className="pane-grip" data-testid="pane-grip" data-side={side} role="separator" tabIndex={0} aria-orientation="vertical" aria-label={t('pane.resize')} aria-valuenow={within(width, span)} aria-valuemin={within(span.least, span)} aria-valuemax={within(span.most, span)}
    onMouseDown={event => event.preventDefault()}
    onPointerDown={event => {
      if (event.button !== 0) return
      event.currentTarget.setPointerCapture(event.pointerId)
      from.current = { x: event.clientX, width: within(width, span) }
    }}
    onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) onWidth(draggedWidth(from.current.width, event.clientX - from.current.x, side, span)) }}
    onKeyDown={event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      const next = keyedWidth(event.key, within(width, span), side, span)
      if (next === null) return
      event.preventDefault()
      onWidth(next)
    }} />
}
