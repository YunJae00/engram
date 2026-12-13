import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { createTask, EngineCallError, readBotTranscript, updateTask, type TaskEndReason } from 'core'
import { closeTask, closingCredits, deliverClosingText, fixedClosing, modelClosing } from '../src/main/task-closing.js'
import { done, setup } from './task-runner-fixture.js'

const spec = readFileSync(new URL('../../../docs/spec/ANSWER-SPEC.md', import.meta.url), 'utf8')

it('keeps the answer spec at the cut base and its host text catalog narrow', () => {
  expect(createHash('sha256').update(spec).digest('hex')).toBe('0744b24d287735f9fa78ce2bf4f146dcf61afc9483e725ed57ecaf560e476a24')
  expect(spec).toContain('Two fixed lines are the only host text')
})

it.each(['stop', 'auth', 'quota', 'task-limit'] as const)('delivers a %s fixed line through the typed decision', async kind => {
  const selected = fixedClosing(kind, true)
  const stored: string[] = []
  await deliverClosingText(selected, async answer => { stored.push(answer.text) })
  expect(stored).toEqual([selected.text])
  expect(selected.text).toMatch(/[가-힣]/)
})

it.each(['stop', 'auth', 'quota', 'task-limit'] as const)('writes a %s fixed line in English for an English thread', kind => {
  expect(fixedClosing(kind, false).text).toMatch(/[A-Za-z]/)
})

it.each(['done', 'failed', 'token-cap', 'turn-cap', 'never-started', 'stalled', 'error', 'no-result', 'timed-out', 'unknown', 'empty-closing-call', 'closing-call-failed'] as TaskEndReason[])('stores only the catalog line after %s when the model returns nothing', async reason => {
  const t = await setup(async () => done(''), undefined, undefined, undefined, undefined, true)
  const task = await createTask(t.paths, '충주 공연 시간을 모아줘', 'bot-1')
  await updateTask(t.paths, task.id, saved => { saved.state = 'waiting'; saved.endReason = reason })
  await t.runner.resume()
  expect(t.delivered).toEqual([fixedClosing('task-limit', true).text])
  expect((await readBotTranscript(t.paths, 'bot-1')).filter(turn => turn.role === 'assistant').map(turn => turn.text)).toEqual(t.delivered)
})

it.each(['auth', 'quota'] as const)('stores only the %s catalog line when the model cannot answer', async kind => {
  const t = await setup(async () => done(''))
  const events: string[] = []
  await closeTask(t.paths, event => { if (event.type === 'chat:error') events.push(event.message) }, { channel: 'bot-bot-1', goal: '충주 공연 시간을 모아줘', error: new EngineCallError(kind, kind) })
  expect(events).toEqual([fixedClosing(kind, true).text])
  expect((await readBotTranscript(t.paths, 'bot-1')).filter(turn => turn.role === 'assistant').map(turn => turn.text)).toEqual(events)
})

it('takes credit from the recorded part rather than words in the request', () => {
  const task = { goal: '다온에게 부산 소식을 물어봐', team: { members: [
    { id: 'a', parentId: null, depth: 1, role: '하린', botId: 'bot-harin', brief: '서쪽', state: 'done', sessionKey: 'a', hiredAt: new Date().toISOString(), background: true, handBack: { status: 'done', items: [{ text: '찾았어요', sources: ['https://example.org/west'] }] } },
    { id: 'b', parentId: null, depth: 1, role: '도우미', brief: '부산 소식', state: 'done', sessionKey: 'b', hiredAt: new Date().toISOString(), background: true, givenOver: '서연', misses: ['no-result'], handBack: { status: 'done', items: [{ text: '찾았어요', sources: ['https://example.org/east'] }] } },
  ] } } as Parameters<typeof closingCredits>[0]
  expect(closingCredits(task, true)).toEqual(['하린', '서연', '도우미'])
})

it('does not make an empty model draft into host written text', () => {
  expect(modelClosing(' \n ')).toBeUndefined()
  expect(modelClosing('서연이 찾았어요.')?.text).toBe('서연이 찾았어요.')
})

it.each([
  ['', undefined], [' \n ', undefined], ['자료를 찾았어요.', '자료를 찾았어요.'],
  ['Found it.', 'Found it.'], ['  찾았어요.  ', '  찾았어요.  '], ['  Found it.  ', '  Found it.  '],
] as const)('keeps a model draft as written or omits an empty one: %s', (draft, expected) => {
  expect(modelClosing(draft)?.text).toBe(expected)
})
