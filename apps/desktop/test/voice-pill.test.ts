import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { tIn, type Translate } from '../src/renderer/src/i18n.js'
import { PILL_IDLE, pillLine, pillSeen, pillSettled } from '../src/renderer/src/lib/voicePill.js'
import type { EngramEvent } from '../src/shared/types.js'

const ko = Object.assign(((key, vars) => tIn('ko', key, vars)) as Translate, { lang: 'ko' })
const ROOM = 'lead', channel = 'bot-lead'
const after = (events: EngramEvent[]) => events.reduce((lane, event) => pillSeen(lane, event, ROOM), PILL_IDLE)
const line = (events: EngramEvent[], pill = { ai: true, listening: true, name: '하람' }) => pillLine(ko, pill, after(events))

it('the pill line is a function of what the lane stored: listening, the first sentence, the step, the answer, the stop line', () => {
  const asked: EngramEvent[] = [{ type: 'bot:quick', botId: ROOM, message: '다음 주 치과 예약 언제였지' }, { type: 'bot:working', channel, working: true }]
  expect(line([])).toEqual({ kind: 'listening', text: '듣고 있어요' })
  expect(line([], { ai: true, listening: false, name: '하람' })).toEqual({ kind: 'idle', text: '말하거나 입력하세요' })
  expect(line(asked)).toEqual({ kind: 'typing', text: '하람이 입력하고 있어요' })
  const first: EngramEvent[] = [...asked, { type: 'chat:first', channel, id: 't1', key: 'k1', text: '예약 적어 둔 걸 찾아볼게요.' }]
  expect(line(first)).toEqual({ kind: 'first', text: '예약 적어 둔 걸 찾아볼게요.' })
  const step: EngramEvent[] = [...first, { type: 'bot:step', channel, line: 'search_memory: 치과' }]
  expect(line(step)).toEqual({ kind: 'step', text: tIn('ko', 'bots.stepSearchMemory', { arg: '치과' }) })
  const done: EngramEvent[] = [...step, { type: 'chat:done', channel, text: '다음 주 수요일 오후 3시예요.\n병원은 그대로예요.\n셋째 줄' }, { type: 'bot:working', channel, working: false }]
  expect(line(done)).toEqual({ kind: 'answer', text: '다음 주 수요일 오후 3시예요.\n병원은 그대로예요.\n셋째 줄' })
  expect(pillLine(ko, { ai: true, listening: true, name: '하람' }, pillSettled(after(done)))).toEqual({ kind: 'listening', text: '듣고 있어요' })
  expect(line([...step, { type: 'chat:done', channel, text: '멈췄어요.', stop: 't2' }])).toEqual({ kind: 'stopped', text: '멈췄어요.' })
})

it('the stop line is known by the stored stop mark and not by its words, and a new request clears the line before it', () => {
  expect(line([{ type: 'chat:done', channel, text: '멈췄어요.' }]).kind).toBe('answer')
  expect(line([{ type: 'chat:done', channel, text: '아무 말', stop: 't9' }]).kind).toBe('stopped')
  expect(line([{ type: 'chat:done', channel, text: '앞선 답' }, { type: 'bot:quick', botId: ROOM, message: '하나 더' }]).kind).toBe('typing')
})

it('other rooms, a guest speaker and a first sentence with nothing after it change nothing they should not', () => {
  expect(after([{ type: 'bot:step', channel: 'bot-other', line: 'search_web: x' }, { type: 'chat:done', channel: 'bot-other', text: '남의 답' }, { type: 'bot:quick', botId: 'other', message: 'x' }])).toBe(PILL_IDLE)
  expect(after([{ type: 'chat:done', channel, text: '손님 답', by: { id: 'g', name: '손님' } }])).toBe(PILL_IDLE)
  const handed = after([{ type: 'bot:working', channel, working: true }, { type: 'chat:first', channel, id: 't', key: 'k', text: '지민한테 맡겼어요.' }, { type: 'chat:done', channel, text: '' }])
  expect(pillLine(ko, { ai: true, listening: true, name: '하람' }, handed)).toEqual({ kind: 'first', text: '지민한테 맡겼어요.' })
})

it('with no AI signed in the pill says so whatever else is stored', () => {
  expect(line([{ type: 'chat:done', channel, text: '답' }], { ai: false, listening: false, name: '하람' })).toEqual({ kind: 'signIn', text: '먼저 설정에서 AI에 로그인해 주세요.' })
})

it('the pill module reads no wording: no pattern or word list decides its state', () => {
  const source = readFileSync(new URL('../src/renderer/src/lib/voicePill.ts', import.meta.url), 'utf8')
  expect(source).not.toMatch(/RegExp|\/[^/\n]+\/[a-z]*\.test|includes\(['"`]|[가-힣]/)
})
