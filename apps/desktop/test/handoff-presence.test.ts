import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: () => () => undefined, roomJobs: async () => ({ jobs: [] }) } }))
import type { ListRow, SentMark } from 'core'
import { SentMarker } from '../src/renderer/src/components/SentMarker.js'
import { t } from '../src/renderer/src/i18n.js'
import { markerState, partOf } from '../src/renderer/src/lib/sentTurn.js'
import { BotMessages } from '../src/renderer/src/components/BotMessages.js'
import { botState, BOT_STATES, isStep } from '../src/shared/bot-state.js'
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
    const base = { mark: mark(['p0']), lang: 'ko' as const, arrived: false, briefs: [], work: [] }
    const done = renderToStaticMarkup(createElement(SentMarker, { ...base, turn: 'sent:j4:b-moss', state: 'done' }))
    expect(done.match(/aria-live/g)).toHaveLength(1)
    expect(done).toContain('<span aria-live="polite">끝냈어요</span>')
    expect(done).toContain('<span class="sent-name">이끼</span>에게 맡겼어요')
    expect(done).toContain('data-turn="sent:j4:b-moss"')
    const failed = renderToStaticMarkup(createElement(SentMarker, { ...base, state: 'failed' }))
    expect(failed).toContain('못 끝냈어요')
    expect(failed).not.toContain('실패')
    const english = renderToStaticMarkup(createElement(SentMarker, { ...base, state: 'failed', lang: 'en' }))
    expect(english).toContain('Not finished')
    expect(english).toContain('Handed to <span class="sent-name">이끼</span>')
  })

  it('a question asked of a friend\'s bot reads as asked, names the bot with its owner, and shows the ask state from the link, never a step line', () => {
    const base = { mark: { job: 'j5', parts: ['p0'], to: { id: 'friend-f1-b7', name: '모래' }, state: 'running' as const }, lang: 'ko' as const, arrived: false, briefs: ['토요일 공방 예약 돼요?'], work: [], state: 'running' as const }
    const states = { sending: '보내고 있어요', away: '자리에 없어요', answering: '답하고 있어요', owner: '확인받고 있어요', answered: '답이 왔어요', refused: '답을 못 받았어요', undelivered: '전하지 못했어요' } as const
    for (const [asked, words] of Object.entries(states)) {
      const html = renderToStaticMarkup(createElement(SentMarker, { ...base, friend: { owner: '해든', asked: asked as keyof typeof states } }))
      expect(html).toContain(`<span aria-live="polite">${words}</span>`)
      expect(html).toContain('<span class="sent-name">해든의 모래</span>에게 물어봤어요')
      expect(html).toContain(`data-asked="${asked}"`)
      expect(html).not.toContain('맡겼')
    }
    const english = renderToStaticMarkup(createElement(SentMarker, { ...base, lang: 'en', friend: { owner: '해든', asked: 'owner' } }))
    expect(english).toContain('Asked <span class="sent-name">해든&#x27;s 모래</span>')
    expect(english).toContain('Checking with their owner')
    expect(english).not.toContain('sent-line')
  })

  it('a request in the receiver\'s room reads its own part of the ledger, and a message from the person has none', () => {
    const brief = { role: 'user', text: '재고 세어줘', by: { id: 'b-fern' }, job: 'j4', part: 'p0' }
    expect(partOf(brief, ledger('running'))).toEqual({ id: 'p0', brief: '창고 칸 1 세기', state: 'running', receiver: { id: 'b-moss', name: '이끼' } })
    expect(partOf(brief, { jobs: [] })).toBeUndefined()
    expect(partOf({ role: 'user', text: '안녕' }, ledger('running'))).toBeUndefined()
  })
})

describe('a bot\'s state is one value, derived the same way everywhere a bot is shown', () => {
  it.each([
    [{ waiting: true, working: true, queued: 2 }, 'waiting'],
    [{ working: true, queued: 3, step: 'read_file: 창고.xlsx' }, 'working'],
    [{ working: true, step: 'search_web: 망원동 꽃집' }, 'working'],
    [{ working: true }, 'thinking'],
    [{ working: true, queued: 3 }, 'thinking'],
    [{ working: false, failed: true, unread: 1 }, 'blocked'],
    [{ working: true, failed: true }, 'thinking'],
    [{ working: false, step: 'open_page: https://example.com' }, 'idle'],
    [{ unread: 2 }, 'done'],
    [{ unread: 0 }, 'idle'],
    [{ queued: 1 }, 'idle'],
    [{ working: false, queued: 0 }, 'idle'],
    [{}, 'idle'],
  ] as const)('%o is %s', (bot, state) => {
    expect(botState(bot)).toBe(state)
    expect(BOT_STATES).toContain(state)
  })

  it('walks failure to blocked and back to idle on the next good turn, and an unseen result to done and back to idle once seen', () => {
    const walk = [{ working: true }, { working: true, step: 'search_web: 비 소식' }, { failed: true }, { working: true }, { unread: 1 }, {}]
    expect(walk.map(botState)).toEqual(['thinking', 'working', 'blocked', 'thinking', 'done', 'idle'])
  })

  it('a step line is any work line but a tool\'s returned result, the same test for the live turn and the row', () => {
    expect(['search_web: 망원동 꽃집', 'open_page: https://example.com', 'Checking the current page to continue the routine', '1/3: 표 만들기'].map(isStep)).toEqual([true, true, true, true])
    expect(['  <- search_web: 결과 세 개', '<- read_file: 내용'].map(isStep)).toEqual([false, false])
  })

  it('a row reads its state aloud and on hover, naming the step a working bot is on, and a friend\'s bot reads the same states from what its link stored', () => {
    expect(rowLabel(row({ queued: 2 }))).toMatch(/^이끼, \S.*2/)
    expect(rowLabel(row({ waiting: true, working: true }))).toBe(`이끼, ${t('presence.waiting')}`)
    expect(rowLabel(row({ working: true, unread: 1 }))).toMatch(new RegExp(`^이끼, ${t('bots.thinking')}, `))
    expect(rowLabel(row({ working: true, step: 'search_web: 망원동 꽃집' }))).toBe(`이끼, ${t('bots.stepSearchWeb', { arg: '망원동 꽃집' })}`)
    expect(rowLabel(row({ working: true, step: 'search_web: 망원동 꽃집', queued: 1 }))).toMatch(new RegExp(`^이끼, ${t('bots.stepSearchWeb', { arg: '망원동 꽃집' })}, \\S.*1`))
    expect(rowLabel(row({}))).toBe('이끼')
    expect(rowLabel(row({ kind: 'friend', working: true }))).toBe(`이끼, ${t('bots.thinking')}`)
    expect(rowLabel(row({ kind: 'friend', waiting: true }))).toBe(`이끼, ${t('presence.waiting')}`)
  })
})
