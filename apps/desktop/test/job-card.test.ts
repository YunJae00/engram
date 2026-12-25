import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: () => () => undefined, roomJobs: async () => ({ jobs: [] }) } }))
import { countsUnread, jobFacts, listRows, listTasks } from 'core'
import { BotMessages } from '../src/renderer/src/components/BotMessages.js'
import type { BotMessage } from '../src/renderer/src/lib/botThreads.js'
import { cardRows } from '../src/renderer/src/lib/sentTurn.js'
import { rowLine } from '../src/renderer/src/list/rowLine.js'
import { t } from '../src/renderer/src/i18n.js'
import { roomJobs } from '../src/main/room-jobs.js'
import { turnArrival } from '../src/main/arrivals.js'
import { endPartStep, notePartStep, onPartStep, partLine, partStep } from '../src/main/turn-state.js'
import type { RoomJobsDto, RoomPartDto, RoomPartState } from '../src/shared/ipc-types-1.js'
import { handedBack, peerDesk, said } from './peer-desk.js'

const CREW = ['보리', '수수', '기장', '메밀', '귀리']
const at = (second: number): string => new Date(Date.UTC(2026, 11, 25, 3, 0, second)).toISOString()
const who = (name: string) => ({ id: `b-${name}`, name })
const mark = (name: string, part: string, second: number, state: RoomPartState = 'running'): BotMessage => ({ role: 'assistant', text: '', at: at(second), key: `sent:j7:b-${name}`, sent: { job: 'j7', parts: [part], to: who(name), state } })
const piece = (name: string, index: number, state: RoomPartState, more: Partial<RoomPartDto> = {}): RoomPartDto => ({ id: `p${index}`, brief: `${name} 밭 고랑 길이 재기`, covers: `${name} 밭 고랑`, state, receiver: who(name), ...more })
const thread = (marks: BotMessage[], tail: BotMessage[] = []): BotMessage[] => [{ role: 'user', text: '밭 다섯 군데 고랑 길이 좀 재 줘', at: at(0) }, { role: 'assistant', text: '다섯이 한 군데씩 잴게요.', at: at(1), key: 'first:t1' }, ...marks, ...tail]
const draw = (messages: BotMessage[], jobs: RoomJobsDto = { jobs: [] }): string => renderToStaticMarkup(createElement(BotMessages, { scope: 'b-lead', messages, busy: false, workLines: [], jobs }))
const count = (html: string, id: string): number => html.match(new RegExp(`data-testid="${id}"`, 'g'))?.length ?? 0
const words = (html: string): string => html.replace(/<[^>]+>/g, ' ')

describe('one job card per job', () => {
  it.each<[RoomPartState[], string]>([
    [['queued', 'queued', 'queued', 'queued', 'queued'], '5명 중 0명 끝났어요'],
    [['done', 'running', 'done', 'queued', 'running'], '5명 중 2명 끝났어요'],
    [['done', 'partial', 'failed', 'stopped', 'waiting'], '5명 중 4명 끝났어요'],
    [['done', 'done', 'done', 'done', 'done'], '5명 중 5명 끝났어요'],
  ])('five parts in states %j draw one card with five rows headed "%s"', (states, head) => {
    const html = draw(thread(CREW.map((name, index) => mark(name, `p${index}`, 2 + index))), { jobs: [{ id: 'j7', parts: CREW.map((name, index) => piece(name, index, states[index]!)) }] })
    expect(count(html, 'job-card')).toBe(1)
    expect(count(html, 'job-row')).toBe(5)
    expect(/data-testid="job-head"[^>]*>([^<]*)</.exec(html)?.[1]).toBe(head)
    expect([...html.matchAll(/data-testid="job-row" data-part="[^"]*" data-state="([^"]*)"/g)].map(found => found[1])).toEqual(states)
    expect(words(html)).not.toMatch(/맡겼어요|j7|p\d|b-보리/)
  })

  it('a step label on a row is chosen by the kind alone, so a query, an address or English can never show', () => {
    const kinds = ['search_web', 'open_page', 'read_open_page', 'read_pages', 'hand_back', 'press', 'type_text', 'brand_new_kind', 'said', 'note', 'desk_set', 'find_files']
    for (const step of kinds) {
      const html = draw(thread([mark('보리', 'p0', 2)]), { jobs: [{ id: 'j7', parts: [piece('보리', 0, 'running', { step })] }] })
      const label = /data-testid="job-step">([^<]*)</.exec(html)?.[1] ?? ''
      expect(label, step).toMatch(/[가-힣]/)
      expect(label, step).not.toMatch(/[“”"'()]|https?:|[A-Za-z]{4,}/)
    }
    const html = draw(thread([mark('보리', 'p0', 2)]), { jobs: [{ id: 'j7', parts: [piece('보리', 0, 'running', { step: 'search_web' })] }] })
    expect(/data-testid="job-step">([^<]*)</.exec(html)?.[1]).toBe('검색하는 중')
  })

  it('an unnamed helper is a row of its own with its step, and a part passed on is a row indented under the part that passed it', () => {
    const jobs: RoomJobsDto = { jobs: [{ id: 'j7', parts: [
      { id: 'h1', brief: '모종 값 찾기', state: 'running', helper: 1, step: 'open_page' },
      { id: 'h2', brief: '거름 값 찾기', state: 'done', helper: 2 },
      piece('수수', 2, 'done', { children: [piece('메밀', 0, 'running', { step: 'search_web' })] }),
      piece('기장', 3, 'running', { under: 'p2' }),
    ] }] }
    const rows = cardRows([], jobs.jobs[0])
    expect(rows.map(row => [row.who?.name ?? `helper ${row.helper}`, row.depth, row.state])).toEqual([['helper 1', 0, 'running'], ['helper 2', 0, 'done'], ['수수', 0, 'done'], ['기장', 1, 'running'], ['메밀', 1, 'running']])
    const html = draw(thread([{ role: 'assistant', text: '', at: at(2), key: 'sent:j7:helpers', sent: { job: 'j7', parts: ['h1', 'h2'], helpers: 2, state: 'running' } }]), jobs)
    expect(count(html, 'job-card')).toBe(1)
    expect(words(html)).toContain('도우미 1')
    expect(words(html)).toContain('도우미 2')
    expect(words(html)).toContain('→ 메밀')
    expect(words(html)).toContain('→ 기장')
    expect(count(html, 'job-step')).toBe(2)
    expect(/data-testid="job-head"[^>]*>([^<]*)</.exec(html)?.[1]).toBe('4명 중 2명 끝났어요')
  })

  it('a part added later is a new row on the same card where the first item was stored, and a restart draws the same card from the stored rows alone', () => {
    const first = [mark('보리', 'p0', 2), mark('수수', 'p1', 3)], later = mark('기장', 'p2', 40)
    const tail: BotMessage[] = [{ role: 'user', text: '아 옆 밭도 하나 더 재 줘', at: at(30) }, { role: 'assistant', text: '기장한테 옆 밭도 맡길게요.', at: at(31) }, later]
    const jobs: RoomJobsDto = { jobs: [{ id: 'j7', parts: ['보리', '수수', '기장'].map((name, index) => piece(name, index, index ? 'running' : 'done')) }] }
    const html = draw(thread(first, tail), jobs)
    expect(count(html, 'job-card')).toBe(1)
    expect(count(html, 'job-row')).toBe(3)
    expect(html.indexOf('data-testid="job-card"')).toBeLessThan(html.indexOf('아 옆 밭도 하나 더 재 줘'))
    expect(html.indexOf('<span class="job-name">기장</span>')).toBeLessThan(html.indexOf('아 옆 밭도 하나 더 재 줘'))
    expect(html).toContain('data-turn="sent:j7:b-보리"')
    const stored = thread([mark('보리', 'p0', 2, 'done'), mark('수수', 'p1', 3, 'failed')], [...tail.slice(0, 2), { ...later, sent: { ...later.sent!, state: 'stopped' } }])
    const again = draw(stored)
    expect(count(again, 'job-card')).toBe(1)
    expect([...again.matchAll(/data-testid="job-row" data-part="[^"]*" data-state="([^"]*)"/g)].map(found => found[1])).toEqual(['done', 'failed', 'stopped'])
    expect(again).toContain('data-turn="sent:j7:b-보리"')
    expect(/data-testid="job-head"[^>]*>([^<]*)</.exec(again)?.[1]).toBe('3명 중 3명 끝났어요')
  })
})

describe('the step a part is on', () => {
  const key = 'job-x/part-y'
  afterEach(() => { vi.useRealTimers(); endPartStep(key); onPartStep(() => undefined) })

  it('ten step events inside one second change the label once, and the last kind shows when two seconds are up', () => {
    vi.useFakeTimers()
    let changes = 0
    onPartStep(() => { changes++ })
    notePartStep(key, 'search_web: 고랑 간격 "권장"')
    for (let n = 0; n < 9; n++) { vi.advanceTimersByTime(100); notePartStep(key, n % 2 ? 'open_page: https://farm.example/rows' : 'read_open_page: ') }
    expect(changes).toBe(1)
    expect(partStep(key)).toBe('search_web')
    vi.advanceTimersByTime(1099)
    expect(changes).toBe(1)
    vi.advanceTimersByTime(1)
    expect(changes).toBe(2)
    expect(partStep(key)).toBe('read_open_page')
    expect(partLine(key)).toBe('read_open_page: ')
    notePartStep(key, 'open_page: https://farm.example/rows')
    notePartStep(key, 'search_web: 두 번째')
    vi.advanceTimersByTime(1999)
    expect(partStep(key)).toBe('read_open_page')
    vi.advanceTimersByTime(1)
    expect(partStep(key)).toBe('search_web')
    expect(changes).toBe(3)
    vi.advanceTimersByTime(5000)
    notePartStep(key, 'hand_back: ')
    expect(partStep(key)).toBe('hand_back')
    expect(changes).toBe(4)
  })

  it('keeps only the kind of a step: a tool result, a sentence and a numbered line set nothing', () => {
    for (const line of ['  <- search_web: 결과 셋', '고랑부터 재 볼게요.', '2/3: 표 만들기']) notePartStep(key, line)
    expect(partStep(key)).toBeUndefined()
    notePartStep(key, 'search_web: 밭 고랑 "30cm" https://farm.example')
    expect(partStep(key)).toBe('search_web')
  })

  it('a named teammate\'s step reaches its row in the asking room and the lead\'s context, and a teammate it asked is a child of its row', async () => {
    let free = (): void => undefined
    const busy = new Promise<void>(open => { free = open })
    const desk = await peerDesk(['솔매', '여울', '가온'], async step => {
      if (step.extra?.report) return said('여울이 재 왔어요.')
      if (step.extra?.peer && step.bot === '가온') { notePartStep(step.extra.peer.at, 'open_page: https://farm.example/rows'); await busy; return handedBack('고랑은 서른 뼘이에요') }
      if (step.extra?.peer) {
        notePartStep(step.extra.peer.at, 'search_web: 윗밭 고랑 "길이"')
        await step.use('ask_teammate', { who: '가온', question: '윗밭 고랑 몇 뼘인지 알아?' })
        await busy
        return handedBack('윗밭 고랑은 서른 뼘이에요')
      }
      await step.use('assign', { ask: '윗밭 고랑', parts: [{ who: '여울', brief: '윗밭 고랑 길이 재기' }] })
      return said('여울한테 맡겼어요.')
    })
    try {
      await desk.chat('솔매', '윗밭 고랑 길이 여울한테 재 달라고 해')
      const lead = desk.bots['솔매']!.id
      await vi.waitFor(async () => expect(roomJobs(await listTasks(desk.paths), lead).jobs[0]?.parts[0]?.children?.[0]?.step).toBe('open_page'))
      const tasks = await listTasks(desk.paths), [part] = roomJobs(tasks, lead).jobs[0]!.parts
      expect(part).toMatchObject({ receiver: { name: '여울' }, state: 'running', step: 'search_web', children: [{ receiver: { name: '가온' }, state: 'running', step: 'open_page' }] })
      expect(roomJobs(tasks, lead).jobs).toHaveLength(1)
      expect(jobFacts(tasks, lead, new Date(), (task, id) => partStep(`${task}/${id}`))).toContain('now on "search_web"')
      expect(JSON.stringify(roomJobs(tasks, lead))).not.toMatch(/farm\.example|"길이"|윗밭 고랑 "/)
    } finally { free() }
    await desk.idle()
    const done = roomJobs(await listTasks(desk.paths), desk.bots['솔매']!.id).jobs[0]!.parts[0]!
    expect(done.step).toBeUndefined()
    expect(done.children?.[0]?.step).toBeUndefined()
  })

  it('the app notes a teammate\'s step under its part from the same step callback that feeds the live line', () => {
    const ipc = readFileSync(new URL('../src/main/ipc.ts', import.meta.url), 'utf8')
    expect(ipc).toContain("broadcast({ type: 'bot:step', channel, line })\n          if (turn?.peer) notePartStep(turn.peer.at, line)")
    expect(ipc).toContain("onPartStep(() => broadcast({ type: 'tasks:changed' }))")
  })
})

describe('a request another bot left in a room', () => {
  it('is no arrival for the person: no unread count, no notification, and the list row reads the caption instead of the brief', () => {
    const request = { role: 'user' as const, text: '아랫밭 물꼬 막힌 데 찾아봐 줘', at: at(5), by: { id: 'b-lead', name: '솔매' } }
    expect(countsUnread(request)).toBe(false)
    expect(turnArrival('b-여울', request)).toBeUndefined()
    const row = listRows({ bots: [{ id: 'b-여울', name: '여울', createdAt: at(0), turns: [request] }], friends: [], circle: [], working: [], seen: {}, since: at(0) }).people[0]!.rows[0]!
    expect(row.unread).toBe(0)
    expect(rowLine(row)).toBe(t('request.from', { name: '솔매' }))
    expect(rowLine(row)).not.toContain('물꼬')
    const answered = listRows({ bots: [{ id: 'b-여울', name: '여울', createdAt: at(0), turns: [request, { role: 'assistant', text: '물꼬는 둑 아래에서 막혔어요.', at: at(9) }] }], friends: [], circle: [], working: [], seen: {}, since: at(0) }).people[0]!.rows[0]!
    expect(answered.unread).toBe(1)
  })
})
