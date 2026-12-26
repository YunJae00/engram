import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: () => () => undefined, roomJobs: async () => ({ jobs: [] }) } }))
import { countsUnread, jobFacts, listRows, listTasks } from 'core'
import { BotMessages } from '../src/renderer/src/components/BotMessages.js'
import type { BotMessage } from '../src/renderer/src/lib/botThreads.js'
import { cardRows, roomActivity, type RoomWork } from '../src/renderer/src/lib/sentTurn.js'
import { ActivityLine } from '../src/renderer/src/components/ActivityLine.js'
import { threadT } from '../src/renderer/src/lib/threadLang.js'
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
const draw = (messages: BotMessage[], jobs: RoomJobsDto = { jobs: [] }): string => renderToStaticMarkup(createElement(BotMessages, { scope: 'b-lead', messages, busy: false, jobs }))
const count = (html: string, id: string): number => html.match(new RegExp(`data-testid="${id}"`, 'g'))?.length ?? 0
const words = (html: string): string => html.replace(/<[^>]+>/g, ' ')

describe('a job at work draws nothing in the chat, and a card only for a part the person has to act on', () => {
  it.each<[RoomPartState[], RoomPartState[]]>([
    [['queued', 'queued', 'queued', 'queued', 'queued'], []],
    [['done', 'running', 'done', 'queued', 'running'], []],
    [['done', 'partial', 'failed', 'stopped', 'waiting'], ['failed', 'waiting']],
    [['done', 'done', 'done', 'done', 'done'], []],
  ])('five parts in states %j draw rows only for %j, with no head line, step or typing row', (states, rows) => {
    const html = draw(thread(CREW.map((name, index) => mark(name, `p${index}`, 2 + index))), { jobs: [{ id: 'j7', parts: CREW.map((name, index) => piece(name, index, states[index]!, { step: 'search_web' })) }] })
    expect(count(html, 'job-card')).toBe(rows.length ? 1 : 0)
    expect([...html.matchAll(/data-testid="job-row" data-part="[^"]*" data-state="([^"]*)"/g)].map(found => found[1])).toEqual(rows)
    for (const gone of ['job-head', 'job-step', 'bots-typing', 'activity-label', 'request-steps']) expect(count(html, gone), gone).toBe(0)
    expect(words(html)).not.toMatch(/검색하는 중|끝났어요|맡겼어요|j7|p\d|b-보리/)
  })

  it('a failed part says why once with its control, a failed helper is a row under the card\'s own words, and a part passed on is indented under the part that passed it', () => {
    const jobs: RoomJobsDto = { jobs: [{ id: 'j7', parts: [
      { id: 'h1', brief: '모종 값 찾기', state: 'failed', helper: 1, cause: 'page-tool' },
      { id: 'h2', brief: '거름 값 찾기', state: 'done', helper: 2 },
      piece('수수', 2, 'failed', { cause: 'timed-out', retry: true, children: [piece('메밀', 0, 'failed')] }),
      piece('기장', 3, 'running', { under: 'p2' }),
    ] }] }
    expect(cardRows(jobs.jobs[0]).map(row => [row.who?.name ?? `helper ${row.helper}`, row.depth, row.state])).toEqual([['helper 1', 0, 'failed'], ['helper 2', 0, 'done'], ['수수', 0, 'failed'], ['기장', 1, 'running'], ['메밀', 1, 'failed']])
    expect(cardRows(undefined)).toEqual([])
    const html = draw(thread([{ role: 'assistant', text: '', at: at(2), key: 'sent:j7:helpers', sent: { job: 'j7', parts: ['h1', 'h2'], helpers: 2, state: 'running' } }]), jobs)
    expect(count(html, 'job-card')).toBe(1)
    expect(words(html)).toContain('도우미 1')
    expect(words(html)).not.toContain('도우미 2')
    expect(words(html)).toContain('→ 메밀')
    expect(count(html, 'job-cause')).toBe(3)
    expect(count(html, 'job-retry')).toBe(1)
  })

  it('the card sits where the job\'s first item was stored, and stored rows alone draw none', () => {
    const first = [mark('보리', 'p0', 2), mark('수수', 'p1', 3)]
    const tail: BotMessage[] = [{ role: 'user', text: '아 옆 밭도 하나 더 재 줘', at: at(30) }, { role: 'assistant', text: '기장한테 옆 밭도 맡길게요.', at: at(31) }, mark('기장', 'p2', 40)]
    const html = draw(thread(first, tail), { jobs: [{ id: 'j7', parts: ['보리', '수수', '기장'].map((name, index) => piece(name, index, index === 2 ? 'failed' : 'done')) }] })
    expect(count(html, 'job-card')).toBe(1)
    expect(html.indexOf('<span class="job-name">기장</span>')).toBeLessThan(html.indexOf('아 옆 밭도 하나 더 재 줘'))
    expect(html).toContain('data-turn="sent:j7:b-보리"')
    expect(count(draw(thread(first, tail)), 'job-card')).toBe(0)
  })
})

describe('the status line above the input', () => {
  const ko = threadT('ko'), names = new Map(CREW.map(name => [`b-${name}`, name]))
  const work = (parts: RoomPartDto[], more: Partial<RoomWork> = {}): RoomWork => ({ busy: false, workLines: [], awaitingModel: false, speakers: {}, makers: [], jobs: { jobs: [{ id: 'j7', parts }] }, ...more })
  const asked = thread([mark('보리', 'p0', 2)]), lead = { id: 'b-lead', name: '이랑' }

  it('names one bot with what it is on, two bots by name and three or more as the first and a count', () => {
    expect(roomActivity(ko, asked, work([]), lead, names)).toBeNull()
    expect(roomActivity(ko, asked, work([], { busy: true }), lead, names)).toEqual({ names: '이랑', label: '입력 중' })
    expect(roomActivity(ko, asked, work([], { busy: true, workLines: ['search_web: 고랑 간격'] }), lead, names)).toEqual({ names: '이랑', label: '“고랑 간격” 검색하는 중' })
    expect(roomActivity(ko, asked, work([piece('보리', 0, 'running')]), lead, names)).toEqual({ names: '보리', label: '작업 중' })
    expect(roomActivity(ko, asked, work([piece('보리', 0, 'running', { step: 'open_page' })]), lead, names)).toEqual({ names: '보리', label: '페이지 여는 중' })
    expect(roomActivity(ko, asked, work([piece('보리', 0, 'running'), piece('수수', 1, 'running'), piece('기장', 2, 'done')]), lead, names)).toEqual({ names: '보리, 수수', label: '작업 중' })
    expect(roomActivity(ko, asked, work(CREW.map((name, index) => piece(name, index, 'running'))), lead, names)).toEqual({ names: '보리 외 4명', label: '작업 중' })
    expect(roomActivity(ko, asked, work([{ id: 'h1', brief: '모종 값', state: 'running', helper: 1 }]), lead, names)).toEqual({ names: '도우미 1', label: '작업 중' })
    expect(roomActivity(threadT('en'), asked, work(CREW.map((name, index) => piece(name, index, 'running'))), lead, names)).toEqual({ names: '보리 and 4 more', label: 'is working' })
  })

  it('a step is told by its kind alone, so a query of a part, an address or English can never show', () => {
    for (const step of ['search_web', 'open_page', 'read_open_page', 'read_pages', 'hand_back', 'press', 'type_text', 'brand_new_kind', 'said', 'note', 'desk_set', 'find_files']) {
      const { label } = roomActivity(ko, asked, work([piece('보리', 0, 'running', { step })]), lead, names)!
      expect(label, step).toMatch(/[가-힣]/)
      expect(label, step).not.toMatch(/[“”"'()]|https?:|[A-Za-z]{4,}/)
    }
  })

  it('in a teammate\'s own room only that teammate is named, with the step of its part, never its siblings; group speakers are named while they type', () => {
    const parts = [piece('보리', 0, 'running', { step: 'search_web' }), piece('수수', 1, 'running')]
    const theirs: BotMessage[] = [{ role: 'user', text: '보리 밭 고랑 길이 재기', by: lead, job: 'j7', part: 'p0', at: at(2) }]
    expect(roomActivity(ko, theirs, work(parts, { busy: true }), { id: 'b-보리', name: '보리' }, names)).toEqual({ names: '보리', label: '검색하는 중' })
    const room: BotMessage[] = [{ role: 'user', text: '다들 점심 뭐 먹어?', at: at(1) }, { role: 'assistant', text: '', streaming: true, by: { id: 'b-수수', name: '수수' } }, { role: 'assistant', text: '', streaming: true, by: { id: 'b-기장', name: '기장' } }]
    expect(roomActivity(ko, room, work([]), undefined, names)).toEqual({ names: '수수, 기장', label: '입력 중' })
  })

  it('is one line in a slot kept above the input, outside the thread, that never changes the layout and moves by opacity and transform only', () => {
    const html = renderToStaticMarkup(createElement(ActivityLine, { now: { names: '보리 외 4명', label: '작업 중' } }))
    expect(html).toBe('<div class="activity-slot"><p class="activity-line" data-testid="bots-typing" role="status"><span class="activity-dots" aria-hidden="true"><i></i><i></i><i></i></span><b class="activity-names" data-testid="activity-names">보리 외 4명</b> <span class="activity-label" data-testid="activity-label">작업 중</span></p></div>')
    expect(renderToStaticMarkup(createElement(ActivityLine, { now: null }))).toBe('<div class="activity-slot"></div>')
    const css = readFileSync(new URL('../src/renderer/src/room.css', import.meta.url), 'utf8'), rule = (selector: string): string => new RegExp(`^${selector.replace(/[.[\]']/g, '\\$&')} \\{([^}]*)\\}`, 'm').exec(css)?.[1] ?? ''
    expect(rule('.activity-slot')).toMatch(/position: absolute;.*bottom: 100%;.*height: var\(--space-6\);/)
    expect(rule('.activity-line')).toMatch(/white-space: nowrap;.*animation: enter-up /)
    expect(rule(".activity-line[data-motion='exit']")).toContain('animation: fade-out ')
    expect(rule('.activity-names')).toMatch(/font-weight: 600;.*text-overflow: ellipsis;/)
    expect(rule('.activity-label')).toContain('text-overflow: ellipsis;')
    expect(readFileSync(new URL('../src/renderer/src/motion.css', import.meta.url), 'utf8')).toMatch(/@keyframes dot-wave \{[^@]*transform: translateY/)
    const composer = readFileSync(new URL('../src/renderer/src/components/BotComposer.tsx', import.meta.url), 'utf8')
    expect(composer).toMatch(/<div className="bots-write">\s*<ActivityLine now=\{activity\} \/>\s*<ChatComposer/)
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
