import { expect, it, vi } from 'vitest'
import type { DelegatedTaskDto } from '../src/shared/types.js'

vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: () => () => undefined, tasksList: async () => [] } }))
const { taskCardHidden } = await import('../src/renderer/src/components/TaskApprovals.js')

const asking: DelegatedTaskDto = { id: 't1', goal: '회의실', botId: 'b1', state: 'waiting', question: '몇 층 회의실로 잡을까요?', turns: 1, createdAt: '', updatedAt: '', log: [], approvals: [] }

it('a job\'s question never shows as a second card while the thread carries it, before the answer, while the answer is sent and until the job moves on', () => {
  expect(taskCardHidden(asking, 0, { spoken: [] })).toBe(false)
  expect(taskCardHidden(asking, 0, { spoken: ['몇 층 회의실로 잡을까요?'], settled: true })).toBe(true)
  expect(taskCardHidden(asking, 0, { spoken: ['자리 볼게요.', '몇 층 회의실로 잡을까요?'], settled: false })).toBe(true)
  expect(taskCardHidden(asking, 0, { spoken: ['몇 층 회의실로 잡을까요?', '7층 잡았어요.'], settled: true })).toBe(true)
  expect(taskCardHidden({ ...asking, question: '몇 명이 오세요?' }, 0, { spoken: ['몇 층 회의실로 잡을까요?'] })).toBe(false)
})

it('a stopped job keeps its card only until the thread itself says so', () => {
  const stopped = { ...asking, state: 'failed', question: undefined } as DelegatedTaskDto
  expect(taskCardHidden(stopped, 0, {})).toBe(false)
  expect(taskCardHidden(stopped, 0, { settled: true })).toBe(true)
  expect(taskCardHidden(stopped, 0, { failureShown: true })).toBe(true)
})
