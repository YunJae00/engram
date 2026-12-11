import { useEffect, useRef, useState } from 'react'
import { crossFade, mountNativeSurface, tabChange } from '../lib/nativeSurfaces.js'
import { motionMs } from '../lib/motion.js'
import { api } from '../api.js'
import { t } from '../i18n.js'

async function shot(lane: string, tab: string): Promise<string | null> {
  const data = await api.nativeSnapshot(lane, tab)
  if (!data) return null
  const image = new Image()
  image.src = data
  await image.decode()
  return data
}

export function NativeSurface({ lane, tab, tabs, loading, active = true }: { lane: string; tab: string; tabs: string[]; loading: boolean; active?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const [shown, setShown] = useState<string | null>(''), [snapshot, setSnapshot] = useState<string | null>(null)
  const [placed, setPlaced] = useState(() => tabChange('', tab, loading, active, false) === 'stay' ? '' : tab), [fade, setFade] = useState<string[]>([])
  const open = tabs.includes(placed), hidden = shown === null
  useEffect(() => {
    if (!active || !ref.current) return
    return mountNativeSurface(ref.current, lane, setShown)
  }, [lane, active])
  useEffect(() => {
    const change = tabChange(placed, tab, loading, active, open)
    if (change === 'stay') return
    if (change === 'drop') { setPlaced(''); return }
    if (change === 'cut') { setPlaced(tab); return }
    let alive = true
    void crossFade(placed, tab, one => shot(lane, one), images => { if (alive) setFade(images) }, () => new Promise(resolve => setTimeout(resolve, motionMs('--motion-slow')))).catch(() => undefined).then(() => { if (alive) setPlaced(tab) })
    return () => { alive = false }
  }, [lane, tab, placed, loading, active, open])
  const fading = fade.length > 0
  useEffect(() => {
    if (shown === placed && placed === tab) setFade([])
  }, [shown, placed, tab])
  useEffect(() => {
    let alive = true
    setSnapshot(null)
    if (hidden && active && !fading && placed) void api.nativeSnapshot(lane).then(value => { if (alive) setSnapshot(value) }).catch(() => {})
    return () => { alive = false }
  }, [hidden, active, lane, tab, fading, placed])
  return <div ref={ref} className="native-browser-surface" data-testid="native-browser-surface" hidden={!placed && loading} data-page={placed || undefined} data-motion={fading && placed !== tab ? 'tab' : undefined} aria-label={t('web.page')}>{fading ? fade.map((image, index) => <img key={index} className="native-browser-snapshot" data-held={index === 0 || undefined} src={image} alt="" aria-hidden />) : hidden && snapshot && <img className="native-browser-snapshot" src={snapshot} alt="" aria-hidden />}</div>
}
