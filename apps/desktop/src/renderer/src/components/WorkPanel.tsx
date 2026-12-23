import { useEffect, useId, useState } from 'react'
import { AppWindow, LoaderCircle, Maximize2, X } from 'lucide-react'
import { api } from '../api.js'
import { threadWords, type ThreadLang } from '../lib/threadLang.js'
import { webPane } from '../lib/webPane.js'
import { keepTabInView } from '../lib/tabRow.js'
import { setAppPreviewVisible } from '../lib/appPreviewStream.js'
import { useLeaving } from '../lib/useLeaving.js'
import { usePaneWidth } from '../lib/paneWidth.js'
import { PaneGrip } from './PaneGrip.js'
import { LoadingRows } from './SettingsLoading.js'
import { PreviewCard, previewIcon } from './PreviewCard.js'
import type { PreviewFrame } from './usePreviewFrames.js'
import { useNewer, type DocTab } from '../lib/docTabs.js'
import { renderMarkdown } from '../lib/markdown.js'
import type { ArtifactViewDto } from '../../../shared/types.js'
import { t } from '../i18n.js'
import { Avatar, avatarFace } from './Avatar.js'
import type { BotDto } from '../../../shared/types.js'

export const PANEL = { least: 300, start: 360, most: 640 }

type Choice = 'auto' | 'open' | 'closed'
const choices = new Map<string, Choice>()
const raised = new Map<string, number>()

export function shownFrames(all: PreviewFrame[], busy: boolean): PreviewFrame[] {
  return all.filter(frame => frame.phase !== 'empty' && (busy || frame.phase !== 'activity'))
}
export function frontFrame(frames: PreviewFrame[], selected?: string): PreviewFrame | undefined {
  return frames.find(frame => frame.id === selected) ?? frames.reduce<PreviewFrame | undefined>((newest, frame) => !newest || frame.at > newest.at ? frame : newest, undefined)
}
export function previewNeighbor(frames: PreviewFrame[], id: string, direction: number): string {
  return frames[(frames.findIndex(frame => frame.id === id) + direction + frames.length) % frames.length]!.id
}
export function previewSlot(frame: Pick<PreviewFrame, 'id' | 'source'>, lane: string): string {
  return frame.source === 'web' ? `${lane}:web` : frame.id
}
export function panelShown(choice: Choice, compact: boolean): boolean {
  return choice === 'open' || (choice === 'auto' && !compact)
}
export function previewAppVisible(frame: PreviewFrame | undefined, shown: boolean): boolean {
  return shown && frame?.source === 'app' && frame.phase !== 'activity'
}

export const watchedLane = (here: readonly string[], latest: string, chosen?: string): string =>
  chosen && here.includes(chosen) ? chosen : here.includes(latest) || !here.length ? latest : here.at(-1)!

export interface Seat { lane: string; id: string; name: string; avatar?: BotDto['avatar'] }

export function SeatTabs({ seats, lane, lang, onSeat }: { seats: readonly Seat[]; lane: string; lang: ThreadLang; onSeat(lane: string): void }) {
  if (!seats.length) return null
  return <div className="work-seats" role="tablist" aria-label={threadWords(lang).workPreview.whose} data-testid="work-seats">{seats.map(seat =>
    <button key={seat.lane} type="button" role="tab" className="work-seat" data-testid={`work-seat-${seat.id}`} aria-selected={seat.lane === lane} onClick={() => onSeat(seat.lane)}>
      <Avatar name={seat.name} seed={seat.id} {...avatarFace(seat.avatar)} size={20} /><span>{seat.name}</span>
    </button>)}</div>
}

export const docFrame = (tab: DocTab): PreviewFrame => ({ id: `doc:${tab.id}`, source: 'doc', title: tab.name, at: tab.at, phase: 'ready' })

export function useWorkPanel(lane: string, all: PreviewFrame[], docs: readonly DocTab[], busy: boolean, compact: boolean, paged: boolean) {
  const presence = useId()
  const frames = [...shownFrames(all, busy), ...docs.map(docFrame)]
  const [choice, setChoice] = useState<Choice>(() => choices.get(lane) ?? 'auto')
  const [selected, setSelected] = useState<string>()
  const [width, setWidth] = usePaneWidth('engram.workpanel.width', PANEL)
  const choose = (next: Choice) => { choices.set(lane, next); setChoice(next) }
  useEffect(() => { setChoice(choices.get(lane) ?? 'auto'); setSelected(undefined) }, [lane])
  const working = busy && frames.length > 0
  useEffect(() => { if (working && choices.get(lane) === 'closed') choose('auto') }, [working, lane])
  useEffect(() => { if (paged && choices.get(lane) === 'open') choose('auto') }, [paged, lane])
  const opened = docs.reduce<DocTab | undefined>((last, tab) => !last || tab.at > last.at ? tab : last, undefined)
  useEffect(() => {
    if (!opened || raised.get(lane) === opened.at) return
    raised.set(lane, opened.at)
    setSelected(docFrame(opened).id)
    choose('open')
  }, [opened, lane])
  const shown = !paged && frames.length > 0 && panelShown(choice, compact)
  const front = frontFrame(frames, selected)
  const live = frames.some(frame => previewAppVisible(frame, shown))
  useEffect(() => {
    const update = () => setAppPreviewVisible(lane, live && document.visibilityState !== 'hidden', presence)
    update(); document.addEventListener('visibilitychange', update)
    return () => { document.removeEventListener('visibilitychange', update); setAppPreviewVisible(lane, false, presence) }
  }, [lane, live, presence])
  return { lane, frames, front, shown, paged, compact, width, resize: setWidth, select: setSelected, open: () => choose('open'), close: () => choose('closed') }
}
type Panel = ReturnType<typeof useWorkPanel>

export function WorkChip({ panel, lang }: { panel: Panel; lang: ThreadLang }) {
  if (!panel.front || panel.shown || panel.paged) return null
  const Icon = previewIcon(panel.front)
  return <button type="button" className="work-chip" data-testid="work-chip" onClick={panel.open}><Icon size={14} aria-hidden /><span>{threadWords(lang).workPreview.show}</span></button>
}

export function WorkPanel({ panel, busy, lang, seats, onSeat }: { panel: Panel; busy: boolean; lang: ThreadLang; seats: readonly Seat[]; onSeat(lane: string): void }) {
  const { front, frames, lane } = panel
  const [, box] = useLeaving<HTMLElement>('--motion-slow')
  if (!front || !panel.shown) return null
  const words = threadWords(lang).workPreview
  return <aside ref={box} className="work-panel" data-testid="work-panel" data-mode={panel.compact ? 'sheet' : 'docked'} data-lane={lane} aria-label={words.title}>
    <PaneGrip side="right" width={panel.width} span={PANEL} onWidth={panel.resize} />
    <SeatTabs seats={seats} lane={lane} lang={lang} onSeat={onSeat} />
    <header className="work-panel-head">
      {frames.length < 2 ? <strong className="work-panel-title">{front.source === 'doc' ? front.title : words.title}</strong> : <div className="work-tabs" role="tablist" aria-label={words.choose} onKeyDown={event => {
        if (frames.length < 2 || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
        event.preventDefault()
        panel.select(previewNeighbor(frames, front.id, event.key === 'ArrowRight' ? 1 : -1))
      }}>{frames.map(frame => {
        const Icon = previewIcon(frame)
        return <button key={previewSlot(frame, lane)} ref={frame.id === front.id ? keepTabInView : undefined} type="button" role="tab" className="work-tab" data-frame={frame.id} aria-selected={frame.id === front.id} tabIndex={frame.id === front.id ? 0 : -1} onClick={() => panel.select(frame.id)}><Icon size={13} aria-hidden /><span>{frame.title || words.browser}</span></button>
      })}</div>}
      {!!front.hiddenByEngram && <button type="button" className="work-panel-act" aria-label={words.showApp} title={words.showApp} onClick={() => { void api.desktopShowApp(lane).catch(() => {}) }}><AppWindow size={15} aria-hidden /></button>}
      {front.source === 'web' && <button type="button" className="work-panel-act" data-testid="work-panel-bigger" aria-label={words.openBeside} title={words.openBeside} onClick={() => webPane.open(lane)}><Maximize2 size={15} aria-hidden /></button>}
      <button type="button" className="work-panel-act" data-testid="work-panel-close" aria-label={words.hide} title={words.hide} onClick={panel.close}><X size={15} aria-hidden /></button>
    </header>
    {front.source === 'doc' ? <DocView key={front.id} id={front.id.slice('doc:'.length)} /> : <PreviewCard key={previewSlot(front, lane)} frame={front} busy={busy} lang={lang} lane={lane} />}
  </aside>
}

type DocRead = { id: string; view: ArtifactViewDto | null }

function DocView({ id }: { id: string }) {
  const shown = useNewer(id) ?? id
  const [read, setRead] = useState<DocRead>()
  useEffect(() => {
    let alive = true
    window.engram.artifactRead(shown).catch(() => null).then(view => { if (alive) setRead({ id: shown, view }) })
    return () => { alive = false }
  }, [shown])
  return <DocPage shown={shown} read={read} />
}

export function DocPage({ shown, read }: { shown: string; read: DocRead | undefined }) {
  const view = read?.view, loading = read?.id !== shown
  return <div className="work-doc" data-testid="work-doc" data-file={shown} aria-busy={loading}>
    {loading && !view && <LoadingRows label={t('artifact.loading')} />}
    {!loading && !view && <p className="computer-error" role="alert">{t('artifact.unavailable')}</p>}
    {view && view.text === null && <p className="setting-hint">{t('artifact.noPreview')}</p>}
    {view?.text && (/\.md$/i.test(view.name) ? <div className="bubble-msg-body">{renderMarkdown(view.text)}</div> : <pre>{view.text}</pre>)}
    {loading && view && <p className="setting-hint work-doc-newer" role="status"><LoaderCircle size={14} className="spin" aria-hidden />{t('artifact.loadingNewer')}</p>}
  </div>
}
