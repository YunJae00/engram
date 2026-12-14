import { afterEach, expect, it, vi } from 'vitest'
import { scriptedJob } from './task-runner-fixture.js'

afterEach(() => vi.useRealTimers())

it('keeps a job visibly running at due with no hand-back and writes no interim card', async () => {
  const job = await scriptedJob({ parts: [{ who: '지민', outcome: 'working' }], model: ['지민에게 맡겼어요.', '지민이 찾았어요.'] })
  await job.start('다음 주 지역 축제 조사해줘')
  await job.due()
  expect(job.reports()).toHaveLength(0)
  expect(job.answers()).toEqual(['지민에게 맡겼어요.'])
  expect((await job.task()).state).toBe('waiting')
})

it('gives repeated identical questions distinct decision IDs', async () => {
  const job = await scriptedJob({ decisions: ['어느 시간에 갈까요?', '어느 시간에 갈까요?'] })
  expect(job.decisions.map(one => one.question)).toEqual(['어느 시간에 갈까요?', '어느 시간에 갈까요?'])
  expect(new Set(job.decisions.map(one => one.id)).size).toBe(2)
})

it('advances a scripted part through the fake clock without a real wait', async () => {
  const job = await scriptedJob({ parts: [{ who: '서연', outcome: 'done', after: 12_000 }], model: ['서연에게 맡겼어요.'] })
  await job.start('주말 근처 전시회 알아봐줘')
  await job.advance(11_999)
  expect((await job.task()).team?.members[0]?.state).toBe('working')
  await job.advance(1)
  await vi.waitFor(async () => expect((await job.task()).team?.members[0]?.state).toBe('done'))
})

it('scripts a transcript write failure', async () => {
  const job = await scriptedJob({ model: ['정리했어요.'], transcriptFailure: true })
  await expect(job.start('자료를 정리해줘')).rejects.toThrow('scripted transcript failure')
  expect(job.answers()).toEqual([])
})
