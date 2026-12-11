import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { mountNativeSurface } from '../lib/nativeSurfaces.js'
import { motionMs } from '../lib/motion.js'
import { api } from '../api.js'
import { t } from '../i18n.js'

export function NativeSurface({ lane, page, active = true }: { lane: string; page: string; active?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const [hidden, setHidden] = useState(false), [snapshot, setSnapshot] = useState<string | null>(null)
  const [shown, setShown] = useState(page)
  useEffect(() => {
    if (!active || !ref.current) return
    return mountNativeSurface(ref.current, lane, setHidden)
  }, [lane, active])
  useLayoutEffect(() => {
    const wait = motionMs('--motion-slow')
    if (!wait) { setShown(page); return }
    const timer = setTimeout(() => setShown(page), wait)
    return () => clearTimeout(timer)
  }, [page])
  useEffect(() => {
    let alive = true
    setSnapshot(null)
    if (hidden && active) void api.nativeSnapshot(lane).then(value => { if (alive) setSnapshot(value) }).catch(() => {})
    return () => { alive = false }
  }, [hidden, active, lane, page])
  return <div ref={ref} className="native-browser-surface" data-testid="native-browser-surface" data-motion={shown === page ? undefined : 'tab'} aria-label={t('web.page')}>{hidden && snapshot && <img className="native-browser-snapshot" src={snapshot} alt="" aria-hidden />}</div>
}
