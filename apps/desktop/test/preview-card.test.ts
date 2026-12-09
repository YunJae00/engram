import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { AppWindow, Calendar, FileSpreadsheet, FileText, Globe, Mail, Presentation } from 'lucide-react'
import type { WorkPreviewDto } from '../src/shared/desktop.js'
vi.mock('../src/renderer/src/api.js', () => ({ api: {} }))
vi.mock('../src/renderer/src/lib/agentMirrorLive.js', () => ({ agentMirror: {} }))
import { appPreviewFrame, previewGaveUp } from '../src/renderer/src/components/usePreviewFrames.js'
import { PreviewCard, previewCaption, previewIcon } from '../src/renderer/src/components/PreviewCard.js'
import { threadWords } from '../src/renderer/src/lib/threadLang.js'

const frame: WorkPreviewDto = { id: 'window-1', lane: 'bot-one', title: 'Document', at: 123, data: 'data:image/png;base64,safe', current: false }
describe('unified preview adapter', () => {
  it('preserves image, identity, time and current marker', () => {
    expect(appPreviewFrame(frame)).toEqual({ id: frame.id, source: 'app', title: frame.title, at: 123, image: frame.data, phase: 'ready', reason: undefined, current: false })
  })
  it.each(['waiting', 'delayed', 'no-snapshot', 'unavailable', 'ready'] as const)('preserves the %s capture state', captureState => {
    expect(appPreviewFrame({ ...frame, captureState }).phase).toBe(captureState)
  })
  it('gives unavailable precedence over a stale ready state', () => {
    expect(appPreviewFrame({ ...frame, captureState: 'ready', unavailable: true }).phase).toBe('unavailable')
  })
  it.each(['capture_unsafe', 'screen_recording_denied'] as const)('preserves the %s explanation', captureReason => {
    expect(appPreviewFrame({ ...frame, captureReason }).reason).toBe(captureReason)
  })
  it('uses generic unavailable copy for an unspecified capture failure', () => {
    expect(appPreviewFrame({ ...frame, captureReason: 'capture_unavailable', captureState: 'unavailable' })).toMatchObject({ phase: 'unavailable', reason: undefined })
  })
})
it('says just now for a fresh screen, then localized seconds and whole minutes', () => {
  expect([0, 4, 5, 59, 60, 125].map(threadWords('en').workPreview.snapshotAge)).toEqual(['just now', 'just now', '5s ago', '59s ago', '1m ago', '2m ago'])
  expect([0, 4, 5, 59, 60, 125].map(threadWords('ko').workPreview.snapshotAge)).toEqual(['방금', '방금', '5초 전', '59초 전', '1분 전', '2분 전'])
})

const card = (over: Partial<Parameters<typeof PreviewCard>[0]> = {}) => renderToStaticMarkup(createElement(PreviewCard, { frame: appPreviewFrame(frame), busy: false, lang: 'en', lane: 'unit-card', ...over }))

it.each([true, false])('draws the frame with one caption under it whether the turn is busy or not (%s)', busy => {
  const html = card({ busy })
  expect(html).toContain('data-testid="preview-card"')
  expect(html.match(/<figcaption/g)).toHaveLength(1)
  expect(html).toMatch(/<figcaption class="preview-card-caption" role="status">Document · \d+m ago<\/figcaption>/)
  expect(html).not.toContain('<button')
})
it('prints only the screen and its age in the caption, never a working, waiting or recorded state', () => {
  for (const busy of [true, false]) for (const lang of ['en', 'ko'] as const) expect(card({ busy, lang }).replace(/<span[^>]*sr-only[^>]*>[^<]*<\/span>/, '')).not.toMatch(/Needs you|Working|Recorded|Last snapshot|확인 필요|작업 기록|마지막 화면/)
  expect(previewCaption({ title: '', stream: undefined }, false, 0, false, 'ko')).toBe('브라우저')
  expect(previewCaption({ title: 'shop.example' }, true, 3, false, 'ko')).toBe('shop.example · 방금')
  expect(previewCaption({ title: 'shop.example' }, true, 90, false, 'ko')).toBe('shop.example · 1분 전')
})

it.each(['en', 'ko'] as const)('labels a live stream and a reconnection in %s, and gives a stopped or finished one its age', lang => {
  const words = threadWords(lang).workPreview
  const render = (busy: boolean, reconnecting = false, live = false) => card({ frame: { ...appPreviewFrame(frame), stream: () => () => {}, live, reconnecting }, busy, lang, lane: 'unit-stream' })
  expect(render(true, true)).toContain(`Document · ${words.reconnecting}`)
  expect(render(true, false, true)).toContain(`Document · ${words.live}`)
  for (const html of [render(true), render(false)]) {
    expect(html).not.toContain(words.live)
    expect(html).toMatch(/Document · \d+/)
  }
})

it.each(['en', 'ko'] as const)('shows connecting instead of stale capture-unsafe while a stream starts in %s', lang => {
  const render = (connecting: boolean) => renderToStaticMarkup(createElement(PreviewCard, {
    frame: { ...appPreviewFrame({ ...frame, data: undefined, captureState: 'unavailable', captureReason: 'capture_unsafe' }), stream: () => () => {}, live: false, connecting },
    busy: true, lang, lane: 'unit-connecting',
  }))
  expect(render(true)).toContain(threadWords(lang).workPreview.firstFrame)
  expect(render(true)).not.toContain(threadWords(lang).workPreview.captureUnsafe)
  expect(render(false)).toContain(threadWords(lang).workPreview.captureUnsafe)
})

it('derives each card icon from its own app, never from another card', () => {
  const office = (title: string, activity = 'Working with documents') => previewIcon({ phase: 'activity', title, activity, source: 'app' })
  expect(office('Outlook', 'Checking your mail')).toBe(Mail)
  expect(office('Outlook', 'Checking your calendar')).toBe(Calendar)
  expect(office('Excel')).toBe(FileSpreadsheet)
  expect(office('PowerPoint')).toBe(Presentation)
  expect(office('Word')).toBe(FileText)
  expect(previewIcon({ phase: 'ready', title: 'example.test', source: 'web' })).toBe(Globe)
  expect(previewIcon({ phase: 'ready', title: 'Finder', source: 'app' })).toBe(AppWindow)
})

it('renders Outlook and Excel activity cards with their own chrome whichever is current', () => {
  const office = (id: string, title: string, activity: string, current: boolean) => renderToStaticMarkup(createElement(PreviewCard, {
    frame: appPreviewFrame({ id, lane: 'bot-mix', title, activity, captureState: 'activity', current, at: 1 }),
    busy: true, lang: 'en', lane: 'bot-mix',
  }))
  const excel = office('office:bot-mix:Excel', 'Excel', 'Working with documents', true)
  const outlook = office('office:bot-mix:Outlook', 'Outlook', 'Checking your mail', false)
  expect(excel).toContain('lucide-file-spreadsheet')
  expect(excel).toContain('Excel · Working with documents')
  expect(excel).not.toContain('lucide-mail')
  expect(outlook).toContain('lucide-mail')
  expect(outlook).toContain('role="status">Outlook</figcaption>')
  expect(outlook).not.toContain('Excel')
})

it('a window that never showed a frame is no card once its stream has given up', () => {
  const waiting = { phase: 'waiting' as const }
  expect(previewGaveUp(waiting, { exhausted: true, live: false })).toBe(true)
  expect(previewGaveUp(waiting, { exhausted: false, live: false })).toBe(false)
  expect(previewGaveUp(waiting, { exhausted: true, live: true })).toBe(false)
  expect(previewGaveUp(waiting, { exhausted: true, live: false, image: 'data:image/jpeg;base64,x' })).toBe(false)
  expect(previewGaveUp({ phase: 'ready', image: 'x' }, { exhausted: true, live: false })).toBe(false)
  expect(previewGaveUp(waiting)).toBe(false)
})
