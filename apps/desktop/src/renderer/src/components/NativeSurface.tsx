import { useEffect, useRef, useState } from 'react'
import { crossFade, mountNativeSurface } from '../lib/nativeSurfaces.js'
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

export function NativeSurface({ lane, tab, active = true }: { lane: string; tab: string; active?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const [hidden, setHidden] = useState(false), [snapshot, setSnapshot] = useState<string | null>(null)
  const [placed, setPlaced] = useState(tab), [fade, setFade] = useState<string[]>([])
  useEffect(() => {
    if (!active || !ref.current) return
    return mountNativeSurface(ref.current, lane, setHidden)
  }, [lane, active])
  useEffect(() => {
    if (placed === tab) return
    let alive = true
    const wait = active && placed && tab ? motionMs('--motion-slow') : 0
    const done = () => { if (alive) setPlaced(tab) }
    if (!wait) { done(); return }
    void crossFade(placed, tab, one => shot(lane, one), images => { if (alive) setFade(images) }, () => new Promise(resolve => setTimeout(resolve, wait))).catch(() => undefined).then(done)
    return () => { alive = false }
  }, [lane, tab, placed, active])
  const fading = fade.length > 0
  useEffect(() => {
    if (!hidden && placed === tab) setFade([])
  }, [hidden, placed, tab])
  useEffect(() => {
    let alive = true
    setSnapshot(null)
    if (hidden && active && !fading) void api.nativeSnapshot(lane).then(value => { if (alive) setSnapshot(value) }).catch(() => {})
    return () => { alive = false }
  }, [hidden, active, lane, tab, fading])
  return <div ref={ref} className="native-browser-surface" data-testid="native-browser-surface" data-page={placed || undefined} data-motion={fading && placed !== tab ? 'tab' : undefined} aria-label={t('web.page')}>{fading ? fade.map((image, index) => <img key={index} className="native-browser-snapshot" data-held={index === 0 || undefined} src={image} alt="" aria-hidden />) : hidden && snapshot && <img className="native-browser-snapshot" src={snapshot} alt="" aria-hidden />}</div>
}
