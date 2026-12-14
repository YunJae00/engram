import { cp, mkdtemp, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, expect, it, vi } from 'vitest'
import { addUnread, createTask, listTasks, TASK_TOKEN_BUDGET, updateTask, type DelegatedTask, type VaultPaths } from 'core'
import { command, done, setup } from './task-runner-fixture.js'
import { readResume } from '../src/main/record-store.js'
import { restartTask } from '../src/main/runner.js'
import { fakeClock } from './helpers/fake-clock.js'

beforeEach(() => { fakeClock() })

const crashed = async (paths: VaultPaths, goal: string, change: (task: DelegatedTask) => void = () => undefined, at = new Date()) => {
  const task = await createTask(paths, goal, 'bot-1')
  await updateTask(paths, task.id, t => { t.state = 'running'; t.turns = 1; change(t) }, at)
  return task.id
}
const stateOf = async (paths: VaultPaths, id: string) => (await listTasks(paths)).find(t => t.id === id)!

it('a job with no parts continues with one lead step that gets its record card and committed actions', async () => {
  const t = await setup(async () => done('다시 이어서 할게요. 화분 셋 다 옮겼어요.'))
  const id = await crashed(t.paths, '베란다 화분 세 개 사진 폴더로 정리해줘', task => { task.record = { done: [{ at: new Date().toISOString(), kind: 'action', text: 'file_move' }], next: 'Two photos still to move.', actions: [{ tool: 'file_move', args: { from: 'a.jpg', to: '화분/a.jpg' } }] } })
  await t.runner.resume()
  await vi.waitFor(async () => expect((await stateOf(t.paths, id)).state).toBe('done'))
  expect(t.sent).toHaveLength(1)
  expect(t.sent[0]!.request.message).toContain('Left: Two photos still to move.')
  expect(t.sent[0]!.request.message).toContain('- file_move {"from":"a.jpg","to":"화분/a.jpg"}')
  expect(t.sent[0]!.extra).toMatchObject({ quiet: true, waits: true })
})

it('an always-for-this-job approval given before the restart does not cover the same kind of action after it', async () => {
  const granted = command('ls 사진')
  const given = { id: 'a-1', words: granted.words, host: '', url: granted.url, at: new Date(Date.now() - 1000).toISOString(), answer: 'approve-task' as const, settled: true }
  const asks: string[] = []
  const script = async (request: { channel?: string }, _turn: number, _extra: unknown, runner: Awaited<ReturnType<typeof setup>>['runner']) => { asks.push(await runner.askFor(request.channel!, async () => 'approve', 0)!(command('mv 사진/b.jpg 화분/'))); return done('옮겼어요.') }
  const kept = await setup(script)
  const id = await crashed(kept.paths, '사진 정리 이어서 해줘', task => { task.state = 'waiting'; task.approvals = [given] })
  await kept.chat('계속해줘')
  expect(asks).toEqual(['approve'])
  expect((await stateOf(kept.paths, id)).approvals).toHaveLength(1)
  asks.length = 0
  const t = await setup(script)
  const after = await crashed(t.paths, '사진 정리 이어서 해줘', task => { task.approvals = [given] })
  await t.runner.resume()
  await vi.waitFor(async () => expect((await stateOf(t.paths, after)).state).toBe('waiting'))
  expect(asks).toEqual(['later'])
  expect((await stateOf(t.paths, after)).approvals.map(a => [a.words.endsWith('mv 사진/b.jpg 화분/'), a.answer])).toEqual([[false, 'approve-task'], [true, undefined]])
})

it('leaves a job waiting on an unanswered card or on the person\'s answer, and starts no step for it', async () => {
  const t = await setup(async () => done('unused'))
  const card = await crashed(t.paths, '견적서 메일로 보내줘', task => { task.state = 'waiting'; task.approvals = [{ id: 'a-1', words: '견적서 보내기', host: 'mail', url: 'mailto:kim@example.com', at: new Date().toISOString() }] })
  const asked = await crashed(t.paths, '회의실 잡아줘', task => { task.state = 'waiting'; task.question = '몇 명이 쓰세요?' })
  await t.runner.resume()
  await new Promise(go => setTimeout(go, 50))
  expect(t.sent).toEqual([])
  expect(await stateOf(t.paths, card)).toMatchObject({ state: 'waiting', approvals: [{ id: 'a-1' }] })
  expect((await stateOf(t.paths, card)).approvals[0]!.answer).toBeUndefined()
  expect(await stateOf(t.paths, asked)).toMatchObject({ state: 'waiting', question: '몇 명이 쓰세요?' })
})

it('a job waiting on an unanswered card or on the person\'s answer while a teammate still works gets the restart step now, and still waits for the person after it', async () => {
  const working = () => ({ members: [{ id: 'm1', parentId: null, depth: 1, role: '하린', brief: '동네 꽃집 세 곳 영업시간', background: true, state: 'working' as const, sessionKey: 'k1', hiredAt: new Date().toISOString() }], hires: 1, maxHires: 6, maxDepth: 2, big: false })
  const cases: [string, (task: DelegatedTask) => void, (task: DelegatedTask) => void][] = [
    ['꽃집 목록 정리해서 엄마한테 문자 보내줘', task => { task.approvals = [{ id: 'a-1', words: '엄마에게 문자 보내기', host: 'sms', url: 'sms:010', at: new Date().toISOString() }] }, task => expect(task.approvals.map(a => [a.id, a.answer])).toEqual([['a-1', undefined]])],
    ['꽃집 알아보고 꽃다발도 골라줘', task => { task.question = '예산은 얼마 정도예요?' }, task => expect(task.question).toBe('예산은 얼마 정도예요?')],
  ]
  for (const [goal, hold, kept] of cases) {
    const t = await setup(async () => done('다시 이어서 할게요.'))
    const id = await crashed(t.paths, goal, task => { task.state = 'waiting'; task.team = working(); hold(task) })
    await t.runner.resume()
    await vi.waitFor(async () => expect((await stateOf(t.paths, id)).turns).toBe(2))
    await vi.waitFor(async () => expect((await stateOf(t.paths, id)).state).toBe('waiting'))
    expect(t.sent).toHaveLength(1)
    expect(t.sent[0]!.extra).toMatchObject({ quiet: true, waits: true })
    kept(await stateOf(t.paths, id))
    expect((await stateOf(t.paths, id)).team!.members[0]).toMatchObject({ state: 'hired', background: true })
  }
})

it('resumes within the original due time and closes an overdue job without a model step', async () => {
  const t = await setup(async () => done('unused'))
  const third = await crashed(t.paths, '사진 백업해줘', task => { task.record = { done: [], resumes: 2 } })
  await t.runner.resume()
  await vi.waitFor(async () => expect((await stateOf(t.paths, third)).state).toBe('done'))
  expect(t.sent).toHaveLength(1)
  const other = await setup(async () => done('unused'))
  const stale = await crashed(other.paths, '영수증 모아줘', task => { task.dueAt = new Date(Date.now() - 1).toISOString() }, new Date(Date.now() - 25 * 60 * 60 * 1000))
  await other.runner.resume()
  await vi.waitFor(async () => expect((await stateOf(other.paths, stale)).state).toBe('failed'))
  expect(other.sent).toEqual([])
})

it('a resumed scheduled job keeps its schedule flag, a message from the person stays for the resumed step, and the job budget carries over', async () => {
  const t = await setup(async () => done('unused'))
  const scheduled = await crashed(t.paths, '매일 아침 환율 정리해줘', task => { task.scheduled = true; task.tokensUsed = TASK_TOKEN_BUDGET; addUnread(task, '엔화도 같이 봐줘') })
  await t.runner.resume()
  await vi.waitFor(async () => expect((await stateOf(t.paths, scheduled)).state).toBe('failed'))
  expect(t.sent).toEqual([])
  expect(await stateOf(t.paths, scheduled)).toMatchObject({ scheduled: true, close: { fixedKind: 'limit' } })
  const other = await setup(async () => done('unused'))
  await crashed(other.paths, '매일 아침 환율 정리해줘', task => { addUnread(task, '엔화도 같이 봐줘') })
  await other.runner.resume()
  expect((await readResume(other.paths, 'bot-1', [])).text).toContain('User messages saved for this model call: ["엔화도 같이 봐줘"]')
})

it('the app and the runner take the same decision for the same tasks file', async () => {
  const t = await setup(async () => done('이어서 끝냈어요.'))
  const id = await crashed(t.paths, '도서관 세 곳 휴관일 알아봐줘', task => { task.team = { members: [{ id: 'm1', parentId: null, depth: 1, role: '하린', brief: '중앙도서관 휴관일', background: true, state: 'done', result: '월요일', sessionKey: 'k1', hiredAt: new Date().toISOString() }, { id: 'm2', parentId: null, depth: 1, role: '태오', brief: '남부도서관 휴관일', state: 'working', sessionKey: 'k2', hiredAt: new Date().toISOString() }], hires: 2, maxHires: 6, maxDepth: 2, big: false } })
  const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  const copy = { cache: join(await mkdtemp(join(temporary, 'engram-resume-same-')), '.engram') } as VaultPaths
  await cp(t.paths.cache, copy.cache, { recursive: true })
  const now = new Date()
  expect(await restartTask(copy, id, now)).toBe('resume')
  await t.runner.resume()
  const shape = (task: DelegatedTask) => ({ resumes: task.record?.resumes, parts: task.team!.members.map(m => [m.state, m.background]) })
  expect(shape(await stateOf(t.paths, id))).toEqual(shape(await stateOf(copy, id)))
  expect(JSON.parse(await readFile(join(copy.cache, 'tasks.json'), 'utf8')).tasks[0].state).toBe('queued')
})

it('a teammate that finishes after a restart while the job waits for the person still brings one report once the person answers or decides the card', async () => {
  const working = () => ({ members: [{ id: 'm1', parentId: null, depth: 1, role: '유나', brief: '제주 렌터카 세 곳 요금', background: true, state: 'working' as const, sessionKey: 'k1', hiredAt: new Date().toISOString() }], hires: 1, maxHires: 6, maxDepth: 2, big: false })
  const cases: [string, (task: DelegatedTask) => void, (t: Awaited<ReturnType<typeof setup>>, id: string) => Promise<unknown>][] = [
    ['렌터카 요금 비교하고 숙소도 같이 봐줘', task => { task.question = '며칠 묵으세요?' }, t => t.chat('2박이요')],
    ['렌터카 요금 비교해서 아빠한테 카톡 보내줘', task => { task.approvals = [{ id: 'a-1', words: '아빠에게 카톡 보내기', host: 'kakao', url: 'kakao:dad', at: new Date().toISOString() }] }, (t, id) => t.call('tasks:decide', id, 'a-1', 'approve')],
  ]
  for (const [goal, hold, answer] of cases) {
    const t = await setup(async () => done('렌터카 요금 정리했어요.'))
    const id = await crashed(t.paths, goal, task => { task.state = 'waiting'; task.team = working(); hold(task) })
    await t.runner.resume()
    await vi.waitFor(async () => expect((await stateOf(t.paths, id)).state).toBe('waiting'))
    await updateTask(t.paths, id, task => { Object.assign(task.team!.members[0]!, { state: 'done', result: '세 곳 요금', finishedAt: new Date().toISOString() }) })
    await t.runner.report(id, 'bot-bot-1')
    await new Promise(go => setTimeout(go, 50))
    expect(t.sent).toHaveLength(1)
    await answer(t, id)
    await vi.waitFor(async () => expect((await stateOf(t.paths, id)).state).toBe('done'))
    expect(t.sent.map(one => !!one.extra?.report)).toEqual([false, false, true])
  }
})
