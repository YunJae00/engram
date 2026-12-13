import { readFileSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createTask, listTasks, readBotTranscript, TASK_TOKEN_BUDGET, updateTask } from 'core'
import { done, setup, pressed } from './task-runner-fixture.js'
import { modelClosing } from '../src/main/task-closing.js'
import { CLOSING_TRIES, nextClosing } from '../src/main/closing-ledger.js'

it('moves closing through every legal state, caps attempts, and rejects duplicate delivery', () => {
  const pending = nextClosing(undefined, 'start')
  expect(pending).toEqual({ state: 'pending', attempts: 0 })
  const first = nextClosing(pending, 'attempt')
  expect(first).toEqual({ state: 'retrying', attempts: 1 })
  const deferred = nextClosing(first, 'defer')
  expect(deferred).toEqual({ state: 'deferred', attempts: 1 })
  const second = nextClosing(deferred, 'attempt')
  const third = nextClosing(nextClosing(second, 'defer'), 'attempt')
  expect(third).toEqual({ state: 'retrying', attempts: CLOSING_TRIES })
  expect(() => nextClosing(third, 'defer')).toThrow()
  const delivered = nextClosing(third, 'deliver')
  expect(delivered).toEqual({ state: 'delivered', attempts: CLOSING_TRIES })
  expect(() => nextClosing(delivered, 'deliver')).toThrow()
  expect(() => nextClosing(delivered, 'attempt')).toThrow()
  expect(nextClosing(first, 'give-up')).toEqual({ state: 'given-up', attempts: 1 })
  expect(() => nextClosing(nextClosing(first, 'give-up'), 'attempt')).toThrow()
  expect(() => nextClosing(undefined, 'deliver')).toThrow()
})

it.each([
  ['done', 'reply', 'reply'], ['failed', 'reply', 'reply'],
  ['no-result', 'reply', 'reply'], ['error', 'reply', 'reply'],
  ['timed-out', 'reply', 'reply'], ['stalled', 'reply', 'reply'],
  ['empty-closing-call', '', undefined], ['closing-call-failed', '', undefined],
  ['token-cap', '', undefined], ['turn-cap', '', undefined],
  ['unknown', '', undefined],
] as const)('maps a %s end only to the model draft when present', (reason, draft, expected) => {
  expect(modelClosing(draft)?.text).toBe(expected)
})

afterEach(() => vi.useRealTimers())

it.each(['transcript once', 'transcript always', 'closing once', 'closing always', 'storage fails', 'stop during closing'] as const)('bounds %s to one terminal state with no timer', async fault => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let reads = 0, closes = 0
  const t = await setup(async (request, _turn, extra, runner) => {
    if (!extra?.closing) return done('')
    closes++
    if (fault === 'stop during closing') { await runner.stopChannel(request.channel!); return done('') }
    if (fault === 'closing always' || fault === 'closing once' && closes === 1) throw new Error('provider closed')
    return done('물품 수량은 확인하지 못했어요.')
  }, undefined, undefined, undefined, undefined, true, async (...args) => {
    reads++
    if (fault === 'transcript always' || fault === 'transcript once' && reads === 1) throw new Error('transcript unavailable')
    return readBotTranscript(...args)
  })
  if (fault === 'storage fails') { await mkdir(t.paths.cache, { recursive: true }); await writeFile(join(t.paths.cache, 'bot-chats'), '') }
  await t.chat('창고 물품 수량을 알려줘')
  const task = (await listTasks(t.paths))[0]!
  expect(task.state).toBe(fault === 'stop during closing' ? 'stopped' : fault === 'storage fails' ? 'queued' : 'failed')
  expect(t.delivered).toHaveLength(fault === 'stop during closing' || fault === 'storage fails' ? 0 : 1)
  expect(t.delivered.every(line => ['물품 수량은 확인하지 못했어요.', '작업을 마무리하지 못했어요.'].includes(line))).toBe(true)
  if (fault !== 'storage fails') expect((await readBotTranscript(t.paths, 'bot-1')).filter(turn => turn.role === 'assistant').map(turn => turn.text)).toEqual(t.delivered)
  expect(vi.getTimerCount()).toBe(0)
  expect(closes).toBeLessThanOrEqual(1)
})

it('ends a closing attempt when storage remains unavailable without leaving a timer', async () => {
  const t = await setup(async () => done(''), undefined, undefined, undefined, undefined, true)
  await mkdir(t.paths.cache, { recursive: true })
  const blocked = join(t.paths.cache, 'bot-chats')
  await writeFile(blocked, '')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await t.chat('울진항 운항 시간을 확인해 줘')
  await vi.advanceTimersByTimeAsync(0)
  expect((await listTasks(t.paths))[0]!.state).toBe('queued')
  expect(vi.getTimerCount()).toBe(0)
  await rm(blocked)
  expect(t.delivered).toEqual([])
  const restarted = await setup(async () => done(''), undefined, t.paths, undefined, undefined, true)
  await restarted.runner.resume()
  expect((await listTasks(t.paths))[0]!.state).toBe('failed')
  expect(restarted.delivered).toEqual(['작업을 마무리하지 못했어요.'])
})

it('retries one failed storage write and closes after the line is stored once', async () => {
  const t = await setup(async () => done(''), undefined, undefined, undefined, undefined, true, undefined, 1)
  await t.chat('원주 버스 첫차 시간을 찾아줘')
  expect((await listTasks(t.paths))[0]!.state).toBe('failed')
  expect(t.delivered).toEqual(['작업을 마무리하지 못했어요.'])
  expect((await readBotTranscript(t.paths, 'bot-1')).filter(turn => turn.role === 'assistant').map(turn => turn.text)).toEqual(t.delivered)
})

it('does not store a closing line when stop arrives during delivery', async () => {
  const t = await setup(async () => done(''), undefined, undefined, undefined, undefined, true, undefined, 0, true)
  await t.chat('춘천 시장 영업시간을 찾아줘')
  expect((await listTasks(t.paths))[0]!.state).toBe('stopped')
  expect(t.delivered).toEqual([])
  expect((await readBotTranscript(t.paths, 'bot-1')).filter(turn => turn.role === 'assistant')).toEqual([])
})

it('recovers the model closing draft after restart when its first storage write fails', async () => {
  const draft = '김천 도서관 시간을 확인하지 못했어요.'
  const t = await setup(async (_request, _turn, extra) => done(extra?.closing ? draft : ''), undefined, undefined, undefined, undefined, true, undefined, CLOSING_TRIES, false, 1)
  await t.chat('김천 도서관 운영 시간을 확인해 줘')
  expect((await listTasks(t.paths))[0]).toMatchObject({ state: 'queued', closingDraft: draft })
  expect(t.delivered).toEqual([])
  const restarted = await setup(async () => { throw new Error('The model should not be called again') }, undefined, t.paths, undefined, undefined, true)
  await restarted.runner.resume()
  expect((await listTasks(t.paths))[0]!.state).toBe('failed')
  expect(restarted.sent).toEqual([])
  expect(restarted.delivered).toEqual([draft])
  expect((await readBotTranscript(t.paths, 'bot-1')).filter(turn => turn.role === 'assistant').map(turn => turn.text)).toEqual([draft])
})

it('reasks once when a closing draft omits the named teammate and helper recorded on the part', async () => {
  const t = await setup(async (_request, _turn, extra) => done(extra?.closing && extra.context?.includes('last draft missed') ? '지민이 먼저 찾았고 도우미가 이어서 마쳤어요.' : '결과를 아직 못 모았어요.'), undefined, undefined, undefined, undefined, true)
  const task = await createTask(t.paths, '대전 야외 행사 시간을 모아줘', 'bot-1')
  await updateTask(t.paths, task.id, saved => {
    saved.state = 'waiting'
    saved.endReason = 'no-result'
    saved.team = { ask: saved.goal, hires: 1, maxHires: 4, maxDepth: 2, big: false, members: [{ id: 'part', parentId: null, depth: 1, role: '도우미', brief: '대전 행사', state: 'done', sessionKey: 'part', hiredAt: saved.createdAt, background: true, givenOver: '지민', attempts: 2, misses: ['no-result'], handBack: { items: [{ text: '행사 시간이 확인됐어요.', sources: ['https://example.org/events'] }], status: 'done' } }] }
  })
  await t.runner.resume()
  expect(t.sent.map(one => one.extra?.credit)).toEqual([['지민', '도우미'], ['지민', '도우미']])
  expect(t.delivered).toEqual(['지민이 먼저 찾았고 도우미가 이어서 마쳤어요.'])
  expect((await listTasks(t.paths))[0]!.state).toBe('failed')
})

it.each(['Saved', '[Report](engram-artifact:report.md)'])('delivers %s on its one turn, with no turn after it', async answer => {
  const t = await setup(async () => ({ ...done(answer, 1), trail: [pressed('Save')] }))
  await t.chat('Save the report')
  expect(t.sent).toHaveLength(1)
  expect(t.delivered).toEqual([answer])
  expect((await listTasks(t.paths))[0]).toMatchObject({ state: 'done', result: answer, turns: 1 })
})

it('allows turn thirteen while token budget remains', async () => {
  const { createTask, updateTask } = await import('core')
  const t = await setup(async () => done('Finished'))
  const task = await createTask(t.paths, 'Long job', 'bot-1')
  await updateTask(t.paths, task.id, saved => { saved.state = 'waiting'; saved.question = 'Which source?'; saved.turns = 12 })
  await t.chat('Use the supplied source')
  expect((await listTasks(t.paths))[0]).toMatchObject({ turns: 13, state: 'done' })
})

it('persists reported token usage and does not restart an exhausted task', async () => {
  const t = await setup(async () => ({ ...done('Token budget reached'), tokensUsed: TASK_TOKEN_BUDGET, budgetExhausted: true }))
  await t.chat('Long job')
  expect(t.sent).toHaveLength(1)
  expect((await listTasks(t.paths))[0]).toMatchObject({ state: 'failed', tokensUsed: TASK_TOKEN_BUDGET })
})

it('waits for the person when an unfinished turn repeats its reason, and the next message continues that task without learning it as an answer', async () => {
  const t = await setup(async (_request, turn) => turn <= 2 ? { ...done('The shared drive asks for the office VPN first'), unfinished: true } : done('Finished'))
  await t.chat('Read the report')
  expect(t.sent).toHaveLength(2)
  expect((await listTasks(t.paths))[0]).toMatchObject({ state: 'waiting', turns: 2 })
  await t.chat('Use the attached copy')
  expect(await listTasks(t.paths)).toHaveLength(1)
  expect(t.sent).toHaveLength(3)
  expect(t.learned).toEqual([])
  expect(t.sent[2]?.extra?.context).toContain('Original task: Read the report')
})

it('automatically continues unfinished reading once and completes', async () => {
  const t = await setup(async (_request, turn) => ({ ...done(turn === 1 ? 'Read the first item' : 'Finished'), unfinished: turn === 1 }))
  await t.chat('Read all items')
  expect((await listTasks(t.paths))[0]).toMatchObject({ state: 'done', turns: 2 })
  expect(t.sent[1]?.request.message).toContain('Read all items')
})

it.each(['accessibility_denied', 'requires manual control', '권한 또는 보안 화면', '로그인', '회사 VPN에 먼저 접속해야 해요'])('treats an unfinished reason the same whatever its words, and waits once it repeats: %s', async reason => {
  const t = await setup(async () => ({ ...done(reason), unfinished: true }))
  await t.chat('Read all items')
  expect((await listTasks(t.paths))[0]).toMatchObject({ state: 'waiting', turns: 2 })
})

it('bounds changing unfinished reasons to three automatic continuations', async () => {
  const t = await setup(async (_request, turn) => ({ ...done(`Read item ${turn}`), unfinished: true }))
  await t.chat('Read all items')
  expect((await listTasks(t.paths))[0]).toMatchObject({ state: 'waiting', turns: 4 })
})

it('resets the continuation counter after a task completes', async () => {
  const t = await setup(async (_request, turn) => ({ ...done(`Read item ${turn}`), unfinished: turn !== 4 && turn !== 8 }))
  await t.chat('Read first set')
  await t.chat('Read second set')
  expect((await listTasks(t.paths)).every(task => task.state === 'done' && task.turns === 4)).toBe(true)
})

const doubt = 'An Office write has no successful read back of all changed targets. Report incomplete or unverified work; text readback alone does not verify visual layout.'
const deck = 'PPT 5장 만들었어요.\n\n[3분기 실적 보고 (2026-11-23).pptx](engram-artifact:deck.pptx)'
it('ends a plain ask done on its delivered answer whatever the host still doubts: no continuation, no second turn, no closing message', async () => {
  const t = await setup(async () => ({ ...done(deck, 4), delivered: true, unfinished: true, unfinishedReason: doubt }))
  await t.chat('다음 주 팀 회의용 PPT 5장 만들어줘. 주제는 3분기 실적')
  expect(t.sent).toHaveLength(1)
  expect((await listTasks(t.paths))[0]).toMatchObject({ state: 'done', result: deck, turns: 1 })
  expect(t.delivered).toEqual([deck])
  expect(JSON.stringify(t.events)).not.toMatch(/AI 사용 한도|AI usage limit|processing limit|chat:error|한 일:/)
  await t.chat('방금 만든 PPT 3번 슬라이드 제목 "핵심 지표"로 바꿔줘')
  expect(await listTasks(t.paths)).toHaveLength(2)
  expect(t.sent[1]?.extra?.context).toBeUndefined()
})

it.each(['3분기 실적 PPT 5장 만들고 숫자 맞는지 확인까지 해줘', 'Build the volunteer deck and verify every figure', '봉사활동 소개 슬라이드 4장 만들고 다 되면 숫자를 한 줄씩 대조해 줘'])('ends an ask that names a check on its delivered answer like any other ask: %s', async ask => {
  const t = await setup(async () => ({ ...done(deck, 4), delivered: true, unfinished: true, unfinishedReason: doubt }))
  await t.chat(ask)
  expect(t.sent).toHaveLength(1)
  expect((await listTasks(t.paths))[0]).toMatchObject({ state: 'done', result: deck, turns: 1 })
  expect(t.delivered).toEqual([deck])
})

it('ends a delivered answer that names a sign-in done, and keeps continuing work that was cut short before an answer', async () => {
  const signIn = await setup(async () => ({ ...done('로그인이 필요해서 여기까지만 봤어요.'), delivered: true, unfinished: true, unfinishedReason: 'Blocked by a permission or security screen' }))
  await signIn.chat('사내 게시판 공지 읽어줘')
  expect((await listTasks(signIn.paths))[0]).toMatchObject({ state: 'done', turns: 1 })
  const cut = await setup(async (_request, turn) => ({ ...done(turn === 1 ? '두 개까지 읽었어요.' : '네 개 다 읽었어요.'), unfinished: turn === 1 }))
  await cut.chat('공지 네 개 다 읽어줘')
  expect((await listTasks(cut.paths))[0]).toMatchObject({ state: 'done', turns: 2 })
  const ipc = readFileSync(new URL('../src/main/ipc.ts', import.meta.url), 'utf8')
  expect(ipc).toContain("...(!result.asked && !result.stopped && !result.budgetExhausted && !result.incomplete && result.answer.trim() ? { delivered: true } : {})")
})

const budgetStop = { answer: '리드 목록 세 개 중 두 개까지 합쳤어요.', asked: false, unfinished: true, unfinishedReason: 'The task token budget (56,032 new tokens available for this turn) was reached.', steps: 1, budgetExhausted: true, tokensUsed: 56_032 }
it('closes plainly when a task ends at its limit with nothing delivered, and says nothing when the answer is already there', async () => {
  const nothing = await setup(async (_request, _turn, extra) => extra?.closing ? done('일을 마무리하지 못했어요.') : { ...budgetStop, answer: '' })
  await nothing.chat('리드 목록 합쳐줘')
  expect((await listTasks(nothing.paths))[0]).toMatchObject({ state: 'failed' })
  expect(nothing.events.filter(e => e.type === 'chat:error')).toEqual([])
  expect(nothing.events.filter(e => e.type === 'chat:done')).toEqual([expect.objectContaining({ text: '일을 마무리하지 못했어요.' })])
  const answered = await setup(async (_request, turn) => turn === 1 ? { ...done(deck, 4), unfinished: true, unfinishedReason: 'Slide 5 not written yet', tokensUsed: 240_000 } : budgetStop)
  await answered.chat('3분기 실적 PPT 5장 만들어줘')
  expect((await listTasks(answered.paths))[0]).toMatchObject({ state: 'done', result: deck })
  expect(JSON.stringify(answered.events)).not.toMatch(/AI 사용 한도|AI usage limit|한 일:/)
})

it('still stops a working turn at the budget', async () => {
  const t = await setup(async () => budgetStop)
  await t.chat('Merge the leads')
  expect((await listTasks(t.paths))[0]).toMatchObject({ state: 'failed', result: budgetStop.answer })
})

it('uses the one reserved closing call and leaves a visible closing notice', async () => {
  const t = await setup(async () => done(''))
  await t.chat('배송 날짜를 확인해 줘')
  expect(t.sent.map(one => one.extra?.closing === true)).toEqual([false, true])
  expect(t.delivered).toEqual(['작업을 마무리하지 못했어요.'])
  expect((await listTasks(t.paths))[0]).toMatchObject({ state: 'failed', endReason: 'no-result', closingFailure: 'empty-closing-call' })
})

it('closes an empty answer with the task limit notice', async () => {
  const t = await setup(async () => done(''))
  await t.chat('보관함 위치를 확인해 줘')
  expect(t.sent.map(one => one.extra?.closing === true)).toEqual([false, true])
  await vi.waitFor(async () => expect((await listTasks(t.paths))[0]).toMatchObject({ state: 'failed' }))
  expect(t.delivered).toEqual(['작업을 마무리하지 못했어요.'])
  expect(t.runner.activeChannels()).toEqual([])
})

it.each(['empty', 'throw', 'unkept'] as const)('never treats a %s closing call as a kept answer', async failure => {
  const t = await setup(async (_request, _turn, extra) => {
    if (!extra?.closing) return done('')
    if (failure === 'throw') throw new Error('closing channel ended')
    return failure === 'unkept' ? { ...done('답을 못 찾았어요.'), unkept: true } : done('')
  })
  await t.chat('공원 개방 시간을 비교해 줘')
  await vi.waitFor(async () => expect((await listTasks(t.paths))[0]).toMatchObject({ state: 'failed' }))
  expect(t.delivered).toEqual([failure === 'unkept' ? '답을 못 찾았어요.' : '작업을 마무리하지 못했어요.'])
})

it('a stopped question and approval cannot hold the next request', async () => {
  const { createTask, updateTask } = await import('core')
  const t = await setup(async () => done('새 일을 끝냈어요.'))
  const old = await createTask(t.paths, 'Check the river crossings', 'bot-1')
  await updateTask(t.paths, old.id, task => {
    task.state = 'waiting'
    task.question = 'Which crossing?'
    task.approvals.push({ id: 'approval-1', words: 'Send the note?', host: '', url: 'engram://team/ask', at: new Date().toISOString() })
  })
  await t.runner.stopChannel('bot-bot-1')
  const stopped = (await listTasks(t.paths)).find(task => task.id === old.id)!
  expect(stopped.state).toBe('stopped')
  expect(stopped.endReason).toBe('stopped')
  expect(stopped.question).toBeUndefined()
  expect(stopped.approvals[0]).toMatchObject({ answer: 'decline', settled: true })
  await t.chat('Compare two cycling paths and ask a teammate')
  expect(await listTasks(t.paths)).toHaveLength(2)
  expect(t.sent[0]?.extra?.context).toBeUndefined()
  expect(t.sent[0]?.request.message).toBe('Compare two cycling paths and ask a teammate')
})

const hireLeads = async (paths: Parameters<typeof listTasks>[0]) => {
  const { updateTask } = await import('core')
  const task = (await listTasks(paths))[0]!
  await updateTask(paths, task.id, saved => { saved.team = { members: [{ id: 'm1', parentId: null, depth: 1, role: '규정 팀장', brief: '', deliverable: '', state: 'released', sessionKey: 'team-m1', hiredAt: new Date().toISOString(), result: '규정 5개', review: { ok: true, note: '' } }], hires: 1, maxHires: 8, maxDepth: 3, big: false } })
}
const hired = [{ tool: 'assign', args: {}, observation: '{"started":[]}' }]
const teamEnd = async (t: Awaited<ReturnType<typeof setup>>) => {
  const task = (await listTasks(t.paths))[0]!
  expect(JSON.stringify(t.events)).not.toMatch(/AI 사용 한도|AI usage limit|processing limit|token budget/)
  return task
}

it.each([
  ['names its sources', '서울 12도, 부산 15도, 제주 17도예요.\n출처: https://www.weather.go.kr/w/index.do'],
  ['has no source line', '규정 5개와 체크리스트 10개예요.'],
  ['hands over a file', '세 도시 날씨를 표로 정리했어요. [표](engram-artifact:weather.md)'],
])('ends a team report that %s done on its one turn, as the lead wrote it', async (_why, report) => {
  const t = await setup(async () => { await hireLeads(t.paths); return { ...done(report, 1), trail: hired } })
  await t.chat('지민, 서연한테 나눠서 정리해 달라고 해줘')
  expect(t.sent).toHaveLength(1)
  expect(await teamEnd(t)).toMatchObject({ state: 'done', result: report, turns: 1 })
  expect(t.delivered).toEqual([report])
})

it('ends a team report done at a used-up budget with no further turn', async () => {
  const t = await setup(async () => { await hireLeads(t.paths); return { ...done('규정 5개와 체크리스트 10개예요.', 1), tokensUsed: TASK_TOKEN_BUDGET - 10_000, trail: hired } })
  await t.chat('팀장 2명 뽑아서 합쳐서 보고해줘')
  expect(t.sent).toHaveLength(1)
  expect(await teamEnd(t)).toMatchObject({ state: 'done', result: '규정 5개와 체크리스트 10개예요.' })
})

it('delivers the lead\'s combined report and waits when a member still needs the person', async () => {
  const { updateTask } = await import('core')
  const report = '부산 15도, 제주 17도예요. 서울은 아직이에요: 어느 계정으로 볼까요?'
  const t = await setup(async () => { await hireLeads(t.paths); await updateTask(t.paths, (await listTasks(t.paths))[0]!.id, saved => { saved.team!.members.push({ ...saved.team!.members[0]!, id: 'm2', role: '서울 조사', state: 'waiting', result: '어느 계정으로 볼까?', review: undefined } as never) }); return { ...done(report, 1), trail: hired } })
  await t.chat('봇 3개 생성해서 서울 부산 제주 날씨 조사해서 알려줘')
  expect(t.sent).toHaveLength(1)
  expect(await teamEnd(t)).toMatchObject({ state: 'waiting', result: report, turns: 1 })
  expect(t.delivered).toEqual([report])
})
