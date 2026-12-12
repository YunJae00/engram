import { describe, expect, it } from 'vitest'
import { partQuiet } from '../src/renderer/src/lib/sentTurn.js'
import type { RoomJobsDto, RoomPartState } from '../src/shared/ipc-types-1.js'

const by = { id: 'lead', name: 'A' }
const brief = (job: string) => ({ role: 'user', text: `brief ${job}`, by, job, part: 'm1' })
const back = (job: string) => ({ role: 'assistant', text: `back ${job}`, job, part: 'm1' })
const two = (first: RoomPartState, second: RoomPartState): RoomJobsDto => ({ jobs: [
  { id: 'old', parts: [{ id: 'm1', receiver: { id: 'b', name: 'B' }, state: first }] },
  { id: 'new', parts: [{ id: 'm1', receiver: { id: 'b', name: 'B' }, state: second }] },
] })

describe('quiet line for a brief whose part id repeats across jobs', () => {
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

  it('does not show a missing-result line for a job the person stopped', () => {
    expect(partQuiet([brief('new')], 0, two('failed', 'stopped'))).toBe(false)
  })
})
