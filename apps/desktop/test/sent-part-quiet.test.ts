import { describe, expect, it } from 'vitest'
import { partEnd, partNote, partOf } from '../src/renderer/src/lib/sentTurn.js'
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
    expect(partEnd(partOf(brief('new'), two('failed', 'running')))).toBeUndefined()
    expect(partNote(brief('new'), two('running', 'failed'))).toBeUndefined()
    expect(partEnd(partOf(brief('new'), two('running', 'failed')))).toBe('cause.other')
    expect(partEnd(partOf(brief('old'), two('failed', 'running')))).toBe('cause.other')
    expect(partNote(brief('new'), two('running', 'queued'))).toBe('inbox.queuedBot')
    expect(partNote(brief('new'), two('running', 'stopped'))).toBe('inbox.stopped')
    expect(partOf(brief('new'), two('done', 'failed'))?.brief).toBe('brief new')
  })

  it('counts only a hand-back of the same job as an answer', () => {
    expect(partEnd(partOf(brief('new'), two('done', 'failed', 'old')))).toBe('cause.other')
    expect(partEnd(partOf(brief('old'), two('done', 'failed', 'old')))).toBeUndefined()
    expect(partOf(brief('old'), two('done', 'failed', 'old'))?.result).toBe('창고 열쇠는 두 번째 서랍에 있어요.')
    expect(partOf(brief('new'), two('done', 'failed', 'old'))?.result).toBeUndefined()
    expect(partNote(brief('new'), two('done', 'failed', 'new'))).toBeUndefined()
    expect(partNote({ role: 'user', text: '안녕' }, two('done', 'failed'))).toBeUndefined()
    expect(partEnd(partOf({ role: 'user', text: '안녕' }, two('done', 'failed')))).toBeUndefined()
  })

  it('found nothing and each reason code are captions of their own, and a part that handed something back has none: its answer is the bubble', () => {
    const one = (more: Partial<RoomJobsDto['jobs'][number]['parts'][number]>): RoomJobsDto => ({ jobs: [{ id: 'new', parts: [{ id: 'm1', brief: 'brief new', receiver: { id: 'b', name: 'B' }, state: 'failed', ...more }] }] })
    const ends = [one({ state: 'partial', nothing: true }), one({ state: 'partial', result: '두 곳만 찾았어요' }), one({ cause: 'page-tool' }), one({ cause: 'sign-in' }), one({ cause: 'usage-limit' }), one({ cause: 'offline' }), one({ cause: 'timed-out' }), one({ state: 'running' }), one({ state: 'stopped', cause: 'stopped' })].map(jobs => partEnd(partOf(brief('new'), jobs)))
    expect(ends).toEqual(['request.nothing', undefined, 'cause.pageTool', 'cause.signIn', 'cause.usageLimit', 'cause.offline', 'cause.timedOut', undefined, undefined])
    expect(new Set(ends.filter(Boolean)).size).toBe(6)
  })
})
