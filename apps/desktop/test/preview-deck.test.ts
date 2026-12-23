import { createElement } from 'react'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { DocPage, WorkChip, WorkPanel, watchedLane, frontFrame, panelShown, previewAppVisible, previewNeighbor, previewSlot, shownFrames, useWorkPanel } from '../src/renderer/src/components/WorkPanel.js'
import { t } from '../src/renderer/src/i18n.js'
import type { PreviewFrame } from '../src/renderer/src/components/usePreviewFrames.js'
import type { Seat } from '../src/renderer/src/components/WorkPanel.js'
vi.stubGlobal('localStorage', { getItem: () => null })
vi.mock('../src/renderer/src/api.js', () => ({ api: {} }))
vi.mock('../src/renderer/src/lib/webPane.js', () => ({ webPane: {} }))
vi.mock('../src/renderer/src/lib/appPreviewStream.js', () => ({ setAppPreviewVisible: () => undefined }))
vi.mock('../src/renderer/src/lib/agentMirrorLive.js', () => ({ agentMirror: {} }))
const frame = (id: string, at: number, source: 'web' | 'app' = 'app'): PreviewFrame => ({ id, at, source, title: id, phase: 'ready' })
function Room({ frames, busy = true, compact = false, paged = false, lane = 'unit-panel', seats = [] }: { frames: PreviewFrame[]; busy?: boolean; compact?: boolean; paged?: boolean; lane?: string; seats?: Seat[] }) {
  const panel = useWorkPanel(lane, frames, [], busy, compact, paged)
  return createElement('div', null, createElement(WorkChip, { panel, lang: 'ko' }), createElement(WorkPanel, { panel, busy, lang: 'ko', seats, onSeat: () => undefined }))
}
const room = (props: Parameters<typeof Room>[0]) => renderToStaticMarkup(createElement(Room, props))

it('keeps one slot for a lane\'s web frame across navigations', () => {
  expect(previewSlot(frame('one:web:https://a.example', 1, 'web'), 'one')).toBe(previewSlot(frame('one:web:https://b.example', 2, 'web'), 'one'))
  expect(previewSlot(frame('one:window:1', 1), 'one')).toBe('one:window:1')
})
it('shows the newest frame until one is picked', () => {
  expect(frontFrame([frame('old', 1), frame('new', 2)])?.id).toBe('new')
  expect(frontFrame([frame('new', 2), frame('old', 1)])?.id).toBe('new')
  expect(frontFrame([])).toBeUndefined()
})
it('keeps the picked tab while its frame lasts and returns to the newest when it is gone', () => {
  expect(frontFrame([frame('a', 1), frame('b', 2), frame('c', 3)], 'b')?.id).toBe('b')
  expect(frontFrame([frame('a', 4), frame('b', 2), frame('c', 3)], 'b')?.id).toBe('b')
  expect(frontFrame([frame('a', 1), frame('c', 3)], 'b')?.id).toBe('c')
})
it('opens the app stream only while the panel is on screen', () => {
  expect(previewAppVisible(frame('app', 1), true)).toBe(true)
  expect(previewAppVisible(frame('web', 1, 'web'), true)).toBe(false)
  expect(previewAppVisible(frame('app', 1), false)).toBe(false)
  expect(previewAppVisible({ ...frame('office', 1), phase: 'activity' }, true)).toBe(false)
  expect(previewAppVisible(undefined, true)).toBe(false)
})

it('walks every tab with the arrow keys, round and round', () => {
  const frames = [frame('a', 1), frame('b', 2), frame('c', 3)]
  expect(previewNeighbor(frames, 'a', 1)).toBe('b')
  expect(previewNeighbor(frames, 'b', 1)).toBe('c')
  expect(previewNeighbor(frames, 'c', 1)).toBe('a')
  expect(previewNeighbor(frames, 'a', -1)).toBe('c')
})

it('gives every page and app its own tab with its own name and icon, with the newest one selected', () => {
  const office = (title: string, activity: string, at: number, current: boolean): PreviewFrame => ({ id: `office:bot-x:${title}`, source: 'app', title, activity, at, current, phase: 'activity' })
  const web: PreviewFrame = { id: 'bot-x:web:https://example.test/', source: 'web', title: 'example.test', at: 3, phase: 'ready' }
  const html = room({ frames: [office('Outlook', 'Checking your mail', 1, false), office('Excel', 'Working with documents', 2, true), web] })
  const tabs = html.split('role="tab"').slice(1)
  expect(tabs).toHaveLength(3)
  expect(tabs.map(tab => /aria-selected="(true|false)"/.exec(tab)![1])).toEqual(['false', 'false', 'true'])
  expect(tabs[0]).toContain('lucide-mail')
  expect(tabs[0]).toContain('<span>Outlook</span>')
  expect(tabs[1]).toContain('lucide-file-spreadsheet')
  expect(tabs[1]).toContain('<span>Excel</span>')
  expect(tabs[2]).toContain('lucide-globe')
  expect(html.match(/data-testid="preview-card"/g)).toHaveLength(1)
  expect(html).toContain('data-testid="work-panel-bigger"')
  expect(room({ frames: [office('Excel', 'Working with documents', 2, true)] })).not.toContain('data-testid="work-panel-bigger"')
})

it('gives the one place beside the chat to the opened page: no panel and no chip while it is open, at any width', () => {
  for (const compact of [false, true]) {
    const html = room({ frames: [frame('sheet', 1), frame('ledger', 2)], compact, paged: true, lane: `unit-paged-${compact}` })
    expect(html).not.toContain('work-panel')
    expect(html).not.toContain('work-chip')
  }
  const css = readFileSync(new URL('../src/renderer/src/room.css', import.meta.url), 'utf8')
  const pane = Number(/\.web-pane \{ --pane-width: clamp\((\d+)px/.exec(css)![1]), chat = Number(/calc\(100% - (\d+)px\)\)/.exec(css)![1])
  expect(pane + chat).toBeLessThanOrEqual(980)
})

it('docks beside the chat when there is room and is a chip when there is not, never both, and never floats over a bubble', () => {
  expect([panelShown('auto', false), panelShown('auto', true), panelShown('open', true), panelShown('closed', false)]).toEqual([true, false, true, false])
  const wide = room({ frames: [frame('a', 1)], lane: 'unit-wide' }), narrow = room({ frames: [frame('a', 1)], compact: true, lane: 'unit-narrow' })
  expect(wide).toContain('data-testid="work-panel" data-mode="docked"')
  expect(wide).not.toContain('work-chip')
  expect(narrow).toContain('data-testid="work-chip"')
  expect(narrow).toContain('화면 보기')
  expect(narrow).not.toContain('work-panel')
  const css = readFileSync(new URL('../src/renderer/src/room.css', import.meta.url), 'utf8')
  const rule = (selector: string) => css.split('\n').find(line => line.startsWith(`${selector} {`)) ?? ''
  expect(rule(".work-panel[data-mode='docked']")).toBe(".work-panel[data-mode='docked'] { flex: none; width: var(--panel-width); }")
  expect(rule(".work-panel[data-mode='sheet']")).toContain('position: absolute; inset: 0 0 0 auto;')
  expect(rule('.work-chip')).toContain('position: absolute; top: 8px; right: calc(12px + var(--title-end));')
  expect(css).not.toMatch(/data-dragging|cursor: grab|--live-clear-right/)
})

it('shows no panel for a browser with no page open, and keeps the panel of a page that is open', () => {
  const empty: PreviewFrame = { id: 'one:web:', at: 0, source: 'web', title: '', phase: 'empty' }
  const page: PreviewFrame = { id: 'one:web:https://accounts.example/login', at: 1, source: 'web', title: 'accounts.example', phase: 'ready' }
  const office: PreviewFrame = { id: 'one:office', at: 2, source: 'app', title: 'Excel', phase: 'activity' }
  expect(shownFrames([empty], true)).toEqual([])
  expect(shownFrames([empty], false)).toEqual([])
  expect(shownFrames([empty, page], true)).toEqual([page])
  expect(shownFrames([page], false)).toEqual([page])
  expect(shownFrames([office, page], false)).toEqual([page])
  expect(shownFrames([office, page], true)).toEqual([office, page])
  expect(room({ frames: [empty], lane: 'one' })).toBe('<div></div>')
  expect(room({ frames: [empty], compact: true, lane: 'one' })).toBe('<div></div>')
})

it('a group panel has one tab per member on a screen in that room, the shown one selected, and a 1:1 panel has none', () => {
  const seats: Seat[] = [{ lane: 'bot-kiln@clay', id: 'clay', name: '흙손' }, { lane: 'bot-kiln@glaze', id: 'glaze', name: '유약' }]
  const html = room({ frames: [frame('page', 1, 'web')], lane: 'bot-kiln@glaze', seats })
  expect([...html.matchAll(/data-testid="work-seat-(\w+)"[^>]*aria-selected="(\w+)"/g)].map(m => `${m[1]}:${m[2]}`)).toEqual(['clay:false', 'glaze:true'])
  expect([...html.matchAll(/class="work-seat"[^>]*>.*?<span>([^<]+)<\/span>/g)].map(m => m[1])).toEqual(['흙손', '유약'])
  expect(room({ frames: [frame('page', 1, 'web')], lane: 'bot-clay' })).not.toContain('work-seats')
})
it('the panel watches the member the person picked while it is on a screen, else the newest member at work', () => {
  const here = ['bot-kiln@clay', 'bot-kiln@glaze']
  expect(watchedLane(here, 'bot-kiln@clay', 'bot-kiln@glaze')).toBe('bot-kiln@glaze')
  expect(watchedLane(here, 'bot-kiln@clay')).toBe('bot-kiln@clay')
  expect(watchedLane(['bot-kiln@clay'], 'bot-kiln@clay', 'bot-kiln@glaze')).toBe('bot-kiln@clay')
  expect(watchedLane(['bot-kiln@glaze'], 'bot-kiln@clay')).toBe('bot-kiln@glaze')
  expect(watchedLane([], 'bot-kiln')).toBe('bot-kiln')
})
it('a document says it is loading whenever the text on screen belongs to another version, and keeps that text readable', () => {
  const page = (shown: string, read?: Parameters<typeof DocPage>[0]['read']) => {
    const html = renderToStaticMarkup(createElement(DocPage, { shown, read }))
    return { busy: html.includes('aria-busy="true"'), rows: html.includes('settings-skeleton-row'), newer: html.includes(t('artifact.loadingNewer')), text: html.includes('모종 심는 날'), reason: html.includes('role="alert"') }
  }
  const view = { name: '텃밭.txt', text: '모종 심는 날' }
  const none = { busy: false, rows: false, newer: false, text: false, reason: false }
  expect(page('one')).toEqual({ ...none, busy: true, rows: true })
  expect(page('one', { id: 'one', view })).toEqual({ ...none, text: true })
  expect(page('two', { id: 'one', view })).toEqual({ ...none, busy: true, newer: true, text: true })
  expect(page('two', { id: 'two', view: null })).toEqual({ ...none, reason: true })
  expect(page('three', { id: 'two', view: null })).toEqual({ ...none, busy: true, rows: true })
})
