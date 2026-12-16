import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: () => () => undefined, roomJobs: async () => ({ jobs: [] }) } }))
import type { ListRow, SentMark } from 'core'
import { SentMarker } from '../src/renderer/src/components/SentMarker.js'
import { Presence } from '../src/renderer/src/components/Presence.js'
import { markerState, partOf } from '../src/renderer/src/lib/sentTurn.js'
import { BotMessages } from '../src/renderer/src/components/BotMessages.js'
import { presenceKey, presenceOf } from '../src/renderer/src/lib/presence.js'
import { rowLabel } from '../src/renderer/src/list/rowLine.js'
import type { RoomJobsDto, RoomPartState } from '../src/shared/ipc-types-1.js'

const mark = (parts: string[], state: RoomPartState = 'running'): SentMark => ({ job: 'j4', parts, to: { id: 'b-moss', name: '이끼' }, state })
const ledger = (...states: RoomPartState[]): RoomJobsDto => ({ jobs: [{ id: 'j4', parts: states.map((state, index) => ({ id: `p${index}`, brief: `창고 칸 ${index + 1} 세기`, state, receiver: { id: 'b-moss', name: '이끼' } })) }] })
const row = (more: Partial<ListRow>): ListRow => ({ room: 'b-moss', kind: 'bot', name: '이끼', line: '', lang: 'ko', mine: false, unread: 0, working: false, ...more })

describe('the handoff marker', () => {
  it('reads queued while the receiver has not started, and running once any part runs', () => {
    expect(markerState(mark(['p0']), ledger('queued'))).toBe('queued')
    expect(markerState(mark(['p0', 'p1']), ledger('queued', 'done'))).toBe('queued')
    expect(markerState(mark(['p0', 'p1']), ledger('queued', 'running'))).toBe('running')
    expect(markerState(mark(['p0'], 'queued'), { jobs: [] })).toBe('queued')
  })

  it('draws the items where they were stored, under the first line and above the answer that lands later, in the order they were written', () => {
    const turns = [
      { role: 'user' as const, text: '창고 재고 세어줘' },
      { role: 'assistant' as const, text: '이끼랑 갈대한테 나눠 맡길게요.', key: 'first:t1' },
      { role: 'assistant' as const, text: '', sent: mark(['p0'], 'queued') },
      { role: 'assistant' as const, text: '', sent: { ...mark(['p1'], 'running'), to: { id: 'b-reed', name: '갈대' } } },
      { role: 'assistant' as const, text: '창고 재고는 모두 마흔두 상자예요.' },
    ]
    const html = renderToStaticMarkup(createElement(BotMessages, { scope: 'b-fern', messages: turns, busy: false, workLines: [] }))
    const at = (needle: string) => { const found = html.indexOf(needle); expect(found, needle).toBeGreaterThanOrEqual(0); return found }
    const order = ['창고 재고 세어줘', '이끼랑 갈대한테 나눠 맡길게요.', '<span class="sent-name">이끼</span>', '<span class="sent-name">갈대</span>', '창고 재고는 모두 마흔두 상자예요.'].map(at)
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })

  it('names its state for a screen reader once, in a live word, and never says 실패 for a part that did not finish', () => {
    const base = { mark: mark(['p0']), lang: 'ko' as const, arrived: false, briefs: [], results: [], work: [] }
    const done = renderToStaticMarkup(createElement(SentMarker, { ...base, turn: 'sent:j4:b-moss', state: 'done' }))
    expect(done.match(/aria-live/g)).toHaveLength(1)
    expect(done).toContain('<span aria-live="polite">완료</span>')
    expect(done).toContain('<span class="sent-name">이끼</span>에게 맡김')
    expect(done).toContain('data-turn="sent:j4:b-moss"')
    const failed = renderToStaticMarkup(createElement(SentMarker, { ...base, state: 'failed' }))
    expect(failed).toContain('못 끝냄')
    expect(failed).not.toContain('실패')
    const english = renderToStaticMarkup(createElement(SentMarker, { ...base, state: 'failed', lang: 'en' }))
    expect(english).toContain('Not finished')
    expect(english).toContain('Handed to <span class="sent-name">이끼</span>')
  })

  it('a request in the receiver\'s room reads its own part of the ledger, and a message from the person has none', () => {
    const brief = { role: 'user', text: '재고 세어줘', by: { id: 'b-fern' }, job: 'j4', part: 'p0' }
    expect(partOf(brief, ledger('running'))).toEqual({ id: 'p0', brief: '창고 칸 1 세기', state: 'running', receiver: { id: 'b-moss', name: '이끼' } })
    expect(partOf(brief, { jobs: [] })).toBeUndefined()
    expect(partOf({ role: 'user', text: '안녕' }, ledger('running'))).toBeUndefined()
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
