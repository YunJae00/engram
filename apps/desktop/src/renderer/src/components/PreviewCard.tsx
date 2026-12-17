import { type CSSProperties, useCallback, useEffect, useId, useReducer, useRef, useState } from 'react'
import { AppWindow, Calendar, FileSpreadsheet, FileText, Globe, Mail, Presentation } from 'lucide-react'
import { threadWords, type ThreadLang } from '../lib/threadLang.js'
import { GROUP_KO } from '../lib/threadLangKo.js'
import { FALLBACK_RATIO, HOLD_MS, heldLayers, recallPaint, rememberPaint, shownRatio } from '../lib/previewMotion.js'
import { FrameScreen } from './FrameScreen.js'
import type { PreviewFrame } from './usePreviewFrames.js'

export function paintedSize(stage: ParentNode | null): [number, number] {
  const canvas = stage?.querySelector('canvas')
  return canvas ? [canvas.width, canvas.height] : [0, 0]
}

export function previewIcon(frame: Pick<PreviewFrame, 'phase' | 'title' | 'activity' | 'source'>) {
  if (frame.source === 'doc') return FileText
  if (frame.phase !== 'activity') return frame.source === 'web' ? Globe : AppWindow
  if (frame.title === 'Outlook') return frame.activity === 'Checking your calendar' ? Calendar : Mail
  return frame.title === 'Excel' ? FileSpreadsheet : frame.title === 'PowerPoint' ? Presentation : FileText
}

export function previewCaption(frame: Pick<PreviewFrame, 'title' | 'stream' | 'live' | 'reconnecting' | 'activity' | 'current'>, painted: boolean, age: number, busy: boolean, lang: ThreadLang): string {
  const words = threadWords(lang).workPreview
  const doing = frame.current && frame.activity ? (lang === 'ko' ? GROUP_KO[frame.activity] ?? frame.activity : frame.activity) : ''
  const state = doing ? doing : frame.reconnecting ? words.reconnecting : frame.stream && frame.live !== false && (busy || frame.live) ? words.live : painted ? words.snapshotAge(age) : ''
  return [frame.title || words.browser, state].filter(Boolean).join(' · ')
}

export function PreviewCard({ frame, busy, lang, lane }: { frame: PreviewFrame; busy: boolean; lang: ThreadLang; lane: string }) {
  const words = threadWords(lang).workPreview
  const description = useId()
  const [now, setNow] = useState(Date.now)
  const paints = useRef(new Map<string, number>())
  const stage = useRef<HTMLDivElement>(null)
  const [, repaint] = useReducer((count: number) => count + 1, 0)
  const size = recallPaint(lane, frame.id)?.size
  const shown = useRef(size)
  const record = useCallback((width: number, height: number, image?: string) => {
    rememberPaint(lane, frame.id, width, height, image)
    if (recallPaint(lane, frame.id)?.size !== shown.current) repaint()
  }, [lane, frame.id])
  const onPaint = useCallback((image: string) => {
    record(...paintedSize(stage.current), image)
    paints.current.set(frame.id, Date.now()); frame.onPaint?.()
  }, [frame.id, frame.onPaint, record])
  const lastRatio = useRef(FALLBACK_RATIO)
  const ratio = shownRatio(size, frame.id, lastRatio.current)
  useEffect(() => { lastRatio.current = ratio; shown.current = size })
  const hasImage = !!frame.image && (frame.phase === 'ready' || frame.phase === 'delayed')
  const front = hasImage ? 'img' : (frame.stream || frame.source === 'web') && frame.phase !== 'empty' ? 'canvas' : 'none'
  const kind = `${frame.id}\n${front}`
  const [held, setHeld] = useState(() => ({ kind, id: frame.id, own: recallPaint(lane, frame.id)?.image, previous: undefined as string | undefined }))
  if (held.kind !== kind) setHeld({ kind, id: frame.id, own: recallPaint(lane, frame.id)?.image, previous: held.id === frame.id ? undefined : recallPaint(lane, held.id)?.image })
  useEffect(() => {
    const timer = setTimeout(() => setHeld(one => one.previous ? { ...one, previous: undefined } : one), HOLD_MS)
    return () => clearTimeout(timer)
  }, [held.kind])
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const Icon = previewIcon(frame)
  const title = frame.title || words.browser
  const age = Math.max(0, Math.floor((now - (paints.current.get(frame.id) ?? frame.at)) / 1000))
  const message = frame.connecting ? words.firstFrame : frame.phase === 'activity' ? words.officeActivity : frame.phase === 'empty' ? words.noSite : frame.phase === 'no-snapshot' ? words.noSnapshot
    : frame.reason === 'screen_recording_denied' ? words.screenPermission : frame.reason === 'capture_unsafe' ? words.captureUnsafe
    : frame.phase === 'unavailable' ? words.unavailable : words.firstFrame
  return <figure className="preview-card" style={{ '--pc-ratio': ratio } as CSSProperties} data-testid="preview-card" data-source={frame.source} data-lane={lane} aria-label={words.title} aria-describedby={description}>
    <div ref={stage} className="preview-card-stage" data-phase={frame.phase}>
      <span id={description} className="sr-only">{words.description}</span>
      {heldLayers(frame.phase, front, held.own, held.previous).map(layer => <div key={`${layer.key}:${held.kind}`} className="preview-card-held" data-layer={layer.key} style={{ backgroundImage: `url("${layer.image}")` }} aria-hidden />)}
      {front === 'img' ? <img key={frame.id} src={frame.image} alt={title} onLoad={event => record(event.currentTarget.naturalWidth, event.currentTarget.naturalHeight, frame.image)} /> : front === 'canvas' ? <FrameScreen key={frame.id} keep lane={lane} source={frame.stream} title={title} onPaint={onPaint} /> : null}
      {!hasImage && <div className="preview-card-state"><Icon size={16} aria-hidden /><span>{message}</span></div>}
    </div>
    <figcaption className="preview-card-caption" role="status">{previewCaption(frame, hasImage || paints.current.has(frame.id), age, busy, lang)}</figcaption>
  </figure>
}
