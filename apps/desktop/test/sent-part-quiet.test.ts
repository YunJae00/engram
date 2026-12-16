import { describe, expect, it } from 'vitest'
import { partNote, partOf } from '../src/renderer/src/lib/sentTurn.js'
import type { RoomJobsDto, RoomPartState } from '../src/shared/ipc-types-1.js'

const by = { id: 'lead', name: 'A' }
const brief = (job: string) => ({ role: 'user', text: `brief ${job}`, by, job, part: 'm1' })
const two = (first: RoomPartState, second: RoomPartState, result?: 'old' | 'new'): RoomJobsDto => ({ jobs: [
  { id: 'old', parts: [{ id: 'm1', brief: 'brief old', receiver: { id: 'b', name: 'B' }, state: first, ...(result === 'old' ? { result: '창고 열쇠는 두 번째 서랍에 있어요.' } : {}) }] },
  { id: 'new', parts: [{ id: 'm1', brief: 'brief new', receiver: { id: 'b', name: 'B' }, state: second, ...(result === 'new' ? { result: '창고 열쇠는 두 번째 서랍에 있어요.' } : {}) }] },
] })

describe('quiet line for a brief whose part id repeats across jobs', () => {
  it('reads the state of the brief\'s own job, not an earlier job with the same part id', () => {
    expect(partNote(brief('new'), two('failed', 'running'))).toBeUndefined()
    expect(partNote(brief('new'), two('running', 'failed'))).toBe('sent.noResult')
    expect(partNote(brief('old'), two('failed', 'running'))).toBe('sent.noResult')
    expect(partNote(brief('new'), two('running', 'queued'))).toBe('inbox.queuedBot')
    expect(partNote(brief('new'), two('running', 'stopped'))).toBe('inbox.stopped')
    expect(partOf(brief('new'), two('done', 'failed'))?.brief).toBe('brief new')
  })

  it('counts only a hand-back of the same job as an answer', () => {
    expect(partNote(brief('new'), two('done', 'failed', 'old'))).toBe('sent.noResult')
    expect(partNote(brief('new'), two('done', 'failed', 'new'))).toBeUndefined()
    expect(partNote({ role: 'user', text: '안녕' }, two('done', 'failed'))).toBeUndefined()
  })
})
