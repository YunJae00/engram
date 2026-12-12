import { expect, it, vi } from 'vitest'
import { AuthError, createTask, listTasks, QuotaError, readBotTranscript, updateTask } from 'core'
import { signInMessage, usageLimitMessage } from '../src/main/usage-limit.js'
import { done, setup } from './task-runner-fixture.js'

it.each([
  'Saved 12 rows. [Report](engram-artifact:report.md)',
  'Saved 12 rows.\r\n\n**All** rows match ~~except one~~.',
  '납품 단가표 합계는 412,000원이에요.  \n[단가표](engram-artifact:4f1e2a3b-0000-4000-8000-000000000000-prices.xlsx)',
])('stores the answer the lead wrote exactly as it was streamed, and runs no turn after it: %j', async answer => {
  const t = await setup(async () => done(answer, 2))
  await t.chat('납품 단가표 엑셀로 만들고 합계 맞는지 확인까지 해줘')
  expect(t.sent).toHaveLength(1)
  expect(t.delivered).toEqual([answer])
  expect((await listTasks(t.paths))[0]).toMatchObject({ state: 'done', result: answer, turns: 1 })
})

it('never puts an answer it stored into a later prompt of the same task', async () => {
  const answer = '분기 출장비는 4건, 합계 86만 원이에요.'
  const t = await setup(async (_request, turn) => turn === 1 ? { ...done(answer, 1), unfinished: true, unfinishedReason: 'Receipts for one trip still missing' } : done('영수증 한 장까지 넣었어요.', 1))
  await t.chat('분기 출장비 정산해줘')
  expect(t.sent).toHaveLength(2)
  expect(t.sent[1]!.request.message).not.toContain(answer)
  expect(t.delivered).toEqual([answer, '영수증 한 장까지 넣었어요.'])
})

it('keeps a delivered answer and adds no error line when a later call of the same task throws', async () => {
  const answer = '화분 물주기 일정표를 만들었어요. [물주기](engram-artifact:watering.xlsx)'
  const t = await setup(async (_request, turn) => {
    if (turn === 1) return { ...done(answer, 1), unfinished: true, unfinishedReason: 'Second sheet not filled yet' }
    throw new Error('socket hang up')
  })
  await t.chat('베란다 화분 물주기 일정표 엑셀로 만들고 한 번 더 확인해줘')
  expect((await listTasks(t.paths))[0]).toMatchObject({ state: 'done', result: answer })
  expect(t.delivered).toEqual([answer])
  expect(t.events.filter(e => e.type === 'chat:error')).toEqual([])
  expect((await readBotTranscript(t.paths, 'bot-1')).filter(turn => turn.error)).toEqual([])
})

it('closes plainly when a task fails before any answer was delivered', async () => {
  const t = await setup(async (_request, turn, extra) => {
    if (extra?.closing) return done('일을 마무리하지 못했어요.')
    if (turn === 1) return { ...done('', 1), unfinished: true, unfinishedReason: 'List not built yet' }
    throw new Error('socket hang up')
  })
  await t.chat('주간 장보기 목록 정리해줘')
  await t.settle('failed')
  expect(t.delivered).toEqual(['일을 마무리하지 못했어요.'])
  expect(t.events.filter(e => e.type === 'chat:done' && e.text === '일을 마무리하지 못했어요.')).toHaveLength(1)
})

it('keeps a delivered answer, ends done and adds no limit line when a later call of the same task runs out of usage', async () => {
  const answer = '독서 모임 회비 정산표를 만들었어요. [회비](engram-artifact:dues.xlsx)'
  const t = await setup(async (_request, turn) => {
    if (turn === 1) return { ...done(answer, 1), unfinished: true, unfinishedReason: 'Totals row not added yet' }
    throw new QuotaError('usage limit reached', 60_000)
  })
  await t.chat('독서 모임 회비 정산표 만들고 합계 맞는지 다시 봐줘')
  expect((await listTasks(t.paths))[0]).toMatchObject({ state: 'done', result: answer })
  expect((await listTasks(t.paths))[0]?.question).toBeUndefined()
  expect(t.delivered).toEqual([answer])
  expect(t.events.filter(e => e.type === 'chat:error')).toEqual([])
  expect((await readBotTranscript(t.paths, 'bot-1')).filter(turn => turn.error)).toEqual([])
})

it('shows the usage line once when a hidden follow-up runs out of usage before any answer was delivered', async () => {
  const t = await setup(async (_request, turn) => {
    if (turn === 1) return { ...done('', 1), unfinished: true, unfinishedReason: 'Receipts not sorted yet' }
    throw new QuotaError('usage limit reached', 60_000)
  })
  await t.chat('지난달 영수증 날짜순으로 정리해줘')
  await t.settle('failed')
  expect(t.delivered).toEqual([])
  expect(t.events.filter(e => e.type === 'chat:error')).toEqual([expect.objectContaining({ kind: 'quota', message: usageLimitMessage(true) })])
})

it('keeps a delivered answer and adds no sign-in line when the AI is signed out before a later call of the same task starts', async () => {
  const answer = '동호회 회원 명단을 가나다순으로 정리했어요. [명단](engram-artifact:members.xlsx)'
  const t = await setup(async (_request, turn) => {
    if (turn === 1) return { ...done(answer, 1), unfinished: true, unfinishedReason: 'Phone column not filled yet' }
    throw new AuthError()
  })
  await t.chat('동호회 회원 명단 가나다순으로 정리하고 빠진 사람 없는지 확인해줘')
  expect((await listTasks(t.paths))[0]).toMatchObject({ state: 'done', result: answer })
  expect((await listTasks(t.paths))[0]?.question).toBeUndefined()
  expect(t.events.filter(e => e.type === 'chat:error')).toEqual([])
  expect((await readBotTranscript(t.paths, 'bot-1')).filter(turn => turn.error)).toEqual([])
})

it('shows the sign-in line once when the AI is signed out before a hidden follow-up and nothing was delivered yet', async () => {
  const t = await setup(async (_request, turn) => {
    if (turn === 1) return { ...done('', 1), unfinished: true, unfinishedReason: 'Photos not renamed yet' }
    throw new AuthError()
  })
  await t.chat('여행 사진 파일 이름 날짜로 바꿔줘')
  await t.settle('failed')
  expect(t.events.filter(e => e.type === 'chat:error')).toEqual([expect.objectContaining({ kind: 'auth', message: signInMessage(true) })])
})

it('posts once, on resume, a draft an older version saved off screen', async () => {
  const draft = '분기 출장비는 4건, 합계 86만 원이에요. [정산표](engram-artifact:trips.xlsx)'
  const first = await setup(async () => undefined)
  const task = await createTask(first.paths, '분기 출장비 정산해줘', 'bot-1')
  await updateTask(first.paths, task.id, x => { x.state = 'running'; x.unshown = draft })
  const next = await setup(async () => undefined, undefined, first.paths)
  await next.runner.resume()
  expect(next.delivered).toEqual([draft])
  expect((await listTasks(next.paths))[0]).toMatchObject({ state: 'waiting' })
  expect((await listTasks(next.paths))[0]?.unshown).toBeUndefined()
  await next.runner.resume()
  expect(next.delivered).toEqual([draft])
})
it('posts once an answer whose task then waits', async () => {
  const report = 'Merged both leads.'
  const t = await setup(async (request, _turn, _extra, runner) => {
    await runner.askFor(request.channel!, async () => 'approve', 0)!({ words: 'Send', url: 'https://example.test/draft' })
    return { ...done(report, 1), trail: [{ tool: 'assign', args: {}, observation: 'Assigned two leads.' }] }
  })
  void t.chat('Merge the leads').catch(() => undefined)
  await vi.waitFor(async () => expect((await listTasks(t.paths))[0]).toMatchObject({ state: 'waiting' }))
  await vi.waitFor(() => expect(t.delivered).toEqual([report]))
})

