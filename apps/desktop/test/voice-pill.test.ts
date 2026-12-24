import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { tIn, type Translate } from '../src/renderer/src/i18n.js'
import { PILL_IDLE, pillLine, pillSeen, pillSettled } from '../src/renderer/src/lib/voicePill.js'
import { pillCards } from '../src/shared/task-waits.js'
import type { DelegatedTaskDto, EngramEvent } from '../src/shared/types.js'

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

it('each action of an app run is one line that replaces itself: the step kind and the app, from the catalog', () => {
  const working: EngramEvent[] = [{ type: 'bot:working', channel, working: true }, { type: 'chat:first', channel, id: 't1', key: 'k1', text: '찬장 앱부터 열게요.' }]
  const at = (...lines: string[]) => line([...working, ...lines.map(one => ({ type: 'bot:step' as const, channel, line: one }))]).text
  expect(at('desk_open: 찬장')).toBe('찬장 여는 중')
  expect(at('desk_open: 찬장', 'desk_set: 찬장')).toBe('찬장에서 입력하는 중')
  expect(at('desk_set: 찬장', 'desk_press: 찬장')).toBe('찬장에서 누르는 중')
  expect(at('desk_key: 찬장')).toBe('찬장에서 키 누르는 중')
  expect(at('desk_scroll: 찬장')).toBe('찬장에서 화면 넘기는 중')
  expect(at('desk_find: 찬장')).toBe('찬장 읽는 중')
  expect(at('desk_wait: Pantry')).toBe('Pantry 읽는 중')
  const en = Object.assign(((key, vars) => tIn('en', key, vars)) as Translate, { lang: 'en' })
  const said = (step: string) => pillLine(en, { ai: true, listening: true, name: 'Haram' }, after([...working, { type: 'bot:step', channel, line: step }])).text
  expect([said('desk_open: Pantry'), said('desk_set: Pantry'), said('desk_press: Pantry')]).toEqual(['Opening Pantry', 'Typing in Pantry', 'Pressing in Pantry'])
})

const job = (id: string, over: Partial<DelegatedTaskDto>): DelegatedTaskDto => ({ id, botId: ROOM, state: 'waiting', approvals: [], ...over } as DelegatedTaskDto)
const asks = (id: string, url: string, at: string, over: Record<string, unknown> = {}) => ({ id, words: `words of ${id}`, host: 'host', url, at, ...over })

it('every open card of the lane is on the pill, whatever its kind, oldest first, and an answered, settled or closed one is not', () => {
  const kinds = [
    asks('front', 'engram://computer-control/bot-lead', '2026-12-25T01:00:01Z'),
    asks('press', 'engram://app/Pantry#Send', '2026-12-25T01:00:02Z'),
    asks('buy', 'https://shop.example/checkout', '2026-12-25T01:00:03Z'),
    asks('signin', 'engram://sign-in/bot-lead', '2026-12-25T01:00:04Z'),
    asks('web', 'https://forum.example/post', '2026-12-25T01:00:05Z'),
  ]
  const tasks = [
    job('t2', { approvals: kinds.slice(2) }),
    job('t1', { approvals: [...kinds.slice(0, 2), asks('answered', 'engram://app/Pantry#Save', '2026-12-25T01:00:00Z', { answer: 'approve' }), asks('settled', 'engram://app/Pantry#Save', '2026-12-25T01:00:00Z', { settled: true }), asks('expired', 'https://a.example', '2026-12-25T01:00:00Z', { ended: 'expired' })] }),
    job('t3', { botId: 'other', approvals: [asks('theirs', 'engram://app/Ledger#Send', '2026-12-25T01:00:00Z')] }),
    job('t4', { botId: 'other', room: ROOM, approvals: [asks('guest', 'engram://app/Ledger#Send', '2026-12-25T01:00:00Z')] }),
    job('t5', { state: 'done', approvals: [asks('late', 'engram://app/Pantry#Send', '2026-12-25T01:00:00Z')] }),
  ]
  expect(pillCards(tasks, ROOM)).toEqual(kinds.map(card => ({ task: ['front', 'press'].includes(card.id) ? 't1' : 't2', id: card.id, words: card.words, url: card.url, host: 'host' })))
  const answered = tasks.map(task => ({ ...task, approvals: task.approvals.map(card => card.id === 'press' ? { ...card, answer: 'decline' as const } : card) }))
  expect(pillCards(answered, ROOM).map(card => card.id)).toEqual(['front', 'buy', 'signin', 'web'])
})

it('speech changes what the pill heard and nothing about its cards: no heard word is an answer', () => {
  const source = readFileSync(new URL('../src/renderer/src/views/VoicePill.tsx', import.meta.url), 'utf8')
  expect(source.match(/taskDecide/g)).toBeNull()
  expect(source.match(/<ApprovalRow /g)).toHaveLength(1)
  const row = readFileSync(new URL('../src/renderer/src/components/ApprovalRow.tsx', import.meta.url), 'utf8')
  expect(row.match(/api\.taskDecide\(/g)).toHaveLength(1)
  expect(row).not.toMatch(/speech:|onEvent\([^)]*heard/)
  expect(row.match(/onClick=\{\(\) => void decide\(/g)!.length).toBeGreaterThan(0)
})

it('with no AI signed in the pill says so whatever else is stored', () => {
  expect(line([{ type: 'chat:done', channel, text: '답' }], { ai: false, listening: false, name: '하람' })).toEqual({ kind: 'signIn', text: '먼저 설정에서 AI에 로그인해 주세요.' })
})

it('the pill module reads no wording: no pattern or word list decides its state', () => {
  const source = readFileSync(new URL('../src/renderer/src/lib/voicePill.ts', import.meta.url), 'utf8')
  expect(source).not.toMatch(/RegExp|\/[^/\n]+\/[a-z]*\.test|includes\(['"`]|[가-힣]/)
})
