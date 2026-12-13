import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { DelegatedTaskDto } from '../src/shared/types.js'
import type { BotMessage } from '../src/renderer/src/lib/botThreads.js'

vi.mock('../src/renderer/src/api.js', () => ({ api: { tasksList: async () => [], onEvent: () => () => undefined } }))

const { choiceCommand, decisionCardEligible, decisionPlacement, roomPin, seeReply } = await import('../src/renderer/src/components/Choices.js')
const { OpenChoice } = await import('../src/renderer/src/components/DecisionCards.js')
const { held } = await import('../src/renderer/src/components/Leaving.js')
const { asksPerson } = await import('../src/shared/task-waits.js')

const asked = '반납은 어느 지점으로 할까요?'
const options = ['수원역점', '광교점', '동탄점']
const at = '2026-12-12T03:00:05.000Z'
const task = (state: string, question?: string, extra: Partial<DelegatedTaskDto> = {}, id = 't1') => ({ id, botId: 'room', goal: '반납', turns: 0, createdAt: '', updatedAt: '', state, approvals: [], log: [{ at, line: 'Waiting for your answer' }], ...question ? { question } : {}, ...extra }) as DelegatedTaskDto
const approval = { id: 'g1', words: 'Delete memo', host: '', url: 'file:///work/memo.txt', at }
const pick = { draft: '', onPick: () => undefined, focusComposer: () => undefined }
const open: BotMessage[] = [{ role: 'user', text: '렌터카 반납 예약해줘', turn: 'u1' }, { role: 'assistant', text: asked, options, question: true }]
const placed = (messages: BotMessage[], busy: boolean, current: DelegatedTaskDto | null, replied = false, gate = false) => {
  const pin = roomPin(messages, busy, current, replied, gate, pick)
  return { pin, place: decisionPlacement(pin.slot, current, gate) }
}
const choiceHtml = (ask: ReturnType<typeof placed>['pin']['slot']) => renderToStaticMarkup(createElement(OpenChoice, { botId: 'room', ask }))

describe('one decision surface', () => {
  it.each([
    ['offered options', open, null, false, true],
    ['plain question', [{ role: 'assistant', text: '몇 분 오세요?', question: true }] as BotMessage[], null, false, false],
    ['empty options', [{ role: 'assistant', text: '몇 분 오세요?', question: true, options: [] }] as BotMessage[], null, false, false],
    ['answered question', [...open, { role: 'user', text: options[0]! }] as BotMessage[], null, false, false],
    ['repeated question', [{ role: 'assistant', text: asked, options, question: true }] as BotMessage[], null, false, true],
    ['approval present', open, task('waiting', undefined, { approvals: [approval] }), false, false],
    ['gate present', open, null, true, false],
  ] as const)('%s has a choice card only for an open offered choice', (_name, messages, current, gate, expected) => {
    const pin = roomPin(messages, false, current, false, gate, pick)
    expect(!!pin.slot).toBe(expected)
    expect(decisionCardEligible(messages.at(-1), pin.ask)).toBe(expected)
  })

  it.each([
    ['open choice only', true, false, { thread: false, choice: true }],
    ['approval only', false, true, { thread: true, choice: false }],
    ['both still open', true, true, { thread: true, choice: true }],
    ['answered choice', false, false, { thread: true, choice: false }],
    ['question asked again', true, false, { thread: false, choice: true }],
  ])('%s uses the approval path only when the approval is present', (_name, openChoice, openApproval, expected) => {
    const slot = openChoice ? placed(open, false, null).pin.slot : undefined
    const current = openApproval ? task('waiting', undefined, { approvals: [approval] }) : null
    expect(decisionPlacement(slot, current, false)).toEqual(expected)
  })

  it.each([
    ['open choice only', open, null, false, false, false, true],
    ['approval only', [{ role: 'assistant', text: '확인해 주세요.' }] as BotMessage[], task('waiting', undefined, { approvals: [approval] }), false, false, true, false],
    ['approval over an offered choice', open, task('waiting', undefined, { approvals: [approval] }), false, false, true, false],
    ['answered choice', [...open, { role: 'user', text: options[0]!, turn: 'u2' }] as BotMessage[], null, true, false, true, false],
    ['repeated question in a new job', [{ role: 'assistant', text: asked }, { role: 'user', text: options[0]!, turn: 'u2' }, { role: 'assistant', text: '잡았어요.' }] as BotMessage[], task('waiting', asked, {}, 't2'), false, false, false, true],
  ] as const)('%s separates the choice from the approval path', (_name, messages, current, busy, gate, thread, choice) => {
    const actual = placed(messages, busy, current, false, gate)
    expect(actual.place).toEqual({ thread, choice })
  })

  it.each([
    ['click', options[0]!],
    ['Enter', options[choiceCommand('Enter', options.length, 1).pick!]!],
    ['number key', options[choiceCommand('3', options.length, -1).pick!]!],
    ['typed reply', '그냥 본점으로 해줘'],
  ])('answered by %s closes the choice while the old job catches up', (_route, answer) => {
    const first = placed(open, false, task('waiting', asked))
    expect([first.place.thread, first.place.choice]).toEqual([false, true])
    expect(choiceHtml(first.pin.slot)).toContain('data-testid="decision-choice"')
    const sent: BotMessage[] = [...open, { role: 'user', text: answer, turn: 'u2' }]
    const follow = placed(sent, true, task('waiting', asked), true)
    expect([follow.place.thread, follow.place.choice, follow.pin.slot]).toEqual([true, false, undefined])
    const leaving = held(held([], [createElement('section', { key: asked })], () => true), [], () => true)
    expect(leaving.map(one => one.leaving)).toEqual([true])
  })

  it('the open choice wins over every wording of the job question', () => {
    for (const question of [asked, `${asked}\n${options.join('\n')}`, `ASK: ${JSON.stringify({ question: asked, options })}`, '다른 말로 적힌 같은 질문']) {
      const { pin, place } = placed(open, false, task('waiting', question))
      expect([pin.ask.choice, pin.ask.question, place.thread, place.choice]).toEqual([true, false, false, true])
      for (const option of options) expect(choiceHtml(pin.slot)).toContain(`>${option}</button>`)
    }
  })

  it('an old answered question does not suppress a new job asking the same words', () => {
    const messages: BotMessage[] = [{ role: 'user', text: '렌터카 예약해줘' }, { role: 'assistant', text: asked }, { role: 'user', text: '광교점', turn: 'u2' }, { role: 'assistant', text: '광교점으로 잡았어요.' }]
    const current = task('waiting', asked, {}, 't2')
    const replied = seeReply({}, current, messages)
    expect(placed(messages, false, current, replied.replied).pin.ask.question).toBe(true)
    expect(choiceHtml(placed(messages, false, current, replied.replied).pin.slot)).toContain(asked)
  })

  it('a reply after the ask closes it, while a reply before the ask leaves it open', () => {
    const messages: BotMessage[] = [{ role: 'assistant', text: asked }]
    for (const [answerAt, expected] of [['2026-12-12T03:00:09.000Z', false], ['2026-12-12T03:00:01.000Z', true]] as const) {
      const turns: BotMessage[] = [...messages, { role: 'user', text: '광교점', at: answerAt }]
      const current = task('waiting', asked)
      const replied = seeReply({}, current, turns)
      expect(placed(turns, true, current, replied.replied).pin.ask.question).toBe(expected)
    }
  })

  it('an aside keeps the question; the next question after a reply opens', () => {
    const aside: BotMessage[] = [{ role: 'assistant', text: asked }, { role: 'user', text: '참 영수증도 챙겨', aside: true }]
    expect(placed(aside, true, task('waiting', asked)).pin.ask.question).toBe(true)
    const next: BotMessage[] = [...aside, { role: 'user', text: '광교점', turn: 'u2' }]
    const current = task('waiting', '반납 시간은 언제로 할까요?', { log: [{ at: '2026-12-12T03:01:00.000Z', line: 'Waiting for your answer' }] })
    expect(placed(next, true, current).pin.ask.question).toBe(true)
  })

  it('a choice does not take the approval slot', () => {
    const current = task('waiting', undefined, { approvals: [approval] })
    const { pin, place } = placed(open, false, current)
    expect([pin.ask.choice, pin.ask.approvals, place.thread, place.choice]).toEqual([false, true, true, false])
  })

  it('a newly pending approval remains visible even if a choice was already open', () => {
    const current = task('waiting', undefined, { approvals: [approval] })
    const slot = placed(open, false, null).pin.slot
    expect(decisionPlacement(slot, current, false)).toEqual({ thread: true, choice: true })
  })

  it('an answered approval lets a waiting choice appear', () => {
    const current = task('waiting', undefined, { approvals: [{ ...approval, answer: 'decline' }] })
    const { pin, place } = placed(open, false, current)
    expect([pin.ask.choice, place.thread, place.choice]).toEqual([true, false, true])
  })

  it('a gate keeps its own card and blocks the offered choice', () => {
    const { pin, place } = placed(open, false, null, false, true)
    expect([pin.ask.choice, place.thread, place.choice]).toEqual([false, true, false])
  })

  it('a plain job question becomes one option card when the bot offers choices', () => {
    const current = task('waiting', asked)
    const before = placed([{ role: 'user', text: '독서 모임 장소 잡아줘' }, { role: 'assistant', text: '', streaming: true }], true, current)
    const after = placed(open, false, current)
    expect([before.place.thread, before.place.choice, after.place.thread, after.place.choice]).toEqual([false, true, false, true])
    expect(choiceHtml(after.pin.slot)).toContain('data-testid="decision-choice"')
  })

  it('a waiting part of a running job puts its question in the choice slot', () => {
    const current = task('running', undefined, { team: { members: [{ parentId: null, state: 'waiting', result: '책은 몇 권 준비할까요?' }] } } as Partial<DelegatedTaskDto>)
    const { pin, place } = placed([{ role: 'user', text: '독서 모임 준비해줘' }, { role: 'assistant', text: '서연한테 맡겼어요.' }], false, current)
    expect([pin.ask.part, place.thread, place.choice]).toEqual(['책은 몇 권 준비할까요?', false, true])
    expect(choiceHtml(pin.slot)).toContain('책은 몇 권 준비할까요?')
  })

  it('the room and list identify the same person-facing choice or approval', () => {
    for (const current of [null, task('running'), task('waiting', asked), task('waiting', undefined, { approvals: [approval] })]) {
      const { pin, place } = placed(open, false, current)
      expect(place.choice || pin.ask.approvals || pin.ask.question).toBe(asksPerson(pin.ask))
    }
  })
})
