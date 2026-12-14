import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { scriptedJob } from './scripted-job-fixture.js'
import { fakeClock } from './helpers/fake-clock.js'

beforeEach(() => fakeClock(0))
afterEach(() => vi.useRealTimers())

it('dispatches a scripted due event on the fake clock', async () => {
  const job = await scriptedJob({ parts: [{ who: '지민', outcome: 'working' }], model: ['지민에게 맡겼어요.'], dueAfter: 30_000 })
  await job.start('다음 주 지역 축제 조사해줘')
  await job.advance(29_999)
  expect(job.dueFinished()).toBe(false)
  await job.advance(1)
  await vi.waitFor(() => expect(job.dueFinished()).toBe(true))
})

it('keeps the thread to its acknowledgement when a due event has no hand-back', async () => {
  const job = await scriptedJob({ parts: [{ who: '서연', outcome: 'working' }], model: ['서연에게 맡겼어요.', '결과가 왔어요.'], dueAfter: 24_000 })
  await job.start('동네 작은 도서관 행사 일정 정리해줘')
  await job.advance(24_000)
  await vi.waitFor(() => expect(job.dueFinished()).toBe(true))
  expect(job.answers()).toEqual(['서연에게 맡겼어요.'])
  expect(job.sent).toHaveLength(1)
})

it('records repeated scripted questions through runner turns', async () => {
  const question = { answer: '어느 시간에 갈까요?', asked: true, unfinished: false, steps: 1 }
  const job = await scriptedJob({ model: [question, question] })
  await job.start('동네 도서관 방문 일정 잡아줘')
  await job.reply('오전으로 해줘')
  expect(job.decisions).toEqual([question.answer, question.answer])
})

it('advances a scripted part through the fake clock without a real wait', async () => {
  const job = await scriptedJob({ parts: [{ who: '서연', outcome: 'done', after: 12_000 }], model: ['서연에게 맡겼어요.'] })
  await job.start('주말 근처 전시회 알아봐줘')
  await job.advance(11_999)
  expect((await job.task()).team?.members[0]?.state).toBe('working')
  await job.advance(1)
  await vi.waitFor(async () => expect((await job.task()).team?.members[0]?.state).toBe('done'))
})

it('holds a model before start and through silence on the same fake clock', async () => {
  const job = await scriptedJob({ model: [{ startAfter: 4_000, silenceAfter: 7_000, result: '도서관 운영 시간을 찾았어요.' }] })
  const started = job.start('근처 도서관 시간 알려줘')
  await vi.waitFor(() => expect(job.sent).toHaveLength(1))
  await job.advance(10_999)
  expect(job.answers()).toEqual([])
  await job.advance(1)
  await started
  expect(job.answers()).toEqual(['도서관 운영 시간을 찾았어요.'])
})

it('scripts a transcript write failure', async () => {
  const job = await scriptedJob({ model: ['정리했어요.'], transcriptFailure: true })
  await expect(job.start('자료를 정리해줘')).rejects.toThrow('scripted transcript failure')
  expect(job.answers()).toEqual([])
})
