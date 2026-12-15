import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { ListRow, SentMark } from 'core'
import { SentMarker } from '../src/renderer/src/components/SentMarker.js'
import { Presence } from '../src/renderer/src/components/Presence.js'
import { markerState, placeSent, senderMark } from '../src/renderer/src/lib/sentTurn.js'
import { presenceKey, presenceOf } from '../src/renderer/src/lib/presence.js'
import { rowLabel } from '../src/renderer/src/list/rowLine.js'
import type { RoomJobsDto, RoomPartState } from '../src/shared/ipc-types-1.js'

const mark = (parts: string[], state: RoomPartState = 'running'): SentMark => ({ job: 'j4', parts, to: { id: 'b-moss', name: '이끼' }, state })
const ledger = (...states: RoomPartState[]): RoomJobsDto => ({ jobs: [{ id: 'j4', parts: states.map((state, index) => ({ id: `p${index}`, state, receiver: { id: 'b-moss', name: '이끼' }, marker: { room: 'b-fern', key: 'sent:j4:b-moss' } })) }] })
const row = (more: Partial<ListRow>): ListRow => ({ room: 'b-moss', kind: 'bot', name: '이끼', line: '', lang: 'ko', mine: false, unread: 0, working: false, ...more })

describe('the handoff marker', () => {
  it('reads queued while the receiver has not started, and running once any part runs', () => {
    expect(markerState(mark(['p0']), ledger('queued'))).toBe('queued')
    expect(markerState(mark(['p0', 'p1']), ledger('queued', 'done'))).toBe('queued')
    expect(markerState(mark(['p0', 'p1']), ledger('queued', 'running'))).toBe('running')
    expect(markerState(mark(['p0'], 'queued'), { jobs: [] })).toBe('queued')
  })

  it('keeps a queued marker under the line it belongs to, in the order the markers were written', () => {
    const turns = [
      { role: 'user', text: '창고 재고 세어줘' },
      { role: 'assistant', text: '', sent: mark(['p0'], 'queued') },
      { role: 'assistant', text: '', sent: { ...mark(['p1'], 'running'), to: { id: 'b-reed', name: '갈대' } } },
      { role: 'assistant', text: '이끼랑 갈대한테 나눠 맡겼어요.' },
    ]
    expect(placeSent(turns).map(one => one.sent ? `${one.sent.to?.name}:${one.sent.state}` : one.text)).toEqual(['창고 재고 세어줘', '이끼랑 갈대한테 나눠 맡겼어요.', '이끼:queued', '갈대:running'])
  })

  it('names its state for a screen reader once, in a live word, and never says 실패 for a part that did not finish', () => {
    const done = renderToStaticMarkup(createElement(SentMarker, { mark: mark(['p0']), turn: 'sent:j4:b-moss', state: 'done', lang: 'ko', arrived: false, onOpen: () => undefined }))
    expect(done).toContain('aria-label="이끼 대화 열기, 완료"')
    expect(done).toContain('<span aria-live="polite">완료</span>')
    expect(done).toContain('data-turn="sent:j4:b-moss"')
    const failed = renderToStaticMarkup(createElement(SentMarker, { mark: mark(['p0']), state: 'failed', lang: 'ko', arrived: false }))
    expect(failed).toContain('못 끝냄')
    expect(failed).not.toContain('실패')
    expect(renderToStaticMarkup(createElement(SentMarker, { mark: mark(['p0']), state: 'failed', lang: 'en', arrived: false }))).toContain('Not finished')
  })

  it('a request in the receiver\'s room leads back to the marker in the room it was sent from', () => {
    const brief = { role: 'user', text: '재고 세어줘', by: { id: 'b-fern' }, job: 'j4', part: 'p0' }
    expect(senderMark(brief, ledger('running'))).toEqual({ room: 'b-fern', key: 'sent:j4:b-moss' })
    expect(senderMark(brief, { jobs: [] })).toEqual({ room: 'b-fern', key: '' })
    expect(senderMark({ role: 'user', text: '안녕' }, ledger('running'))).toBeUndefined()
  })
})

describe('presence is one value, derived the same way everywhere a bot is shown', () => {
  it.each([
    [{ waiting: true, working: true, queued: 2 }, 'waiting'],
    [{ working: true, queued: 3 }, 'working'],
    [{ queued: 1 }, 'queued'],
    [{ working: false, queued: 0 }, 'idle'],
    [{}, 'idle'],
  ] as const)('%o is %s', (bot, presence) => {
    expect(presenceOf(bot)).toBe(presence)
  })

  it('draws nothing for an idle bot and a dot with its word otherwise', () => {
    expect(renderToStaticMarkup(createElement(Presence, { of: 'idle', word: true }))).toBe('')
    expect(presenceKey('idle')).toBeUndefined()
    const queued = renderToStaticMarkup(createElement(Presence, { of: 'queued', word: '차례 2번째' }))
    expect(queued).toContain('data-state="queued"')
    expect(queued).toContain('차례 2번째')
    expect(renderToStaticMarkup(createElement(Presence, { of: 'working' }))).not.toContain('presence-word')
  })

  it('a row reads its state word aloud, and a friend\'s bot keeps only its name and unread count', () => {
    expect(rowLabel(row({ queued: 2 }))).toMatch(/^이끼, \S.*2/)
    expect(rowLabel(row({ waiting: true, working: true }))).toBe(`이끼, ${presenceWord('waiting')}`)
    expect(rowLabel(row({ working: true, unread: 1 }))).toMatch(new RegExp(`^이끼, ${presenceWord('working')}, `))
    expect(rowLabel(row({ working: true, queued: 1 }))).toMatch(new RegExp(`^이끼, ${presenceWord('working')}, \\S.*1`))
    expect(rowLabel(row({}))).toBe('이끼')
    expect(rowLabel(row({ kind: 'friend', working: true }))).toBe('이끼')
  })
})

function presenceWord(state: 'waiting' | 'working'): string {
  return renderToStaticMarkup(createElement(Presence, { of: state, word: true })).replace(/.*<small[^>]*>([^<]*)<\/small>.*/, '$1')
}
