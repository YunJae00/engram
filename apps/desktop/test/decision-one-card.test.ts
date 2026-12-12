import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { DelegatedTaskDto } from '../src/shared/types.js'
import type { BotMessage } from '../src/renderer/src/lib/botThreads.js'

vi.mock('../src/renderer/src/api.js', () => ({ api: { tasksList: async () => [], onEvent: () => () => undefined } }))

const { choiceCommand, roomPin, seeReply } = await import('../src/renderer/src/components/Choices.js')
const { TaskApprovals } = await import('../src/renderer/src/components/TaskApprovals.js')
const { DecisionCards } = await import('../src/renderer/src/components/ThreadAsks.js')
const { held } = await import('../src/renderer/src/components/Leaving.js')
const { threadT } = await import('../src/renderer/src/lib/threadLang.js')
const { asksPerson } = await import('../src/shared/task-waits.js')

const asked = '반납은 어느 지점으로 할까요?'
const options = ['수원역점', '광교점', '동탄점']
const ASKED_AT = '2026-12-12T03:00:05.000Z'
type Extra = Partial<Pick<DelegatedTaskDto, 'approvals' | 'awaitingEmployees' | 'team' | 'log'>>
const task = (state: string, question?: string, extra: Extra = {}, id = 't1') => ({ id, botId: 'room', goal: '반납', turns: 0, createdAt: '', updatedAt: '', state, approvals: [], log: [{ at: ASKED_AT, line: 'Waiting for your answer' }], ...question ? { question } : {}, ...extra }) as DelegatedTaskDto
const gate = { id: 'g1', words: 'Delete memo', host: '', url: 'file:///work/memo.txt', at: ASKED_AT }
const LABELS = new Set([threadT('ko')('card.answerNeeded'), threadT('en')('card.answerNeeded')])

const pick = { draft: '', onPick: () => undefined, focusComposer: () => undefined }
const room = () => {
  let seen = {}
  return (messages: BotMessage[], busy: boolean, now: DelegatedTaskDto | null) => {
    const reply = seeReply(seen, now, messages)
    seen = reply.seen
    const pin = roomPin(messages, busy, now, reply.replied, false, pick)
    const nodes: ReactElement[] = [
      createElement(DecisionCards, { key: 'task', botId: 'room', held: { loaded: true, task: now }, ask: pin.slot, questionShown: pin.questionShown, failureShown: pin.failureShown }),
    ]
    return { ask: pin.ask, nodes }
  }
}
const sections = (nodes: ReactElement[]) => nodes.flatMap(node => [...renderToStaticMarkup(node).matchAll(/<section class="decision-card[^>]*>/g)].map(one => one[0]))
const cards = (nodes: ReactElement[]) => sections(nodes).length
const asking = (nodes: ReactElement[]) => sections(nodes).filter(tag => /data-testid="(decision-choice|task-approval-[^"]*)"/.test(tag) || LABELS.has(/aria-label="([^"]*)"/.exec(tag)?.[1] ?? '')).length

describe('choosing or typing an answer leaves the one card that asked, and no second card appears while the answer is sent', () => {
  const open: BotMessage[] = [{ role: 'user', text: '렌터카 반납 예약해줘', turn: 'u1' }, { role: 'assistant', text: asked, options, question: true }]
  const routes: [string, string][] = [
    ['click', options[0]!],
    ['Enter', options[choiceCommand('Enter', options.length, 1).pick!]!],
    ['number key', options[choiceCommand('3', options.length, -1).pick!]!],
    ['typed reply', '그냥 본점으로 해줘'],
  ]
  it.each(routes)('answered by %s', (_route, reply) => {
    const view = room()
    expect(cards(view(open, false, task('waiting', asked)).nodes)).toBe(1)
    const sent: BotMessage[] = [...open, { role: 'user', text: reply, turn: 'u2' }]
    const steps: [BotMessage[], boolean, DelegatedTaskDto][] = [
      [sent, true, task('waiting', asked)],
      [[...sent, { role: 'assistant', text: '', streaming: true }], true, task('waiting', asked)],
      [[...sent, { role: 'assistant', text: '그 지점으로', streaming: true }], true, task('waiting', asked)],
      [[...sent, { role: 'assistant', text: '그 지점으로 반납 잡을게요.' }], true, task('waiting', asked)],
      [[...sent, { role: 'assistant', text: '그 지점으로 반납 잡을게요.' }], true, task('running')],
      [[...sent, { role: 'assistant', text: '반납 예약했어요.' }], false, task('done')],
    ]
    const leaving = held(held([], [createElement('section', { key: asked })], () => true), [], () => true)
    expect(leaving.map(one => one.leaving)).toEqual([true])
    for (const [messages, busy, now] of steps) expect(leaving.length + cards(view(messages, busy, now).nodes)).toBe(1)
  })

  it('the job holding the open question shows no second card, whatever words the job kept for it', () => {
    for (const kept of [asked, `${asked}\n${options.join('\n')}`, `ASK: ${JSON.stringify({ question: asked, options })}`, '다른 말로 적힌 같은 질문']) {
      const { nodes, ask } = room()(open, false, task('waiting', kept))
      expect([cards(nodes), asking(nodes), ask.choice, ask.question]).toEqual([1, 1, true, false])
    }
  })
})

describe('a question is hidden only by a reply to that very ask', () => {
  const thread: BotMessage[] = [{ role: 'user', text: '렌터카 반납 예약해줘', turn: 'u1' }, { role: 'assistant', text: asked }]

  it('a new job asking the same words as one answered earlier still shows its card', () => {
    const view = room()
    expect(cards(view(thread, true, task('waiting', asked)).nodes)).toBe(1)
    const answered: BotMessage[] = [...thread, { role: 'user', text: '광교점', turn: 'u2' }, { role: 'assistant', text: '광교점으로 잡았어요.' }]
    expect(cards(view(answered, true, task('waiting', asked)).nodes)).toBe(0)
    expect(cards(view(answered, false, task('done')).nodes)).toBe(0)
    expect(cards(view(answered, false, task('waiting', asked, {}, 't2')).nodes)).toBe(1)
    expect(cards(view(answered, false, task('waiting', asked, { log: [{ at: '2026-12-12T03:09:00.000Z', line: 'Waiting for your answer' }] }, 't2')).nodes)).toBe(1)
  })

  it('a reply stored after the ask hides it even when the room opens after the reply was sent, and a reply stored before it does not', () => {
    const after: BotMessage[] = [...thread, { role: 'user', text: '광교점', at: '2026-12-12T03:00:09.000Z' }]
    const before: BotMessage[] = [...thread, { role: 'user', text: '광교점', at: '2026-12-12T03:00:01.000Z' }]
    expect(cards(room()(after, true, task('waiting', asked)).nodes)).toBe(0)
    expect(cards(room()(before, true, task('waiting', asked)).nodes)).toBe(1)
  })

  it('an unanswered question still shows its card while the bot is busy, also past a side remark, and so does a new question asked after a reply', () => {
    const view = room()
    expect(cards(view(thread, true, task('waiting', asked)).nodes)).toBe(1)
    expect(cards(view([...thread, { role: 'user', text: '참 영수증도 챙겨', aside: true }], true, task('waiting', asked)).nodes)).toBe(1)
    expect(cards(view([...thread, { role: 'user', text: '광교점', turn: 'u2' }], true, task('waiting', '반납 시간은 언제로 할까요?', { log: [{ at: '2026-12-12T03:01:00.000Z', line: 'Waiting for your answer' }] })).nodes)).toBe(1)
  })
})

describe('the room and the list read the same ask', () => {
  it('for every thread and job state the room shows exactly one card that asks the person when the ask says so, and none otherwise', () => {
    const threads: [string, BotMessage[], boolean][] = [
      ['quiet', [{ role: 'user', text: '반납 예약해줘' }, { role: 'assistant', text: '알겠어요.' }], false],
      ['choice', [{ role: 'user', text: '반납 예약해줘' }, { role: 'assistant', text: asked, options, question: true }], false],
      ['typed', [{ role: 'user', text: '반납 예약해줘' }, { role: 'assistant', text: asked, question: true }], false],
      ['wide', [{ role: 'user', text: '반납 예약해줘' }, { role: 'assistant', text: asked, options: ['가', '나', '다', '라', '마'], question: true }], false],
      ['plain', [{ role: 'user', text: '반납 예약해줘' }, { role: 'assistant', text: asked }], false],
      ['busy', [{ role: 'user', text: '반납 예약해줘' }, { role: 'assistant', text: '', streaming: true }], true],
      ['replied', [{ role: 'assistant', text: asked, question: true }, { role: 'user', text: '광교점', at: '2026-12-12T03:00:09.000Z' }], true],
    ]
    const parts = [undefined, 'waiting', 'done'] as const
    const wrong: string[] = []
    for (const [name, messages, busy] of threads) for (const state of ['queued', 'running', 'waiting', 'done', 'failed', 'stopped']) for (const question of [undefined, asked]) for (const approve of [false, true]) for (const part of parts) for (const awaiting of [false, true]) {
      const now = task(state, question, { ...approve ? { approvals: [gate] } : {}, ...part ? { team: { members: [{ parentId: null, state: part }] } } : {}, ...awaiting ? { awaitingEmployees: true } : {} })
      const { ask, nodes } = room()(messages, busy, now)
      const shown = asking(nodes)
      if (shown !== (asksPerson(ask) ? 1 : 0)) wrong.push(`${name}/${state}/${question ? 'q' : '-'}/${approve ? 'a' : '-'}/${part ?? '-'}/${awaiting ? 'w' : '-'}: ${shown}`)
    }
    expect(wrong).toEqual([])
  })

  it('a choice never stands beside a real approval: while the job has one open, the approval is the only card that asks', () => {
    const choice: BotMessage[] = [{ role: 'user', text: '메모 파일 지워줘' }, { role: 'assistant', text: '메모 파일을 지울까요?', options: ['지워요', '그대로 둬요'], question: true }]
    for (const state of ['running', 'waiting']) {
      const { ask, nodes } = room()(choice, false, task(state, undefined, { approvals: [gate] }))
      expect([ask.choice, ask.approvals, asking(nodes)]).toEqual([false, true, 1])
      expect(sections(nodes).join('')).toContain('data-testid="task-approval-g1"')
      expect(sections(nodes).join('')).not.toContain('decision-choice')
    }
    expect(room()(choice, false, task('waiting', undefined, { approvals: [{ ...gate, answer: 'decline' }] })).ask.choice).toBe(true)
  })
})

describe('a plain question becoming a choice is one card in one place', () => {
  const capture = (messages: BotMessage[], busy: boolean, now: DelegatedTaskDto | null, seen: { current: ReturnType<typeof seeReply>['seen'] }) => {
    const reply = seeReply(seen.current, now, messages)
    seen.current = reply.seen
    const pin = roomPin(messages, busy, now, reply.replied, false, pick)
    let out: ReactElement | null = null
    const Probe = () => { out = DecisionCards({ botId: 'room', held: { loaded: true, task: now }, ask: pin.slot, questionShown: pin.questionShown, failureShown: pin.failureShown }); return out }
    renderToStaticMarkup(createElement(Probe))
    return Children.toArray((out as unknown as ReactElement<{ children?: ReactNode }>).props.children).filter(isValidElement)
  }

  it('the job asking while the reply streams, then the same ask arriving with options, never leaves or redraws the card, and it leaves only once answered', () => {
    const seen = { current: {} }
    const user: BotMessage = { role: 'user', text: '독서 모임 장소 잡아줘', turn: 'u1' }
    const steps: [string, BotMessage[], boolean, DelegatedTaskDto, number][] = [
      ['streaming', [user, { role: 'assistant', text: '', streaming: true }], true, task('waiting', asked), 1],
      ['words in', [user, { role: 'assistant', text: asked, streaming: true }], true, task('waiting', asked), 1],
      ['choice', [user, { role: 'assistant', text: asked, options, question: true }], false, task('waiting', asked), 1],
      ['other words', [user, { role: 'assistant', text: '어디서 모일까요?', options, question: true }], false, task('waiting', asked), 1],
    ]
    let shown: ReturnType<typeof held> = []
    for (const [name, messages, busy, now, count] of steps) {
      const now$ = capture(messages, busy, now, seen)
      shown = held(shown, now$, () => true)
      expect([name, shown.length, shown.some(one => one.leaving)]).toEqual([name, count, false])
      expect([name, shown[0]!.key]).toEqual([name, '.1'])
      expect(renderToStaticMarkup(createElement('div', null, now$))).toContain('data-testid="decision-choice"')
    }
    const answered = capture([...steps[2]![1], { role: 'user', text: options[1]!, turn: 'u2' }], true, task('waiting', asked), seen)
    expect(renderToStaticMarkup(createElement('div', null, answered))).not.toContain('data-testid="decision-choice"')
  })

  it('a waiting part of a job still running shows the part\'s own question in that same place', () => {
    const part = task('running', undefined, { team: { members: [{ parentId: null, state: 'waiting', result: '책은 몇 권 준비할까요?' }] } } as Extra)
    const nodes = capture([{ role: 'user', text: '독서 모임 준비해줘' }, { role: 'assistant', text: '서연한테 맡겼어요.' }], false, part, { current: {} })
    expect(nodes.map(one => String(one.key))).toEqual(['.1'])
    expect(renderToStaticMarkup(createElement('div', null, nodes))).toContain('책은 몇 권 준비할까요?')
  })
})

describe('the approval card shows exactly what the base rule shows for the same inputs', () => {
  const base = (now: DelegatedTaskDto, questionShown: string | undefined, failureShown: boolean) => {
    const pending = now.approvals.filter(a => !a.answer)
    const waitingOnTeam = now.state === 'waiting' && !now.question && !pending.length && now.awaitingEmployees === true
    const hidden = !['running', 'waiting', 'failed'].includes(now.state)
      || (now.state === 'failed' && (failureShown || questionShown !== undefined))
      || (!!now.question && now.question.trim() === (questionShown ?? '').trim())
      || (now.state === 'running' && !pending.length)
      || waitingOnTeam
    return hidden ? 0 : !pending.length || !!now.question ? 1 : pending.length
  }
  it('over every job state, question, approval, team wait and shown text, with no choice in the room', () => {
    const wrong: string[] = []
    for (const state of ['queued', 'running', 'waiting', 'done', 'failed', 'stopped']) for (const question of [undefined, asked]) for (const approve of [0, 1, 2]) for (const awaiting of [false, true]) for (const shownText of [undefined, asked, '다른 말']) for (const failureShown of [false, true]) {
      const now = task(state, question, { approvals: [gate, { ...gate, id: 'g2' }].slice(0, approve), ...awaiting ? { awaitingEmployees: true } : {} })
      const html = renderToStaticMarkup(createElement(TaskApprovals, { botId: 'room', held: { loaded: true, task: now }, ...shownText === undefined ? {} : { questionShown: shownText }, failureShown }))
      const drawn = sections([createElement('div', { dangerouslySetInnerHTML: { __html: html } })]).length
      if (drawn !== base(now, shownText, failureShown)) wrong.push(`${state}/${question ? 'q' : '-'}/${approve}/${awaiting ? 'w' : '-'}/${shownText ?? '-'}/${failureShown ? 'f' : '-'}: ${drawn}`)
    }
    expect(wrong).toEqual([])
  })
})

it('an open choice and a pending approval keep their own cards', () => {
  const ask = { question: '배송은 어디로 할까요?', options: ['집', '사무실'], ...pick }
  const now = task('waiting', undefined, { approvals: [gate] })
  const html = renderToStaticMarkup(createElement(DecisionCards, { botId: 'room', held: { loaded: true, task: now }, ask, questionShown: undefined, failureShown: false }))
  expect(html.match(/data-testid="decision-choice"/g)).toHaveLength(1)
  expect(html.match(/data-testid="task-approval-g1"/g)).toHaveLength(1)
  expect(html.match(/<section class="decision-card/g)).toHaveLength(2)
})
