import { describe, expect, it } from 'vitest'
import { markerState, partQuiet } from '../src/renderer/src/lib/sentTurn.js'
import type { RoomJobsDto, RoomPartState } from '../src/shared/ipc-types-1.js'

const by = { id: 'lead', name: 'A' }
const brief = (job: string) => ({ role: 'user', text: `brief ${job}`, by, job, part: 'm1' })
const back = (job: string) => ({ role: 'assistant', text: `back ${job}`, job, part: 'm1' })
const two = (first: RoomPartState, second: RoomPartState): RoomJobsDto => ({ jobs: [
  { id: 'old', parts: [{ id: 'm1', receiver: { id: 'b', name: 'B' }, state: first }] },
  { id: 'new', parts: [{ id: 'm1', receiver: { id: 'b', name: 'B' }, state: second }] },
] })

describe('quiet line for a brief whose part id repeats across jobs', () => {
  it.each([
    ['not loaded', undefined, 'waiting', 'waiting'],
    ['job missing', { jobs: [] }, 'failed', 'failed'],
    ['part missing', { jobs: [{ id: 'old', parts: [] }] }, 'partial', 'partial'],
    ['running', two('running', 'done'), 'waiting', 'running'],
    ['done', two('done', 'running'), 'waiting', 'done'],
    ['failed', two('failed', 'running'), 'waiting', 'failed'],
  ] as const)('%s uses live state when known and the stored marker otherwise', (_name, jobs, stored, expected) => {
    const mark = { job: 'old', parts: ['m1'], state: stored, to: { id: 'b', name: 'B' } }
    expect(markerState(mark, jobs)).toBe(expected)
  })

  it('does not show a quiet result while job data is unknown or has no matching part', () => {
    expect(partQuiet([brief('old')], 0, undefined)).toBe(false)
    expect(partQuiet([brief('old')], 0, { jobs: [] })).toBe(false)
  })

  it('reads the state of the brief\'s own job, not an earlier job with the same part id', () => {
    const messages = [brief('old'), brief('new')]
    expect(partQuiet(messages, 1, two('failed', 'running'))).toBe(false)
    expect(partQuiet(messages, 1, two('running', 'failed'))).toBe(true)
    expect(partQuiet(messages, 0, two('failed', 'running'))).toBe(true)
  })

  it('counts only a hand-back turn from the same job as an answer', () => {
    expect(partQuiet([brief('old'), brief('new'), back('old')], 1, two('done', 'failed'))).toBe(true)
    expect(partQuiet([brief('old'), brief('new'), back('new')], 1, two('done', 'failed'))).toBe(false)
  })
})
