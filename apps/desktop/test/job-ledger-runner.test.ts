import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { TASK_TOKEN_BUDGET, createTask, readBotTranscript, resultKey, friendLanded, reopenFriendPart, markLate, jobParts, jobState, listTasks, partFact, resultOwed, settleMember, updateTask, type DelegatedTask, type PartFate, type TaskTeam, type TeamMember } from 'core'
import { done, setup } from './task-runner-fixture.js'
import { taskLimitMessage } from '../src/main/task-closing.js'
import { readCard } from '../../../packages/core/test/result-card.js'

type World = Awaited<ReturnType<typeof setup>>
type Step = 'answers' | 'empty' | 'throws' | 'unkept' | 'errors' | 'asks'
const CHANNEL = 'bot-bot-1'
const NOW = () => new Date().toISOString()
const member = (id: string, more: Partial<TeamMember> = {}): TeamMember => ({ id, parentId: null, depth: 1, role: id === 'm1' ? '민수' : '가을', brief: '이번 주 환율 흐름 알아보기', botId: `mate-${id}`, lookup: true, background: true, state: 'working', sessionKey: `team-x-${id}`, hiredAt: NOW(), ...more })
const helper = (id: string, more: Partial<TeamMember> = {}): TeamMember => { const m = member(id, { role: 'helper', ...more }); delete m.botId; return m }
const teamOf = (...members: TeamMember[]): TaskTeam => ({ members, ask: '이번 주 환율 흐름', hires: members.length, maxHires: 6, maxDepth: 2, big: false })
const QUESTION = '이 표, 동아리 게시판에도 올려 둘까요?'
const item = { text: '원달러는 주 초 1,380원에서 1,392원으로 올랐어요', sources: ['https://fx.example/week'] }

const ENDINGS: Record<string, { end(m: TeamMember): void; fate: PartFate }> = {
  'hands back done': { end: m => settleMember(m, { answer: '', handBack: { items: [item], status: 'done' } }, NOW()), fate: { as: 'found' } },
  'hands back partial': { end: m => { m.want = 3; settleMember(m, { answer: '', handBack: { items: [item], status: 'partial' } }, NOW()) }, fate: { as: 'found' } },
  'hands back nothing': { end: m => settleMember(m, { answer: '', handBack: { items: [], status: 'nothing' } }, NOW()), fate: { as: 'nothing' } },
  'ends without hand_back': { end: m => { settleMember(m, { answer: '찾아보고 있었는데요' }, NOW()); m.ended = 'no-result' }, fate: { as: 'ended', reason: 'no-result' } },
  throws: { end: m => { settleMember(m, { answer: '' }, NOW()); m.ended = 'error' }, fate: { as: 'ended', reason: 'error' } },
  aborted: { end: m => { settleMember(m, { answer: '' }, NOW()); m.ended = 'stopped' }, fate: { as: 'ended', reason: 'stopped' } },
  late: { end: m => { m.late = true; settleMember(m, { answer: '' }, NOW()); m.ended = 'timed-out' }, fate: { as: 'ended', reason: 'timed-out' } },
}
const RESULT_STEPS: Record<string, Step[]> = { answers: ['answers'], 'empty once': ['empty', 'answers'], 'throws once': ['throws', 'answers'], 'throws twice': ['throws', 'throws'], 'empty twice': ['empty', 'empty'], 'empty then throws': ['empty', 'throws'], 'errors once': ['errors', 'answers'], 'errors twice': ['errors', 'errors'], 'throws then errors': ['throws', 'errors'], 'asks once': ['asks', 'answers'], 'asks twice': ['asks', 'asks'], 'asks then empty': ['asks', 'empty'], 'throws then asks': ['throws', 'asks'] }

const job = async (s: World): Promise<DelegatedTask> => (await listTasks(s.paths))[0]!
const reports = (s: World) => s.sent.filter(one => one.extra?.report)
const fixedLines = (s: World) => s.events.filter(event => event.type === 'chat:done' && (event.text === taskLimitMessage(true) || event.text === taskLimitMessage(false)))
const closing = (s: World) => s.events.filter(event => event.type === 'chat:done' && event.text.startsWith('결과:'))
const resultRows = async (s: World) => { const key = resultKey((await job(s)).id); return (await readBotTranscript(s.paths, 'bot-1', Infinity)).filter(turn => turn.key === key) }
const ended = async (s: World) => vi.waitFor(async () => { const task = await job(s); expect(['done', 'failed', 'stopped']).toContain(task.state); expect(s.runner.activeChannels()).toEqual([]); return task })

function scripted(steps: Step[], ack: (s: World) => Promise<void>): { s: Promise<World> } {
  let left = [...steps]
  const world: { s?: World } = {}
  const s = setup(async (request, turn, extra) => {
    if (turn === 1) { await ack(world.s!); return done('민수한테 맡겼어요.') }
    if (!extra?.report) return done(`답: ${request.message}`)
    const step = left.shift() ?? 'answers'
    if (step === 'throws') throw new Error('the model call failed')
    if (step === 'errors') return { ...done(''), unfinished: true, errored: 'the model call failed' }
    if (step === 'asks') return { ...done(QUESTION), asked: true, unfinished: true }
    return step === 'unkept' ? { ...done('결과: 정리했어요.'), unkept: true } : done(step === 'answers' ? '결과: 정리했어요.' : '')
  }).then(made => { world.s = made; return made })
  void left
  left = [...steps]
  return { s }
}
const seedTeam = (...members: TeamMember[]) => async (s: World) => { await updateTask(s.paths, (await listTasks(s.paths)).at(-1)!.id, t => { t.team = teamOf(...members) }) }
const endParts = async (s: World, how: (m: TeamMember) => void) => updateTask(s.paths, (await job(s)).id, t => { for (const m of t.team!.members) if (m.state === 'working' || m.state === 'hired') how(m) })

describe('a handed-out job ends delivered with one closing turn, or failed with the fixed line', () => {
  for (const [ending, { end, fate }] of Object.entries(ENDINGS)) for (const [steps, script] of Object.entries(RESULT_STEPS)) for (const aside of [false, true]) {
    it(`part ${ending} × result step ${steps}${aside ? ' × a message in between' : ''}`, async () => {
      const s = await scripted(script, seedTeam(member('m1'), member('m2'))).s
      await s.chat('민수라는 팀원 두고 요번 주 환율 흐름 조사 좀 부탁해줘')
      expect(jobState(await job(s))).toBe('running')
      if (aside) {
        await s.chat('참, 오늘 저녁에 비 온대?')
        expect((await listTasks(s.paths)).map(t => t.state)).toEqual(['waiting', 'done'])
        expect(jobState(await job(s))).toBe('running')
      }
      await endParts(s, end)
      expect(jobState(await job(s))).toBe('reporting')
      expect(resultOwed(await job(s))).toBe(true)
      await s.runner.report((await job(s)).id, CHANNEL)
      const task = await ended(s)
      const reportCount = script.indexOf('answers') >= 0 ? script.indexOf('answers') + 1 : script.length + 1
      expect(reports(s)).toHaveLength(reportCount)
      for (const one of reports(s)) {
        const card = readCard(one.request.message)
        expect(card.alike ? [card.alike, card.alike] : card.parts.map(() => 'found')).toEqual([fate, fate].map(one => one.as === 'ended' ? one.reason : one.as))
        expect(card.parts).toHaveLength(card.alike ? 0 : 2)
        expect(card.fact).toMatch(/^No part is running; nothing more will arrive\./)
      }
      expect(jobParts(task).map(partFact)).toMatchObject([fate, fate])
      expect(jobState(task)).toBe('delivered')
      expect(closing(s)).toHaveLength(1)
      expect(fixedLines(s)).toHaveLength(0)
      expect(jobParts(task).map(m => m.told)).toEqual([true, true])
      await s.runner.report(task.id, CHANNEL)
      expect(reports(s)).toHaveLength(reportCount)
      expect(closing(s).length + fixedLines(s).length).toBe(1)
    })
  }
})

describe('the reproduced sequence: hand out, an unrelated question while it runs, then the parts end without a result', () => {
  it('the result step is told that both parts ended without a result and that nothing is running, and the job closes delivered on that one turn', async () => {
    const s = await scripted(['answers'], seedTeam(member('m1'), member('m2'))).s
    await s.chat('가을이라는 팀원 두고 다음 달 전시 일정 조사 좀 부탁해줘')
    await s.chat('1 더하기 1은 뭐야?')
    await endParts(s, ENDINGS['ends without hand_back']!.end)
    await s.runner.report((await job(s)).id, CHANNEL)
    const task = await ended(s)
    const prompt = reports(s)[0]!.request.message
    expect(prompt).toContain('Every part ended the same way: it finished empty-handed: ')
    expect(prompt).not.toContain('Results:')
    expect(prompt).toContain('\nNo part is running; nothing more will arrive.')
    expect(prompt).not.toMatch(/\[unfinished\]|\[working\]|is coming/)
    expect(jobState(task)).toBe('delivered')
    expect(closing(s)).toHaveLength(1)
  })

  it('parts that end while the person\'s other question is being answered are reported right after it, not dropped', async () => {
    const world: { s?: World } = {}
    const s = world.s = await setup(async (request, turn, extra, runner) => {
      if (turn === 1) { await seedTeam(member('m1'))(world.s!); return done('민수한테 맡겼어요.') }
      if (extra?.report) return done('결과: 민수가 못 찾았어요.')
      await endParts(world.s!, ENDINGS.throws!.end)
      await runner.report((await job(world.s!)).id, CHANNEL)
      return done(`답: ${request.message}`)
    })
    await s.chat('요번 주 환율 흐름, 민수한테 조사 좀 부탁해줘')
    await s.chat('참, 달러 말고 엔화는 어디서 봐?')
    expect(jobState(await ended(s))).toBe('delivered')
    expect(s.sent.map(one => !!one.extra?.report)).toEqual([false, false, true])
  })

  it('a job whose parts ended is never replaced or stopped by the person\'s next message, with or without a report already asked for', async () => {
    const s = await scripted(['answers'], seedTeam(member('m1'))).s
    await s.chat('환율 조사, 민수한테 좀 부탁해줘')
    await endParts(s, ENDINGS.aborted!.end)
    await s.chat('그건 그렇고 점심 뭐 먹지?')
    const task = await ended(s)
    expect(task.log.map(line => line.line)).not.toContain('Replaced by a new message')
    expect(jobState(task)).toBe('delivered')
    expect(closing(s)).toHaveLength(1)
  })
})

describe('a result step that asks the person instead of writing the result', () => {
  it('never leaves the job waiting on the person: no question is kept, the result step runs again by itself, and their next message is its own job', async () => {
    const s = await scripted(['asks', 'answers'], seedTeam(member('m1'), member('m2'))).s
    await s.chat('금리 흐름 조사, 민수랑 가을한테 나눠서 부탁해줘')
    await endParts(s, ENDINGS['hands back done']!.end)
    await s.runner.report((await job(s)).id, CHANNEL)
    const task = await ended(s)
    expect(task.question).toBeUndefined()
    expect(task.log.map(line => line.line)).not.toContain('Waiting for your answer')
    expect(s.delivered).toContain(QUESTION)
    expect(reports(s).map(one => readCard(one.request.message).parts.map(part => part.state))).toEqual([['done', 'done'], ['done', 'done']])
    expect(jobState(task)).toBe('delivered')
    expect(closing(s)).toHaveLength(1)
    await s.chat('응 올려 둬')
    expect(s.learned).toEqual([])
    expect((await listTasks(s.paths)).map(t => t.state)).toEqual(['done', 'done'])
    expect(s.sent.at(-1)!.extra?.context ?? '').not.toContain('answers your question')
  })

  it('at the due time, with a part still at work, the job stays open and the part that lands gets the closing card', async () => {
    const s = await scripted(['asks', 'answers'], seedTeam(member('m1'), member('m2'))).s
    await s.chat('환율이랑 금리, 민수랑 가을한테 나눠서 조사 좀 부탁해줘')
    await updateTask(s.paths, (await job(s)).id, t => { ENDINGS['hands back done']!.end(t.team!.members[0]!); t.team!.members[1]!.late = true })
    await s.runner.report((await job(s)).id, CHANNEL)
    await vi.waitFor(() => expect(reports(s)).toHaveLength(1))
    await vi.waitFor(() => expect(s.runner.activeChannels()).toEqual([]))
    const open = await job(s)
    expect(open.question).toBeUndefined()
    expect(jobState(open)).toBe('running')
    expect(fixedLines(s)).toHaveLength(0)
    await endParts(s, ENDINGS['hands back done']!.end)
    await s.runner.report(open.id, CHANNEL)
    const task = await ended(s)
    expect(jobState(task)).toBe('delivered')
    expect(jobParts(task).map(m => m.told)).toEqual([true, true])
    expect(closing(s)).toHaveLength(1)
    expect(fixedLines(s)).toHaveLength(0)
  })
})

describe('the due time and a part that lands after it', () => {
  it('an interim step tells what is back and names the running part; when that part lands the whole result is written once more into the same message, and the job closes then', async () => {
    const s = await scripted(['answers', 'answers'], seedTeam(member('m1'), member('m2'))).s
    await s.chat('환율이랑 금리, 민수랑 가을한테 나눠서 조사 좀 부탁해줘')
    await updateTask(s.paths, (await job(s)).id, t => { ENDINGS['hands back done']!.end(t.team!.members[0]!); t.team!.members[1]!.late = true })
    await s.runner.report((await job(s)).id, CHANNEL)
    await vi.waitFor(() => expect(reports(s)).toHaveLength(1))
    await vi.waitFor(() => expect(s.runner.activeChannels()).toEqual([]))
    const interim = readCard(reports(s)[0]!.request.message)
    expect(interim.parts.map(part => part.state)).toEqual(['done', 'working'])
    expect(interim.fact).toMatch(/^Still running: 가을\./)
    expect(await job(s)).toMatchObject({ state: 'waiting', awaitingEmployees: true })
    expect(jobState(await job(s))).toBe('running')
    expect((await job(s)).team!.members.map(m => m.told)).toEqual([true, undefined])
    await endParts(s, ENDINGS.late!.end)
    await s.runner.report((await job(s)).id, CHANNEL)
    const task = await ended(s)
    const last = readCard(reports(s)[1]!.request.message)
    expect(last.parts.map(part => [part.who, part.state, part.told])).toEqual([['민수', 'done', true], ['가을', 'ended:timed-out', undefined]])
    expect(last.fact).toMatch(/^No part is running/)
    expect(last.fact).toContain('This replaces your earlier result message where it stands')
    expect(jobState(task)).toBe('delivered')
    expect(closing(s)).toHaveLength(2)
    expect(await resultRows(s)).toHaveLength(1)
    expect(fixedLines(s)).toHaveLength(0)
  })

  it('an interim step that fails leaves the job running with its part at work; the closing turn still comes when the part ends', async () => {
    const s = await scripted(['throws', 'answers'], seedTeam(member('m1'), member('m2'))).s
    await s.chat('환율이랑 금리, 민수랑 가을한테 나눠서 조사 좀 부탁해줘')
    await updateTask(s.paths, (await job(s)).id, t => { ENDINGS['hands back done']!.end(t.team!.members[0]!) })
    await s.runner.report((await job(s)).id, CHANNEL)
    await vi.waitFor(() => expect(s.runner.activeChannels()).toEqual([]))
    expect(await job(s)).toMatchObject({ state: 'waiting', awaitingEmployees: true })
    expect((await job(s)).team!.members[1]!.state).toBe('working')
    expect(fixedLines(s)).toHaveLength(0)
    await endParts(s, ENDINGS['hands back done']!.end)
    await s.runner.report((await job(s)).id, CHANNEL)
    const task = await ended(s)
    expect(readCard(reports(s).at(-1)!.request.message).parts).toHaveLength(2)
    expect(jobState(task)).toBe('delivered')
    expect(closing(s)).toHaveLength(1)
  })
})

describe('a friend\'s bot that has not answered by the due time, or was away from the start', () => {
  const friend = (more: Partial<TeamMember> = {}): TeamMember => member('m2', { role: '달빛', friend: 'fr-1', brief: '공방 언제까지 여는지', botId: undefined, lookup: undefined, ...more })
  const landed = async (s: World, back: { answer?: string; reason?: string }) => { let how: ReturnType<typeof friendLanded>; await updateTask(s.paths, (await job(s)).id, t => { how = friendLanded(t, 'm2', back, NOW()) }); return how }
  const idle = async (s: World) => vi.waitFor(async () => { expect(s.runner.activeChannels()).toEqual([]); return job(s) })

  it('the due-time card says the friend\'s bot is still out and the job stays open: no fixed line, nothing ends it, and the answer that lands later gets the one closing card', async () => {
    const s = await scripted(['answers', 'answers'], seedTeam(member('m1'), friend())).s
    await s.chat('환율은 민수가 보고, 공방 마감 시간은 달빛한테 물어봐줘')
    const id = (await job(s)).id
    await updateTask(s.paths, id, t => { ENDINGS['hands back done']!.end(t.team!.members[0]!); markLate(t) })
    await s.runner.report(id, CHANNEL)
    await vi.waitFor(() => expect(reports(s)).toHaveLength(1))
    const open = await idle(s)
    const interim = readCard(reports(s)[0]!.request.message)
    expect(interim.parts.map(part => [part.who, part.state])).toEqual([['민수', 'done'], ['달빛', 'waiting for their bot; its answer comes here by itself']])
    expect(interim.fact).toMatch(/^Still running: 달빛\./)
    expect(open).toMatchObject({ state: 'waiting', awaitingEmployees: true })
    expect(jobState(open)).toBe('running')
    expect(open.team!.members.map(m => [m.state, m.told])).toEqual([['done', true], ['working', undefined]])
    expect(fixedLines(s)).toHaveLength(0)
    expect(s.notified).toEqual([])
    await s.runner.report(id, CHANNEL)
    expect(await idle(s)).toMatchObject({ state: 'waiting' })
    await s.chat('참, 내일 아침에 우산 챙겨야 해?')
    expect((await listTasks(s.paths)).map(t => t.state)).toEqual(['waiting', 'done'])
    expect(reports(s)).toHaveLength(1)
    expect(await landed(s, { answer: '저녁 아홉 시까지 열어요.' })).toBe('late')
    await s.runner.report(id, CHANNEL)
    const task = await ended(s)
    expect(readCard(reports(s)[1]!.request.message).parts.map(part => [part.who, part.state, part.told])).toEqual([['민수', 'done', true], ['달빛', 'done', undefined]])
    expect(jobState(task)).toBe('delivered')
    expect(jobParts(task).map(m => m.told)).toEqual([true, true])
    expect(closing(s)).toHaveLength(2)
    expect(await resultRows(s)).toHaveLength(1)
    expect(fixedLines(s)).toHaveLength(0)
  })

  it('a friend\'s bot that was away when asked, as the only part: the turn that asked leaves the job open with no fixed line, and it closes on the answer or on the word that none came', async () => {
    for (const back of [{ answer: '저녁 아홉 시까지 열어요.' }, { reason: 'not_delivered' }]) {
      const s = await scripted(['answers'], seedTeam(friend({ late: true }))).s
      await s.chat('공방 마감 시간 좀 달빛한테 물어봐줘')
      const open = await idle(s)
      expect(open).toMatchObject({ state: 'waiting' })
      expect(jobState(open)).toBe('running')
      expect(reports(s)).toHaveLength(0)
      expect(fixedLines(s)).toHaveLength(0)
      expect(await landed(s, back)).toBe('late')
      await s.runner.report(open.id, CHANNEL)
      const task = await ended(s)
      expect(readCard(reports(s)[0]!.request.message).fact).toMatch(/^No part is running/)
      expect(jobState(task)).toBe('delivered')
      expect(closing(s)).toHaveLength(1)
      expect(fixedLines(s)).toHaveLength(0)
    }
  })

  it('after a restart, a job whose only open part is a friend\'s bot and whose other parts ended empty-handed posts no card until something is handed back', async () => {
    const before = await setup(async () => done(''))
    const task = await createTask(before.paths, '도서관 휴관일은 민수가 보고, 근처 카페 영업시간은 달빛한테 물어봐줘', 'bot-1')
    await updateTask(before.paths, task.id, t => { t.state = 'running'; t.team = teamOf(member('m1'), friend()); ENDINGS.throws!.end(t.team.members[0]!) })
    const s = await setup(async (_request, _turn, extra) => done(extra?.report ? '결과: 정리했어요.' : ''), undefined, before.paths)
    await s.runner.resume()
    const open = await idle(s)
    expect(open).toMatchObject({ state: 'waiting', awaitingEmployees: true })
    expect(open.team!.members.map(m => [partFact(m).as, m.late])).toMatchObject([['ended', undefined], ['running', true]])
    expect(reports(s)).toHaveLength(0)
    expect(fixedLines(s)).toHaveLength(0)
    await s.runner.report(task.id, CHANNEL)
    expect(await idle(s)).toMatchObject({ state: 'waiting' })
    expect(reports(s)).toHaveLength(0)
    expect(await landed(s, { answer: '밤 열 시까지 해요.' })).toBe('late')
    await s.runner.report(task.id, CHANNEL)
    const after = await ended(s)
    expect(reports(s)).toHaveLength(1)
    expect(readCard(reports(s)[0]!.request.message).parts.map(part => part.who)).toEqual(['민수', '달빛'])
    expect(jobState(after)).toBe('delivered')
    expect(closing(s)).toHaveLength(1)
  })

  it('a late friend part that lands while a teammate still works starts no card by itself; the one card follows the teammate and holds both', async () => {
    for (const back of [{ reason: 'no_answer' }, { reason: 'not_delivered' }, { answer: '토요일은 오후 네 시에 닫아요.' }]) {
      const s = await scripted(['answers', 'answers'], seedTeam(member('m1'), friend())).s
      await s.chat('전시 일정은 민수가 찾고, 토요일 영업시간은 달빛한테 확인해줘')
      const id = (await job(s)).id
      await updateTask(s.paths, id, t => { t.state = 'waiting'; t.awaitingEmployees = true; t.team!.members[1]!.late = true })
      expect(await landed(s, back)).toBe('late')
      await s.runner.report(id, CHANNEL)
      expect(await idle(s)).toMatchObject({ state: 'waiting' })
      expect(reports(s)).toHaveLength(0)
      await endParts(s, ENDINGS['hands back done']!.end)
      await s.runner.report(id, CHANNEL)
      const task = await ended(s)
      expect(reports(s)).toHaveLength(1)
      expect(readCard(reports(s)[0]!.request.message).parts.map(part => part.who)).toEqual(['민수', '달빛'])
      expect(jobState(task)).toBe('delivered')
      expect(fixedLines(s)).toHaveLength(0)
    }
  })

  it('a due-time card keeps trying after two failed calls and leaves the friend part open', async () => {
    const s = await scripted(['throws', 'throws'], seedTeam(member('m1'), friend())).s
    await s.chat('환율은 민수가 보고, 공방 마감 시간은 달빛한테 물어봐줘')
    const id = (await job(s)).id
    await updateTask(s.paths, id, t => { ENDINGS['hands back done']!.end(t.team!.members[0]!); markLate(t) })
    await s.runner.report(id, CHANNEL)
    const task = await idle(s)
    expect(jobState(task)).toBe('running')
    expect(reports(s)).toHaveLength(3)
    expect(fixedLines(s)).toHaveLength(0)
  })

  it('an answer that lands after two failed calls is written into the same result, whole', async () => {
    const s = await scripted(['throws', 'throws', 'answers'], seedTeam(member('m1'), friend())).s
    await s.chat('금리는 민수가 보고, 공방 휴무일은 달빛한테 물어봐줘')
    const id = (await job(s)).id
    await updateTask(s.paths, id, t => { ENDINGS['hands back done']!.end(t.team!.members[0]!); markLate(t) })
    await s.runner.report(id, CHANNEL)
    expect(jobState(await idle(s))).toBe('running')
    expect(jobParts(await job(s)).map(m => m.told)).toEqual([true, undefined])
    expect(await landed(s, { answer: '매주 화요일에 쉬어요.' })).toBe('late')
    expect(jobParts(await job(s)).map(m => m.told)).toEqual([true, undefined])
    await s.runner.report(id, CHANNEL)
    const task = await vi.waitFor(async () => { const now = await job(s); expect(now.state).toBe('done'); return now })
    expect(readCard(reports(s)[3]!.request.message).parts.map(part => [part.who, part.state, part.told])).toEqual([['민수', 'done', true], ['달빛', 'done', undefined]])
    expect(jobParts(task).map(m => m.told)).toEqual([true, true])
    expect(closing(s)).toHaveLength(2)
    expect(fixedLines(s)).toHaveLength(0)
  })

  it('a friend part already told as not answered and then sent again owes the result once more: the answer that lands is written into the same message, and the part counts as told only after that', async () => {
    const s = await scripted(['answers', 'answers'], seedTeam(member('m1'), friend())).s
    await s.chat('적금 이자는 민수가 보고, 공방 주차는 달빛한테 물어봐줘')
    const id = (await job(s)).id
    await updateTask(s.paths, id, t => { ENDINGS['hands back done']!.end(t.team!.members[0]!); markLate(t) })
    expect(await landed(s, { reason: 'no_answer' })).toBe('late')
    await s.runner.report(id, CHANNEL)
    const first = await vi.waitFor(async () => { const now = await job(s); expect(now.state).toBe('done'); return now })
    expect(jobParts(first).map(m => m.told)).toEqual([true, true])
    await updateTask(s.paths, id, t => reopenFriendPart(t, 'm2'))
    const open = (await job(s)).team!.members[1]!
    expect(open).toMatchObject({ state: 'working', late: true })
    expect([open.told, open.ended, open.result, open.finishedAt]).toEqual([undefined, undefined, undefined, undefined])
    expect(await landed(s, { answer: '건물 뒤에 세 대 댈 수 있어요.' })).toBe('late')
    expect(resultOwed(await job(s))).toBe(true)
    await s.runner.report(id, CHANNEL)
    const task = await vi.waitFor(async () => { expect(reports(s)).toHaveLength(2); const now = await job(s); expect(now.state).toBe('done'); return now })
    expect(readCard(reports(s)[1]!.request.message).parts.map(part => [part.who, part.state, part.told])).toEqual([['민수', 'done', true], ['달빛', 'done', undefined]])
    expect(await resultRows(s)).toHaveLength(1)
    expect(reports(s)[1]!.request.message).toContain('건물 뒤에 세 대 댈 수 있어요.')
    expect(jobParts(task).map(m => m.told)).toEqual([true, true])
    expect(fixedLines(s)).toHaveLength(0)
  })

  for (const marked of [false, true]) it(`an answer that lands in a job saved as delivered ${marked ? 'with' : 'without'} its told marks brings the result again, whole, with only itself new`, async () => {
    const s = await scripted(['answers', 'answers'], seedTeam(member('m1'), friend())).s
    await s.chat('금리는 민수가 보고, 공방 휴무일은 달빛한테 물어봐줘')
    const id = (await job(s)).id
    await updateTask(s.paths, id, t => { ENDINGS['hands back done']!.end(t.team!.members[0]!); if (marked) t.team!.members[0]!.told = true; t.team!.members[1]!.late = true; t.state = 'done' })
    expect(await landed(s, { answer: '매주 화요일에 쉬어요.' })).toBe('late')
    await s.runner.report(id, CHANNEL)
    await vi.waitFor(async () => { expect(reports(s)).toHaveLength(1); expect((await job(s)).state).toBe('done') })
    expect(readCard(reports(s)[0]!.request.message).parts.map(part => [part.who, part.told])).toEqual([['민수', true], ['달빛', undefined]])
  })

  it('a job that waits only for a friend\'s bot is still waiting after the app starts again, with the part open and nothing said', async () => {
    const s = await scripted(['answers'], seedTeam(member('m1'), friend())).s
    await s.chat('환율은 민수가 보고, 공방 마감 시간은 달빛한테 물어봐줘')
    const id = (await job(s)).id
    await updateTask(s.paths, id, t => { ENDINGS['hands back done']!.end(t.team!.members[0]!); markLate(t) })
    await s.runner.report(id, CHANNEL)
    await vi.waitFor(() => expect(reports(s)).toHaveLength(1))
    await idle(s)
    const next = await setup(async () => done('결과: 정리했어요.'), undefined, s.paths)
    await next.runner.resume()
    const open = await idle(next)
    expect(open).toMatchObject({ state: 'waiting' })
    expect(open.team!.members.map(m => m.state)).toEqual(['done', 'working'])
    expect(next.sent).toHaveLength(0)
    expect(fixedLines(next)).toHaveLength(0)
    expect(await landed(next, { answer: '저녁 아홉 시까지 열어요.' })).toBe('late')
    await next.runner.report(id, CHANNEL)
    expect(jobState(await ended(next))).toBe('delivered')
    expect(closing(next)).toHaveLength(1)
  })
})

describe('a job found open at the next launch is resumed or closed with a message', () => {
  const relaunch = async (s: World, steps: Step[]) => {
    let left = [...steps]
    const next = await setup(async (_request, _turn, extra) => {
      if (!extra?.report) return done('다시 이어서 볼게요.')
      const step = left.shift() ?? 'answers'
      if (step === 'throws') throw new Error('the model call failed')
      return done(step === 'answers' ? '결과: 정리했어요.' : '')
    }, undefined, s.paths)
    void left
    left = [...steps]
    await next.runner.resume()
    return next
  }

  it('report: parts that all ended before the quit get their one closing turn', async () => {
    const s = await scripted([], seedTeam(member('m1'))).s
    await s.chat('환율 조사, 민수한테 좀 부탁해줘')
    await endParts(s, ENDINGS['ends without hand_back']!.end)
    const next = await relaunch(s, ['answers'])
    const task = await ended(next)
    expect(jobState(task)).toBe('delivered')
    expect(closing(next)).toHaveLength(1)
    expect(readCard(reports(next)[0]!.request.message).fact).toMatch(/^No part is running/)
  })

  it('resume: an unnamed helper at work goes back to work under the lead\'s restart turn and the job stays running, then closes on its result', async () => {
    const s = await scripted([], seedTeam(helper('m1'))).s
    await s.chat('환율 조사, 민수한테 좀 부탁해줘')
    const next = await relaunch(s, ['answers'])
    await vi.waitFor(async () => { expect(next.sent).toHaveLength(1); expect(await job(next)).toMatchObject({ state: 'waiting', awaitingEmployees: true }) })
    expect(next.sent[0]!.request.message).toContain('The app restarted mid-job.')
    expect((await job(next)).team!.members[0]).toMatchObject({ role: 'helper', state: 'hired', background: true, sessionKey: 'team-x-m1' })
    expect(jobState(await job(next))).toBe('running')
    await endParts(next, ENDINGS['hands back done']!.end)
    await next.runner.report((await job(next)).id, CHANNEL)
    expect(jobState(await ended(next))).toBe('delivered')
    expect(closing(next)).toHaveLength(1)
  })

  it('a restart between a job\'s two result writes keeps one result row: the second write lands in the row the first one made, and a hand-back arriving after the job ended starts nothing and changes nothing', async () => {
    const s = await scripted(['answers'], seedTeam(member('m1'), member('m2'))).s
    await s.chat('민수랑 가을한테 김장 배추값이랑 고춧가루값 나눠서 물어봐줘')
    await updateTask(s.paths, (await job(s)).id, t => { ENDINGS['hands back done']!.end(t.team!.members[0]!); t.team!.members[1]!.late = true })
    await s.runner.report((await job(s)).id, CHANNEL)
    await vi.waitFor(async () => { expect(await resultRows(s)).toHaveLength(1); expect(s.runner.activeChannels()).toEqual([]) })
    const [before] = await resultRows(s)
    let writes = 0
    const next = await setup(async (_request, _turn, extra) => done(extra?.report ? `결과: 두 번째로 정리했어요 ${++writes}` : '다시 이어서 볼게요.'), undefined, s.paths)
    await next.runner.resume()
    await endParts(next, ENDINGS['hands back done']!.end)
    await next.runner.report((await job(next)).id, CHANNEL)
    expect(jobState(await ended(next))).toBe('delivered')
    const rows = await resultRows(next)
    expect(rows.map(turn => [turn.id, turn.at, turn.text])).toEqual([[before!.id, before!.at, '결과: 두 번째로 정리했어요 1']])
    const thread = await readBotTranscript(next.paths, 'bot-1', Infinity)
    await updateTask(next.paths, (await job(next)).id, t => { settleMember(t.team!.members[1]!, { answer: '', handBack: { items: [{ text: '고춧가루는 한 근에 만오천 원이에요', sources: ['https://market.example/late'] }], status: 'done' } }, NOW()) })
    await next.runner.report((await job(next)).id, CHANNEL)
    await vi.waitFor(() => expect(next.runner.activeChannels()).toEqual([]))
    expect(writes).toBe(1)
    expect(await readBotTranscript(next.paths, 'bot-1', Infinity)).toEqual(thread)
    expect(jobState(await job(next))).toBe('delivered')
  })

  for (const [steps, script] of Object.entries({ answers: ['answers'], 'throws twice': ['throws', 'throws'] } as Record<string, Step[]>)) {
    it(`a job past its resumes is not parked in silence: its unnamed parts are closed with why, and the result step ${steps}`, async () => {
      const s = await scripted([], seedTeam(helper('m1'), helper('m2', { state: 'hired' }))).s
      await s.chat('환율이랑 금리, 민수랑 가을한테 나눠서 조사 좀 부탁해줘')
      await updateTask(s.paths, (await job(s)).id, t => { t.record = { done: [], resumes: 2 }; t.dueAt = new Date(Date.now() - 1).toISOString() })
      const next = await relaunch(s, script)
      const task = await ended(next)
      expect(jobParts(task).map(partFact)).toMatchObject([{ as: 'ended', reason: 'timed-out' }, { as: 'ended', reason: 'timed-out' }])
      expect(next.sent.filter(one => !one.extra?.report)).toEqual([])
      expect(reports(next)).toHaveLength(steps === 'answers' ? 1 : 3)
      expect(jobState(task)).toBe('delivered')
      expect(closing(next)).toHaveLength(1)
      expect(fixedLines(next)).toHaveLength(0)
    })
  }
})

describe('a lead that hands work out and then ends without a word', () => {
  const quiet = (said: 'empty' | 'no outcome', before: (s: World) => Promise<void> = async () => {}, parts = [member('m1'), member('m2')]) => {
    const world: { s?: World } = {}
    return setup(async (request, turn, extra) => {
      if (turn === 1) { await seedTeam(...parts)(world.s!); await before(world.s!); return said === 'empty' ? done('') : undefined }
      return done(extra?.report ? '결과: 정리했어요.' : `답: ${request.message}`)
    }).then(made => world.s = made)
  }

  for (const said of ['empty', 'no outcome'] as const) {
    it(`${said}, parts at work: the job stays open with no fixed line, and closes on the one card when the parts end`, async () => {
      const s = await quiet(said)
      await s.chat('지난달 전기요금 흐름, 민수랑 가을한테 나눠서 좀 부탁해줘')
      const open = await job(s)
      expect(open).toMatchObject({ state: 'waiting', awaitingEmployees: true })
      expect(jobState(open)).toBe('running')
      expect(open.team!.members.map(m => m.state)).toEqual(['working', 'working'])
      expect(fixedLines(s)).toHaveLength(0)
      expect(s.notified).toEqual([])
      await endParts(s, ENDINGS['hands back done']!.end)
      await s.runner.report(open.id, CHANNEL)
      const task = await ended(s)
      expect(jobState(task)).toBe('delivered')
      expect(closing(s)).toHaveLength(1)
      expect(fixedLines(s)).toHaveLength(0)
    })

    it(`${said}, parts already ended: the result step runs by itself and closes the job`, async () => {
      const s = await quiet(said, world => endParts(world, ENDINGS['hands back nothing']!.end).then(() => undefined))
      await s.chat('지난달 전기요금 흐름, 민수랑 가을한테 나눠서 좀 부탁해줘')
      const task = await ended(s)
      expect(reports(s)).toHaveLength(1)
      expect(readCard(reports(s)[0]!.request.message).fact).toMatch(/^No part is running/)
      expect(jobState(task)).toBe('delivered')
      expect(closing(s)).toHaveLength(1)
      expect(fixedLines(s)).toHaveLength(0)
    })

    it(`${said}, then the app starts again: the unnamed parts go back to work and the job closes on their card`, async () => {
      const s = await quiet(said, undefined, [helper('m1'), helper('m2')])
      await s.chat('지난달 전기요금 흐름, 민수랑 가을한테 나눠서 좀 부탁해줘')
      const next = await setup(async (_request, _turn, extra) => done(extra?.report ? '결과: 정리했어요.' : '다시 이어서 볼게요.'), undefined, s.paths)
      await next.runner.resume()
      await vi.waitFor(async () => { expect(next.sent).toHaveLength(1); expect(await job(next)).toMatchObject({ state: 'waiting', awaitingEmployees: true }) })
      expect((await job(next)).team!.members.map(m => m.state)).toEqual(['hired', 'hired'])
      await endParts(next, ENDINGS['hands back done']!.end)
      await next.runner.report((await job(next)).id, CHANNEL)
      expect(jobState(await ended(next))).toBe('delivered')
      expect(closing(next)).toHaveLength(1)
      expect(fixedLines(s).length + fixedLines(next).length).toBe(0)
    })
  }

  it('with nothing handed out, the same ending is asked once more and then closes the job as failed with one failed row, not the fixed line', async () => {
    const s = await setup(async () => done(''))
    await s.chat('지난달 전기요금 흐름 좀 알려줘')
    expect(jobState(await ended(s))).toBe('failed')
    expect(s.sent).toHaveLength(2)
    expect(fixedLines(s)).toHaveLength(0)
    expect((await readBotTranscript(s.paths, 'bot-1')).filter(turn => turn.error)).toHaveLength(1)
  })
})

describe('limits and stops go through the same exit', () => {
  it('a stop closes the job as stopped with no fixed line and no closing turn', async () => {
    const s = await scripted([], seedTeam(member('m1'))).s
    await s.chat('환율 조사, 민수한테 좀 부탁해줘')
    await s.runner.stopChannel(CHANNEL)
    expect(jobState(await job(s))).toBe('stopped')
    await endParts(s, ENDINGS.aborted!.end)
    await s.runner.report((await job(s)).id, CHANNEL)
    expect(reports(s)).toHaveLength(0)
    expect(fixedLines(s)).toHaveLength(0)
  })

  it('a job at its step limit with a result still owed closes as failed with the fixed line, never as done', async () => {
    const s = await scripted(['answers'], seedTeam(member('m1'))).s
    await s.chat('환율 조사, 민수한테 좀 부탁해줘')
    await endParts(s, ENDINGS['hands back done']!.end)
    await updateTask(s.paths, (await job(s)).id, t => { t.turns = 50 })
    await s.runner.report((await job(s)).id, CHANNEL)
    const task = await ended(s)
    expect(jobState(task)).toBe('failed')
    expect(reports(s)).toHaveLength(0)
    expect(fixedLines(s)).toHaveLength(1)
  })
})

describe('a closing turn that could not be stored in the thread, or said nothing, is not a closing turn', () => {
  for (const scheduled of [false, true]) for (const [steps, script] of Object.entries({ 'not stored once, then stored': ['unkept', 'answers'], 'not stored twice': ['unkept', 'unkept'], 'empty, then not stored': ['empty', 'unkept'], 'empty twice': ['empty', 'empty'], 'empty once': ['empty', 'answers'] } satisfies Record<string, Step[]>)) {
    it(`${scheduled ? 'scheduled job' : 'job'} × result step ${steps}`, async () => {
      const s = await scripted(script, async world => { await seedTeam(member('m1'), member('m2'))(world); if (scheduled) await updateTask(world.paths, (await listTasks(world.paths)).at(-1)!.id, t => { t.scheduled = true }) }).s
      await s.chat('가을이랑 민수한테 요번 주 금값 흐름 조사 좀 부탁해줘')
      await endParts(s, ENDINGS['hands back done']!.end)
      await s.runner.report((await job(s)).id, CHANNEL)
      const task = await ended(s)
      expect(reports(s)).toHaveLength(script.includes('answers') ? 2 : 3)
      expect(jobState(task)).toBe('delivered')
      expect(jobParts(task).map(m => m.told)).toEqual([true, true])
      if (!script.includes('unkept')) expect(closing(s)).toHaveLength(1)
      expect(fixedLines(s)).toHaveLength(0)
    })
  }
})

describe('a waiting job that the person\'s next message does not continue keeps what it owes', () => {
  const card = { id: 'a-1', words: '이 내용으로 보낼까요?', host: 'mail.example', url: 'https://mail.example/send', at: NOW() }

  it('a job whose part is asking, with a card nobody answered: the part ends as stopped, the card is declined, and the one closing turn follows the new answer', async () => {
    const s = await scripted(['answers'], seedTeam(member('m1', { state: 'waiting', result: '어느 은행 기준으로 볼까요?' }))).s
    await s.chat('금리 비교, 민수한테 좀 넘겨줘')
    await updateTask(s.paths, (await job(s)).id, t => { t.state = 'waiting'; t.approvals.push({ ...card }) })
    await s.chat('아 맞다, 내일 회의 몇 시였지?')
    const task = await ended(s)
    expect(task.log.map(line => line.line)).not.toContain('Replaced by a new message')
    expect(task.approvals).toMatchObject([{ answer: 'decline', settled: true }])
    expect(jobParts(task).map(partFact)).toMatchObject([{ as: 'ended', reason: 'stopped' }])
    expect(readCard(reports(s)[0]!.request.message).parts.map(part => part.state)).toEqual(['ended:stopped'])
    expect(jobState(task)).toBe('delivered')
    expect(closing(s)).toHaveLength(1)
    expect(fixedLines(s)).toHaveLength(0)
  })

  for (const [steps, script] of Object.entries({ answers: ['answers'], 'errors twice': ['errors', 'errors'] } as Record<string, Step[]>)) {
    it(`a second waiting job with a part at work is set aside, not stopped: the part works on and the result step ${steps}`, async () => {
      let left = [...script]
      const s = await setup(async (request, _turn, extra) => {
        if (!extra?.report) return done(`답: ${request.message}`)
        const step = left.shift() ?? 'answers'
        return step === 'errors' ? { ...done(''), unfinished: true, errored: 'the model call failed' } : done('결과: 정리했어요.')
      })
      void left
      left = [...script]
      await s.chat('오늘 며칠이야?')
      await updateTask(s.paths, (await listTasks(s.paths))[0]!.id, t => { t.state = 'waiting'; t.question = '양력으로 말씀드릴까요?' })
      const second = await createTask(s.paths, '금리 비교, 가을한테 좀 넘겨줘', 'bot-1')
      await updateTask(s.paths, second.id, t => { t.state = 'waiting'; t.question = '어느 은행 기준으로 볼까요?'; t.team = teamOf(member('m2')) })
      await s.chat('응 양력으로')
      const aside = (await listTasks(s.paths)).find(t => t.id === second.id)!
      expect(aside).toMatchObject({ state: 'waiting', awaitingEmployees: true })
      expect(aside.question).toBeUndefined()
      expect(aside.team!.members[0]!.state).toBe('working')
      expect(jobState(aside)).toBe('running')
      await updateTask(s.paths, second.id, t => { ENDINGS['hands back done']!.end(t.team!.members[0]!) })
      await s.runner.report(second.id, CHANNEL)
      const task = await vi.waitFor(async () => { const now = (await listTasks(s.paths)).find(t => t.id === second.id)!; expect(['done', 'failed']).toContain(now.state); expect(s.runner.activeChannels()).toEqual([]); return now })
      expect(jobState(task)).toBe('delivered')
      expect(closing(s)).toHaveLength(1)
      expect(fixedLines(s)).toHaveLength(0)
    })
  }

  it('a waiting job with no part left to tell is still replaced', async () => {
    const s = await setup(async request => done(`답: ${request.message}`))
    await s.chat('오늘 며칠이야?')
    await updateTask(s.paths, (await listTasks(s.paths))[0]!.id, t => { t.state = 'waiting'; t.approvals.push({ ...card }) })
    await s.chat('됐고, 내일 날씨는?')
    expect((await listTasks(s.paths)).map(t => t.state)).toEqual(['stopped', 'done'])
    expect(fixedLines(s)).toHaveLength(0)
  })
})

describe('a part that is asking the person is never closed out as delivered', () => {
  for (const step of ['answers', 'empty', 'throws', 'unkept', 'errors'] as Step[]) {
    it(`one part handed back while another waits on the person, result step ${step}: the job keeps waiting for that answer, with no fixed line`, async () => {
      const s = await scripted([step, step], seedTeam(member('m1'), member('m2', { state: 'waiting', result: '출발 공항은 어디로 할까요?' }))).s
      await s.chat('항공권은 민수가, 렌터카는 가을이 알아봐 줘')
      await endParts(s, ENDINGS['hands back done']!.end)
      await s.runner.report((await job(s)).id, CHANNEL)
      await vi.waitFor(async () => { expect(reports(s).length).toBeGreaterThan(0); expect(s.runner.activeChannels()).toEqual([]) })
      const task = await job(s)
      expect(task.state).toBe('waiting')
      expect(jobParts(task).find(m => m.id === 'm2')).toMatchObject({ state: 'waiting' })
      expect(jobParts(task).find(m => m.id === 'm2')!.told).toBeUndefined()
      const fact = readCard(reports(s)[0]!.request.message).fact
      expect(fact).not.toMatch(/Still running|is coming|is posted/)
      expect(fact).toContain("Not running, waiting on the person's answer: 가을.")
      expect(fixedLines(s)).toHaveLength(0)
    })
  }

  for (const limit of ['inside the turn', 'before the next turn']) {
    it(`the task limit reached ${limit}, after the hand-off answer: the job closes failed with the fixed line`, async () => {
      const s: World = await setup(async (_request, turn) => {
        if (turn === 1) { await seedTeam(member('m1', { state: 'waiting', result: '어느 은행 기준으로 볼까요?' }))(s); return done('민수한테 맡겼어요.') }
        return { ...done('국민은행으로 볼게요.'), tokensUsed: TASK_TOKEN_BUDGET, ...(limit === 'inside the turn' ? { budgetExhausted: true } : {}) }
      })
      await s.chat('적금 금리 비교, 민수한테 좀 넘겨줘')
      expect(await job(s)).toMatchObject({ state: 'waiting', answered: true })
      await s.chat('국민은행 기준으로')
      if (limit !== 'inside the turn') await s.chat('그리고 1년 만기로')
      const task = await ended(s)
      expect(jobState(task)).toBe('failed')
      expect(jobParts(task).map(m => m.told)).toEqual([undefined])
      expect(fixedLines(s)).toHaveLength(1)
    })
  }

  it('a job whose parts used up its tokens still gets its one result from what they handed back, with no fixed line', async () => {
    const s = await scripted(['answers'], seedTeam(member('m1'), member('m2'))).s
    await s.chat('화분 분갈이 흙은 민수가, 물 주는 간격은 가을이 알아보게 해줘')
    const id = (await job(s)).id
    await updateTask(s.paths, id, t => { t.tokensUsed = TASK_TOKEN_BUDGET })
    await endParts(s, ENDINGS['hands back done']!.end)
    await s.runner.report(id, CHANNEL)
    const task = await ended(s)
    expect(reports(s)).toHaveLength(1)
    expect(reports(s)[0]!.extra?.tokenBudget).toBeUndefined()
    expect(jobState(task)).toBe('delivered')
    expect(closing(s)).toHaveLength(1)
    expect(fixedLines(s)).toHaveLength(0)
  })
})

describe('an interim result that was not stored leaves the finished parts for the next card', () => {
  for (const step of ['empty', 'throws', 'errors', 'unkept'] as Step[]) {
    it(`the interim step ${step}: the late part's ending brings one card with both parts`, async () => {
      const s = await scripted([step, 'answers'], seedTeam(member('m1'), member('m2'))).s
      await s.chat('요번 주 환율은 민수가, 금값은 가을이 보게 해줘')
      const id = (await job(s)).id
      await updateTask(s.paths, id, t => { ENDINGS['hands back done']!.end(t.team!.members[0]!); markLate(t) })
      await s.runner.report(id, CHANNEL)
      await vi.waitFor(async () => { expect(await job(s)).toMatchObject({ state: 'waiting' }); expect(s.runner.activeChannels()).toEqual([]) })
      expect((await job(s)).team!.lateTold).toBeUndefined()
      expect(jobParts(await job(s)).map(m => m.told)).toEqual([undefined, undefined])
      await endParts(s, ENDINGS['hands back done']!.end)
      await s.runner.report(id, CHANNEL)
      const task = await ended(s)
      expect(reports(s)).toHaveLength(2)
      expect(readCard(reports(s)[1]!.request.message).parts.map(part => [part.who, part.state])).toEqual([['민수', 'done'], ['가을', 'done']])
      expect(jobState(task)).toBe('delivered')
      expect(task.team).toMatchObject({ lateTold: true, lateDone: true })
      expect(closing(s)).toHaveLength(1)
      expect(fixedLines(s)).toHaveLength(0)
    })
  }

  it('an interim result that was stored marks the late part as owed, and the next card holds every part with the told one marked', async () => {
    const s = await scripted(['answers', 'answers'], seedTeam(member('m1'), member('m2'))).s
    await s.chat('요번 주 환율은 민수가, 금값은 가을이 보게 해줘')
    const id = (await job(s)).id
    await updateTask(s.paths, id, t => { ENDINGS['hands back done']!.end(t.team!.members[0]!); markLate(t) })
    await s.runner.report(id, CHANNEL)
    await vi.waitFor(async () => expect((await job(s)).team).toMatchObject({ lateTold: true }))
    expect((await job(s)).team!.lateDone).toBeUndefined()
    await endParts(s, ENDINGS['hands back done']!.end)
    await s.runner.report(id, CHANNEL)
    const task = await ended(s)
    expect(readCard(reports(s)[1]!.request.message).parts.map(part => [part.who, part.told])).toEqual([['민수', true], ['가을', undefined]])
    expect(await resultRows(s)).toHaveLength(1)
    expect(task.team).toMatchObject({ lateTold: true, lateDone: true })
  })
})

describe('a job is never saved as failed without its line in the thread', () => {
  const blocked = async (s: World) => { await mkdir(s.paths.cache, { recursive: true }); await writeFile(join(s.paths.cache, 'bot-chats'), '') }
  const EXITS: Record<string, { steps: Step[]; parts: boolean; first?: true }> = {
    'the result step throws twice': { steps: ['throws', 'throws'], parts: true },
    'the result step comes back empty twice': { steps: ['empty', 'empty'], parts: true },
    'the result step errors twice': { steps: ['errors', 'errors'], parts: true },
    'the first turn throws': { steps: [], parts: false, first: true },
  }
  for (const [exit, { steps, parts, first }] of Object.entries(EXITS)) for (const later of ['answers', 'throws'] as Step[]) {
    it(`${exit} while the thread cannot be written; after a restart the next step ${later}`, async () => {
      const s = first
        ? await setup(async () => { throw new Error('the model call failed') })
        : await scripted(steps, seedTeam(member('m1'), member('m2'))).s
      await blocked(s)
      await s.chat('민수랑 가을한테 요번 달 전기 요금 변화 좀 알아봐 달라고 해줘').catch(() => undefined)
      if (parts) {
        await endParts(s, ENDINGS['hands back done']!.end)
        await s.runner.report((await job(s)).id, CHANNEL).catch(() => undefined)
      }
      await vi.waitFor(() => { expect(reports(s)).toHaveLength(0); expect(s.runner.activeChannels()).toEqual([]) })
      for (let round = 0; round < 8; round++) await updateTask(s.paths, (await job(s)).id, () => undefined)
      expect(reports(s)).toHaveLength(0)
      expect(['queued', 'running', 'waiting']).toContain((await job(s)).state)
      const pending = (await job(s)).close
      if (first) expect(pending?.phase).not.toBe('ready')
      else expect(pending?.phase).toBe('ready')
      expect(fixedLines(s)).toHaveLength(0)
      await rm(join(s.paths.cache, 'bot-chats'))
      const again = await setup(async () => { if (later === 'throws') throw new Error('the model call failed'); return done('결과: 정리했어요.') }, undefined, s.paths)
      await again.runner.resume()
      const task = await ended(again)
      if (!first) expect((await readBotTranscript(s.paths, 'bot-1')).filter(turn => turn.key === pending?.key).map(turn => turn.text)).toEqual([pending?.draft])
      expect(jobState(task)).toBe(later === 'answers' && (parts || first) ? 'delivered' : 'failed')
      expect(closing(again)).toHaveLength(later === 'answers' && (parts || first) ? 1 : 0)
      if (first) expect((await readBotTranscript(s.paths, 'bot-1')).filter(turn => turn.error)).toHaveLength(later === 'throws' ? 1 : 0)
    })
  }
})

describe('a part that ends while the interim result is being written', () => {
  for (const ending of ['hands back done', 'ends without hand_back', 'late']) {
    it(`${ending}: the interim card says it is coming, and the whole result is written once more by itself into the same message, with nothing running`, async () => {
      const world: { s?: World } = {}
      let written = 0
      const s = world.s = await setup(async (_request, turn, extra) => {
        if (turn === 1) { await seedTeam(member('m1'), member('m2'))(world.s!); return done('민수랑 가을한테 나눠 맡겼어요.') }
        if (extra?.report && ++written === 1) await endParts(world.s!, ENDINGS[ending]!.end)
        return done('결과: 정리했어요.')
      })
      await s.chat('전기 요금은 민수가, 가스 요금은 가을이 알아보게 해줘')
      await updateTask(s.paths, (await job(s)).id, t => { ENDINGS['hands back done']!.end(t.team!.members[0]!); markLate(t) })
      await s.runner.report((await job(s)).id, CHANNEL)
      const task = await ended(s)
      const [interim, last] = reports(s).map(one => readCard(one.request.message))
      expect(reports(s)).toHaveLength(2)
      expect(interim!.fact).toMatch(/^Still running: 가을\./)
      expect(last!.parts.map(part => [part.who, part.told])).toEqual([['민수', true], ['가을', undefined]])
      expect(await resultRows(s)).toHaveLength(1)
      expect(last!.fact).toMatch(/^No part is running; nothing more will arrive\./)
      expect(jobParts(task).map(m => m.told)).toEqual([true, true])
      expect(jobState(task)).toBe('delivered')
      expect(closing(s)).toHaveLength(2)
      expect(fixedLines(s)).toHaveLength(0)
    })
  }
})
