import { expect, it, vi } from 'vitest'
import { QuotaError, readBotTranscript, type AgentLoopResult, type TurnStep } from 'core'
import { canLearnTurn } from '../src/main/task-result-state.js'
import { done, pressed, readback, setup } from './task-runner-fixture.js'

const read: TurnStep = { tool: 'read_open_page', args: {}, observation: 'Current saved state' }

it('posts a finished answer at once and runs no hidden turn after it', async () => {
  const draft = '견적 세 건을 표로 비교했어요. [견적 비교](engram-artifact:quotes.xlsx)'
  const t = await setup(async () => ({ ...done(draft, 1), trail: [read] }))
  await t.chat('견적서 세 개 비교해서 표로 만들어줘')
  expect(t.sent).toHaveLength(1)
  expect(t.delivered).toEqual([draft])
  expect((await t.settle('done')).result).toBe(draft)
})

it('a limit error in a later call of the same task after the answer was delivered raises no banner, and the task ends done on that answer', async () => {
  const draft = '등산 동호회 회비 내역을 정리했어요. [회비](engram-artifact:dues.xlsx)'
  const t = await setup(async (_request, turn) => {
    if (turn === 1) return { ...done(draft, 1), unfinished: true, unfinishedReason: 'November receipts still to add' }
    throw new QuotaError('usage limit reached', 60_000)
  })
  await t.chat('동호회 회비 내역 엑셀로 정리해줘')
  expect((await t.settle('done')).result).toBe(draft)
  expect(t.delivered).toEqual([draft])
  expect(t.events.filter(e => e.type === 'chat:error')).toEqual([])
  expect((await readBotTranscript(t.paths, 'bot-1')).filter(turn => turn.error)).toEqual([])
})

it('records the result of the original turn without an extra turn', async () => {
  const t = await setup(async () => ({ ...done('Confirmed final result', 3), trail: [pressed('Save'), ...readback('').trail!] }))
  await t.chat('Save the requested fields')
  await t.settle('done')
  expect(t.sent).toHaveLength(1)
  await vi.waitFor(() => expect(t.remembered).toHaveLength(1))
  expect(t.remembered[0]).toContain('Confirmed final result')
})

it.each<Partial<AgentLoopResult>>([{ asked: true }, { stopped: 'calls' }, { pending: 'run_procedure' }, { incomplete: 'More work remains' }])('does not learn an unfinished turn %j', extra => {
  expect(canLearnTurn(extra)).toBe(false)
})

it('learns a finished turn whatever its last step was, with no read-back asked of it', () => {
  expect(canLearnTurn({})).toBe(true)
  expect(canLearnTurn({ asked: false, incomplete: '' })).toBe(true)
})
