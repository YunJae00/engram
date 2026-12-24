import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { jobFacts, listTasks, TASK_TOKEN_BUDGET, teamFiles, updateTask, type AgentTool, type Engine, type ToolSessionJob, type VaultPaths } from 'core'
import { handedBack, peerDesk, said } from './peer-desk.js'
import { fakeClockEach } from './helpers/fake-clock.js'
import { rebriefLine, type Made, type MakeJob } from '../src/main/team-runner.js'
import { botNativeTools } from '../src/main/native-tools.js'
import { botChannel } from '../src/shared/place.js'
import { partStep } from '../src/main/turn-state.js'

fakeClockEach()

const { makePart, openWorld } = await import('../src/main/answer.js')

function maker() {
  const jobs: MakeJob[] = [], finish: ((made: Made) => void)[] = []
  const make = (job: MakeJob): Promise<Made> => { jobs.push(job); job.onStep('excel_write: 정산.xlsx'); return new Promise<Made>(done => finish.push(done)) }
  return { jobs, finish, make }
}
const openCard = (paths: VaultPaths, not?: string) => vi.waitFor(async () => {
  const open = (await listTasks(paths)).flatMap(task => task.approvals.filter(card => !card.answer && card.id !== not).map(card => ({ task: task.id, id: card.id, words: card.words })))
  expect(open).toHaveLength(1)
  return open[0]!
})
const leadEnded = (desk: Awaited<ReturnType<typeof peerDesk>>) => vi.waitFor(async () => expect((await desk.jobs('누리'))[0]!.state).toBe('waiting'))
const own = async (desk: Awaited<ReturnType<typeof peerDesk>>) => (await desk.jobs('누리'))[0]?.team?.members.filter(m => m.own).map(m => m.state) ?? []

it('O1 O3 O5 O6: build hands the file to a part of the bot\'s own, the slot is free at once, a later question is answered while the part works, and the part\'s file comes back through one result step', async () => {
  const work = maker(), facts: Record<string, unknown>[] = []
  const desk = await peerDesk(['누리'], async step => {
    if (step.extra?.report) return said('동아리 회비 장부를 만들었어요.')
    if (step.nth === 1) { facts.push(await step.use('build', { what: '동아리 회비 장부 엑셀' })); return said('회비 장부 파일 만들게요.') }
    return said('한 시간은 3,600초예요.')
  }, undefined, work.make)
  await desk.chat('누리', '동아리 회비 장부 엑셀로 정리해 줘')
  await vi.waitFor(() => expect(work.jobs).toHaveLength(1))
  expect(facts).toEqual([{ started: [{ part: expect.any(String) }], runs: expect.stringContaining('background') }])
  expect(work.jobs[0]!.what).toBe('동아리 회비 장부 엑셀')
  expect(desk.tasks.activeChannels()).toEqual([])
  expect(await own(desk)).toEqual(['working'])
  expect((await desk.jobs('누리'))[0]!.state).toBe('waiting')

  await desk.chat('누리', '한 시간은 몇 초야?')
  await vi.waitFor(async () => expect(await desk.room('누리')).toContain('한 시간은 3,600초예요.'))
  expect(await own(desk)).toEqual(['working'])
  expect(work.jobs[0]!.signal.aborted).toBe(false)

  let shown: ReturnType<typeof teamFiles> = []
  desk.team.reportTo(async (channel, id) => { shown = teamFiles((await desk.jobs('누리')).find(one => one.id === id)); await desk.tasks.report(id, channel) })
  work.finish[0]!({ answer: '회비 장부를 만들었어요.', files: [{ name: '회비 장부.xlsx', href: 'dues.xlsx' }] })
  await desk.idle()
  expect(shown).toEqual([{ name: '회비 장부.xlsx', href: 'dues.xlsx' }])
  expect(desk.turns.filter(turn => turn.report)).toHaveLength(1)
  const [job] = await desk.jobs('누리')
  expect(job!.state).toBe('done')
  expect(job!.team!.members.filter(m => m.own).map(m => ({ result: m.result, ended: m.ended }))).toEqual([{ result: '회비 장부를 만들었어요.', ended: undefined }])
  expect(job!.team!.members.find(m => m.own)!.cards).toEqual([{ name: '회비 장부.xlsx', href: 'dues.xlsx' }])
  expect((await desk.room('누리')).filter(line => line === '동아리 회비 장부를 만들었어요.')).toHaveLength(1)
})

it('an add and then a replace said while the own part works land in one result from the last brief: the added teammate part runs beside it, the own part keeps its id and its one build and is told the new brief, and no second result is written', async () => {
  const work = maker(), told: string[] = []
  let part = ''
  const desk = await peerDesk(['누리', '서연'], async step => {
    if (step.bot === '서연') return handedBack('지난 분기 동호회 회비 수입은 84만 원이에요.', 'https://club.example/dues')
    if (step.extra?.report) return said(step.request.message.includes('한 장짜리') ? '한 장짜리 정산 요약으로 만들었어요. 서연이 찾은 회비 수입도 넣었어요.' : '발표 자료로 만들었어요.')
    if (step.nth === 1) { await step.use('build', { what: '분기 동호회 정산 발표 자료' }); return said('정산 발표 자료 만들게요.') }
    if (step.nth === 2) { await step.use('steer', { ask: '분기 동호회 정산 발표 자료, 회비 수입도', add: [{ who: '서연', brief: '지난 분기 동호회 회비 수입 찾아줘' }] }); return said('회비 수입은 서연한테 맡겼어요.') }
    await step.use('steer', { ask: '분기 동호회 정산, 발표 자료 말고 한 장짜리 요약', job: part, replace: [{ brief: '분기 동호회 정산 한 장짜리 요약 문서', make: true }] })
    return said('한 장짜리 요약으로 바꿀게요.')
  }, undefined, work.make)
  await desk.chat('누리', '분기 동호회 정산 발표 자료로 만들어 줘')
  await vi.waitFor(() => expect(work.jobs).toHaveLength(1))
  part = (await desk.jobs('누리'))[0]!.team!.members.find(m => m.own)!.id
  await desk.chat('누리', '회비 수입도 같이 넣어 줘')
  await vi.waitFor(async () => expect(await desk.room('누리')).toContain('회비 수입은 서연한테 맡겼어요.'))
  await desk.chat('누리', '아 발표 자료 말고 한 장짜리 요약으로 해 줘')
  await vi.waitFor(async () => expect(await desk.room('누리')).toContain('한 장짜리 요약으로 바꿀게요.'))
  await vi.waitFor(() => { told.push(...work.jobs[0]!.takeSteer()); expect(told).toHaveLength(1) })
  expect(told[0]).toBe(rebriefLine('분기 동호회 정산 한 장짜리 요약 문서'))
  const doing = (task: string, id: string) => partStep(`${task}/${id}`)
  expect(jobFacts(await desk.jobs('누리'), desk.bots['누리']!.id, new Date(), doing)).toContain('now on "excel_write"')
  expect(work.jobs).toHaveLength(1)
  expect(work.jobs[0]!.signal.aborted).toBe(false)
  desk.team.reportTo((channel, id) => desk.tasks.report(id, channel))
  work.finish[0]!({ answer: '한 장짜리 정산 요약을 만들었어요.', files: [{ name: '정산 요약.docx', href: 'summary.docx' }] })
  await desk.idle()
  const [job] = await desk.jobs('누리')
  expect(job!.state).toBe('done')
  expect(job!.team!.members.map(m => [m.own ? 'own' : m.role, m.id === part || !m.own, m.brief, m.result ?? m.handBack?.items[0]?.text, m.ended])).toEqual([['own', true, '분기 동호회 정산 한 장짜리 요약 문서', '한 장짜리 정산 요약을 만들었어요.', undefined], ['서연', true, '지난 분기 동호회 회비 수입 찾아줘', '지난 분기 동호회 회비 수입은 84만 원이에요.', undefined]])
  expect(desk.turns.filter(turn => turn.report)).toHaveLength(1)
  expect(jobFacts(await desk.jobs('누리'), desk.bots['누리']!.id, new Date(), doing)).not.toContain('now on')
  expect((await desk.room('누리')).filter(line => line.startsWith('한 장짜리 정산 요약으로 만들었어요.') || line === '발표 자료로 만들었어요.')).toEqual(['한 장짜리 정산 요약으로 만들었어요. 서연이 찾은 회비 수입도 넣었어요.'])
})

it('O4 O2: a second build waits as hired until the first own part ends, and a third one over the limit is refused with its reason', async () => {
  const work = maker(), facts: Record<string, unknown>[] = []
  const desk = await peerDesk(['누리'], async step => {
    if (step.extra?.report) return said('둘 다 만들었어요.')
    for (const what of ['출석부 엑셀', '공지문 문서', '발표 자료']) facts.push(await step.use('build', { what }))
    return said('하나씩 만들게요.')
  }, undefined, work.make)
  await desk.chat('누리', '출석부랑 공지문 만들어 줘')
  await vi.waitFor(() => expect(work.jobs).toHaveLength(1))
  expect(facts[2]).toEqual({ started: [], refused: [{ reason: expect.stringMatching(/^Own part limit/) }] })
  expect(await own(desk)).toEqual(['working', 'hired'])
  expect(work.jobs.map(job => job.what)).toEqual(['출석부 엑셀'])
  work.finish[0]!({ answer: '출석부를 만들었어요.' })
  await vi.waitFor(() => expect(work.jobs.map(job => job.what)).toEqual(['출석부 엑셀', '공지문 문서']))
  expect(await own(desk)).toEqual(['done', 'working'])
  work.finish[1]!({ answer: '공지문을 만들었어요.' })
  await desk.idle()
  expect(desk.turns.filter(turn => turn.report)).toHaveLength(1)
})

it('a build whose model call goes silent is ended as stalled, its next build on the same bot starts, and the one result still comes back', async () => {
  const jobs: MakeJob[] = []
  const desk = await peerDesk(['누리'], async step => {
    if (step.extra?.report) return said('명단은 못 만들었고 시간표는 만들었어요.')
    for (const what of ['참가자 명단', '행사 시간표']) await step.use('build', { what })
    return said('하나씩 만들게요.')
  }, undefined, job => { jobs.push(job); if (job.what === '행사 시간표') return Promise.resolve({ answer: '시간표를 만들었어요.' }); job.onStart(); job.onToken(); return new Promise<Made>(() => undefined) })
  await desk.chat('누리', '명단이랑 시간표 만들어 줘')
  await vi.waitFor(async () => expect(await desk.room('누리')).toContain('명단은 못 만들었고 시간표는 만들었어요.'))
  expect(jobs.map(job => [job.what, job.signal.aborted])).toEqual([['참가자 명단', true], ['참가자 명단', true], ['행사 시간표', false]])
  const [job] = await desk.jobs('누리')
  expect(job!.state).toBe('done')
  expect(job!.team!.members.map(m => [m.ended, m.result])).toEqual([['stalled', undefined], [undefined, '시간표를 만들었어요.']])
  expect(desk.turns.filter(turn => turn.report)).toHaveLength(1)
})

it('a build stuck in a step that never returns is cut at its ceiling past the due time, the next build runs, and the one result still comes back', async () => {
  const jobs: MakeJob[] = []
  const desk = await peerDesk(['누리'], async step => {
    if (step.extra?.report) return said('영수증 정리는 시간이 넘었고 예산표는 만들었어요.')
    for (const what of ['영수증 정리', '예산표']) await step.use('build', { what })
    return said('하나씩 만들게요.')
  }, undefined, job => { jobs.push(job); if (job.what === '예산표') return Promise.resolve({ answer: '예산표를 만들었어요.' }); job.onStart(); job.onStep('영수증 읽는 중'); return new Promise<Made>(() => undefined) })
  const asked = Date.now()
  await desk.chat('누리', '영수증 정리하고 예산표 만들어 줘')
  await vi.waitFor(async () => expect(await desk.room('누리')).toContain('영수증 정리는 시간이 넘었고 예산표는 만들었어요.'))
  expect(jobs.map(job => [job.what, job.signal.aborted])).toEqual([['영수증 정리', true], ['예산표', false]])
  const [job] = await desk.jobs('누리')
  expect(job!.state).toBe('done')
  expect(job!.team!.members.map(m => [m.ended, m.result])).toEqual([['timed-out', undefined], [undefined, '예산표를 만들었어요.']])
  expect(Date.parse(job!.team!.members[1]!.hiredAt) - asked).toBeLessThan(60_000)
  expect(desk.turns.filter(turn => turn.report).length).toBeGreaterThan(0)
})

it('O7: a stop while the own part works aborts it and releases the part, nothing marked failed', async () => {
  const work = maker()
  const desk = await peerDesk(['누리'], async step => { await step.use('build', { what: '여행 경비 정산표' }); return said('정산표 만들게요.') }, undefined, work.make)
  await desk.chat('누리', '여행 경비 정산표 만들어 줘')
  await vi.waitFor(() => expect(work.jobs).toHaveLength(1))
  await desk.stop('누리')
  await vi.waitFor(() => expect(work.jobs[0]!.signal.aborted).toBe(true))
  const [job] = await desk.jobs('누리')
  expect(job!.state).toBe('stopped')
  expect(job!.team!.members.map(m => ({ state: m.state, ended: m.ended }))).toEqual([{ state: 'released', ended: 'stopped' }])
})

it('O8: an own part still working after its lead step ended raises its cards in the room, from a tool ask and from a command ask alike, and goes on with the answer, approved or declined', async () => {
  const verdicts: string[] = []
  const make = async (job: MakeJob): Promise<Made> => {
    await leadEnded(desk)
    verdicts.push(await desk.team.askFor(job.lane, async () => 'approve')!({ words: 'Open the club page', url: 'https://club.example/page' }))
    const native = await botNativeTools({ paths: desk.paths, channel: botChannel(desk.bots['누리']!.id), home: [], mode: 'each', ask: desk.team.askFor(job.lane, async () => 'approve'), onStep: () => undefined, audit: () => undefined })
    verdicts.push((await native.decide('Bash', { command: 'ls' }, job.signal)).behavior)
    return { answer: '회비 장부를 만들었어요.' }
  }
  const desk = await peerDesk(['누리'], async step => {
    if (step.extra?.report) return said('동아리 회비 장부를 만들었어요.')
    await step.use('build', { what: '동아리 회비 장부 엑셀' })
    return said('회비 장부 파일 만들게요.')
  }, undefined, make)
  await desk.chat('누리', '동아리 회비 장부 엑셀로 정리해 줘')
  const first = await openCard(desk.paths)
  expect(first.words).toBe('동아리 회비 장부 엑셀: Open the club page')
  expect(desk.tasks.activeChannels()).toEqual([])
  expect((await desk.jobs('누리'))[0]!.state).toBe('waiting')
  expect(await own(desk)).toEqual(['working'])
  await desk.call('tasks:decide', first.task, first.id, 'approve')
  const second = await openCard(desk.paths, first.id)
  expect(second.words).toBe('동아리 회비 장부 엑셀: Run this command? ls')
  expect(await own(desk)).toEqual(['working'])
  await desk.call('tasks:decide', second.task, second.id, 'decline')
  await vi.waitFor(async () => expect((await desk.jobs('누리'))[0]!.state).toBe('done'))
  expect(verdicts).toEqual(['approve', 'deny'])
  const [job] = await desk.jobs('누리')
  expect(job!.team!.members.filter(m => m.own).map(m => ({ result: m.result, ended: m.ended }))).toEqual([{ result: '회비 장부를 만들었어요.', ended: undefined }])
  expect((await desk.room('누리')).filter(line => line.startsWith('card:'))).toEqual(['card:동아리 회비 장부 엑셀: Open the club page:approved', 'card:동아리 회비 장부 엑셀: Run this command? ls:declined'])
  expect((await desk.room('누리')).filter(line => line === '동아리 회비 장부를 만들었어요.')).toHaveLength(1)
})

it('O9: a stop while the own part waits on its card closes the card and the ask gets no approval', async () => {
  const verdicts: string[] = []
  const make = async (job: MakeJob): Promise<Made> => {
    await leadEnded(desk)
    verdicts.push(await desk.team.askFor(job.lane, async () => 'approve')!({ words: 'Open the club page', url: 'https://club.example/page' }))
    return { answer: '' }
  }
  const desk = await peerDesk(['누리'], async step => { await step.use('build', { what: '여행 경비 정산표' }); return said('정산표 만들게요.') }, undefined, make)
  await desk.chat('누리', '여행 경비 정산표 만들어 줘')
  await openCard(desk.paths)
  await desk.stop('누리')
  await vi.waitFor(() => expect(verdicts).toEqual(['cancel']))
  await vi.waitFor(async () => expect((await desk.room('누리')).filter(line => line.startsWith('card:'))).toEqual(['card:여행 경비 정산표: Open the club page:closed']))
  const [job] = await desk.jobs('누리')
  expect(job!.state).toBe('stopped')
  expect(job!.team!.members.map(m => ({ state: m.state, ended: m.ended }))).toEqual([{ state: 'released', ended: 'stopped' }])
})

const restarts = (jobs: MakeJob[], finish?: Made, shown: ReturnType<typeof teamFiles>[] = [], attachments?: string[]) => async (paths?: VaultPaths) => {
  const killed = new AbortController()
  const desk = await peerDesk(paths ? [] : ['누리'], async step => {
    if (step.extra?.report) shown.push(teamFiles((await desk.jobs('누리'))[0]))
    if (step.extra?.report) return said(step.request.message.includes('[ended without a result') ? '관리비 장부는 다 못 만들었어요.' : '관리비 장부 만들었어요.')
    if (step.extra?.quiet) return said('')
    if (step.nth > 1 || paths) return said('네, 알겠어요.')
    await step.use('build', { what: '빌라 관리비 장부' })
    return said('관리비 장부 만들게요.')
  }, paths, job => { jobs.push(job); return paths && finish ? Promise.resolve(finish) : new Promise<Made>((_, stop) => killed.signal.addEventListener('abort', () => stop(new Error('process terminated')))) })
  const quit = (): void => { desk.quit(); killed.abort() }
  if (paths) { await desk.tasks.resume(() => desk.team.resume()); return { ...desk, quit } }
  await desk.chat('누리', '우리 빌라 관리비 장부 하나 만들어 줘', attachments)
  await vi.waitFor(() => expect(jobs).toHaveLength(1))
  await leadEnded(desk)
  return { ...desk, quit }
}
const saved = (name: string, id: string): string => JSON.stringify({ markdownLink: `[${name}](engram-artifact:${id}-${name})` })
const resultFiles = (desk: Awaited<ReturnType<typeof peerDesk>>): ReturnType<typeof teamFiles>[] => {
  const shown: ReturnType<typeof teamFiles>[] = []
  desk.team.reportTo(async (channel, id) => { shown.push(teamFiles((await desk.jobs('누리')).find(one => one.id === id))); await desk.tasks.report(id, channel) })
  return shown
}
const REVISIONS = ['11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', '33333333-3333-3333-3333-333333333333']

it('O10: an own part working when the app quit starts once more with what it was asked and the files it had saved, long after its due time too, and gives one result with those files', async () => {
  const jobs: MakeJob[] = [], open = restarts(jobs, { answer: '장부를 마저 채웠어요.', files: [{ name: 'dues.csv', href: `${REVISIONS[2]}-dues.csv` }] })
  const first = await open()
  await jobs[0]!.onObservation('file_create_copy', saved('dues.csv', REVISIONS[0]!))
  await jobs[0]!.onObservation('file_create_copy', saved('notice.txt', REVISIONS[1]!))
  await jobs[0]!.onObservation('file_read', saved('other.txt', REVISIONS[2]!))
  first.quit()
  const started = (await first.jobs('누리'))[0]!.team!.members[0]!.hiredAt
  await vi.advanceTimersByTimeAsync(3 * 24 * 60 * 60_000)
  const second = await open(first.paths)
  await second.idle()
  expect(jobs).toHaveLength(2)
  expect(jobs[0]!.resumed).toBeUndefined()
  expect(jobs[1]!.what).toBe('빌라 관리비 장부')
  expect(jobs[1]!.resumed).toEqual({ prompt: expect.stringMatching(/^Continue the delegated task[^]*우리 빌라 관리비 장부 하나 만들어 줘$/), since: Date.parse(started), made: [{ name: 'dues.csv', href: `${REVISIONS[0]}-dues.csv` }, { name: 'notice.txt', href: `${REVISIONS[1]}-notice.txt` }] })
  const [job] = await second.jobs('누리')
  expect(job!.state).toBe('done')
  expect(job!.team!.members.map(m => [m.state, m.ended, m.result])).toEqual([['released', undefined, '장부를 마저 채웠어요.']])
  expect(job!.team!.members[0]!.cards).toEqual([{ name: 'notice.txt', href: `${REVISIONS[1]}-notice.txt` }, { name: 'dues.csv', href: `${REVISIONS[2]}-dues.csv` }])
  expect(second.turns.filter(turn => turn.report)).toHaveLength(1)
  expect(await second.room('누리')).toEqual(['나>우리 빌라 관리비 장부 하나 만들어 줘', '관리비 장부 만들게요.', '관리비 장부 만들었어요.'])
})

it('O11: an own part working at a second quit is not started again; one sentence says it was not finished, with the files saved before either quit, no error, and nothing is left running', async () => {
  const jobs: MakeJob[] = [], shown: ReturnType<typeof teamFiles>[] = [], open = restarts(jobs, undefined, shown)
  const first = await open()
  await jobs[0]!.onObservation('file_create_copy', saved('dues.csv', REVISIONS[0]!))
  await jobs[0]!.onObservation('file_create_copy', saved('notice.txt', REVISIONS[1]!))
  first.quit()
  const second = await open(first.paths)
  await vi.waitFor(() => expect(jobs).toHaveLength(2))
  await jobs[1]!.onObservation('file_create_copy', saved('dues.csv', REVISIONS[2]!))
  second.quit()
  const third = await open(first.paths)
  await third.idle()
  expect(jobs).toHaveLength(2)
  const [job] = await third.jobs('누리')
  expect(job!.state).toBe('done')
  expect(job!.team!.members.map(m => [m.ended, m.attempts?.length])).toEqual([['stopped', 2]])
  expect(shown).toEqual([[{ name: 'notice.txt', href: `${REVISIONS[1]}-notice.txt` }, { name: 'dues.csv', href: `${REVISIONS[2]}-dues.csv` }]])
  expect(third.turns.map(turn => turn.report)).toEqual([true])
  expect(third.events.filter(event => event.type === 'chat:error')).toEqual([])
  expect(await third.room('누리')).toEqual(['나>우리 빌라 관리비 장부 하나 만들어 줘', '관리비 장부 만들게요.', '관리비 장부는 다 못 만들었어요.'])
})

for (const end of ['an error', 'an error after a new brief', 'its time running out'] as const) it(`an own part ended by ${end} keeps every file it had saved on the one result, the newest of each name`, async () => {
  const jobs: MakeJob[] = [], ends: { done(made: Made): void; fail(error: Error): void }[] = []
  let part = ''
  const desk = await peerDesk(['누리'], async step => {
    if (step.extra?.report) return said('반상회 안내문은 다 못 만들었어요.')
    if (step.nth === 1) { await step.use('build', { what: '반상회 안내문' }); return said('반상회 안내문 만들게요.') }
    await step.use('steer', { ask: '반상회 안내문 짧게', job: part, replace: [{ brief: '짧은 반상회 안내문', make: true }] })
    return said('짧게 바꿀게요.')
  }, undefined, job => { jobs.push(job); job.onStep('안내문 쓰는 중'); return new Promise<Made>((done, fail) => ends.push({ done, fail })) })
  const shown = resultFiles(desk)
  await desk.chat('누리', '반상회 안내문 하나 써 줘')
  await vi.waitFor(() => expect(jobs).toHaveLength(1))
  await leadEnded(desk)
  part = (await desk.jobs('누리'))[0]!.team!.members[0]!.id
  await jobs[0]!.onObservation('file_create_copy', saved('draft.txt', REVISIONS[0]!))
  if (end === 'an error after a new brief') {
    await desk.chat('누리', '더 짧게 해 줘')
    ends[0]!.done({ answer: '안내문을 썼어요.', files: [{ name: 'photo.png', href: 'photo.png' }, { name: 'draft.txt', href: 'first-draft.txt' }] })
    await vi.waitFor(() => expect(jobs).toHaveLength(2))
    await jobs[1]!.onObservation('file_create_copy', saved('draft.txt', REVISIONS[1]!))
    ends[1]!.fail(new Error('the model stopped'))
  } else if (end === 'an error') ends[0]!.fail(new Error('the model stopped'))
  else await vi.advanceTimersByTimeAsync(60 * 60_000)
  await desk.idle()
  expect(shown.at(-1)).toEqual(end === 'an error after a new brief' ? [{ name: 'photo.png', href: 'photo.png' }, { name: 'draft.txt', href: `${REVISIONS[1]}-draft.txt` }] : [{ name: 'draft.txt', href: `${REVISIONS[0]}-draft.txt` }])
  expect((await desk.room('누리')).filter(line => line === '반상회 안내문은 다 못 만들었어요.')).toHaveLength(1)
})

it('O11: when the job has no tokens left for a result step, the files its own part saved are on the line that ends it', async () => {
  const jobs: MakeJob[] = [], open = restarts(jobs)
  const first = await open()
  await jobs[0]!.onObservation('file_create_copy', saved('dues.csv', REVISIONS[0]!))
  first.quit()
  await updateTask(first.paths, (await first.jobs('누리'))[0]!.id, task => { task.tokensUsed = TASK_TOKEN_BUDGET })
  const second = await open(first.paths)
  await second.idle()
  expect(jobs).toHaveLength(1)
  expect((await second.jobs('누리'))[0]!.close).toMatchObject({ fixedKind: 'limit', phase: 'delivered', files: [{ name: 'dues.csv', href: `${REVISIONS[0]}-dues.csv` }] })
})

it('the files a teammate saved for a request reach the one who asked also when the request ended without a result', async () => {
  let asked = false
  const desk = await peerDesk(['누리', '서연'], async step => {
    if (step.bot === '서연') {
      if (!asked) { asked = true; await step.use('build', { what: '분리수거 안내표' }); return said('안내표 만들게요.') }
      throw new Error('process terminated')
    }
    if (step.extra?.report) return said('서연이 안내표를 다 못 만들었어요.')
    await step.use('assign', { ask: '분리수거 안내표', parts: [{ who: '서연', brief: '분리수거 안내표 만들기' }] })
    return said('서연한테 맡겼어요.')
  }, undefined, async job => { await job.onObservation('file_create_copy', saved('guide.txt', REVISIONS[0]!)); throw new Error('the model stopped') })
  const shown = resultFiles(desk)
  await desk.chat('누리', '서연한테 분리수거 안내표 맡겨 줘')
  await desk.idle()
  const [job] = await desk.jobs('누리')
  expect(job!.team!.members.map(m => m.state)).not.toContain('done')
  expect(job!.team!.members[0]!.cards).toEqual([{ name: 'guide.txt', href: `${REVISIONS[0]}-guide.txt` }])
  expect(shown.at(-1)).toEqual([{ name: 'guide.txt', href: `${REVISIONS[0]}-guide.txt` }])
})

for (const end of ['a failed result step', 'a stop in its own room', 'a later reply without files', 'a question to the person first'] as const) it(`every file a teammate saved for a request reaches the one who asked, those of an earlier reply and those of its own part, when it ends with ${end}`, async () => {
  const map = { name: 'map.png', href: `${REVISIONS[0]}-map.png` }, asks = end === 'a question to the person first'
  let saves = (): void => undefined
  const desk = await peerDesk(['누리', '서연'], async step => {
    if (step.bot === '누리') {
      if (step.extra?.report) return said('서연이 약도랑 준비물을 보냈어요.')
      await step.use('assign', { ask: '캠핑장 약도와 준비물', parts: [{ who: '서연', brief: '캠핑장 약도와 준비물 정리' }] })
      return said('서연한테 맡겼어요.')
    }
    if (step.extra?.report && end === 'a failed result step') throw new Error('process terminated')
    if (step.nth > 1 && !step.extra?.report) { await step.use('build', { what: '준비물 목록' }); return said('목록도 만들게요.') }
    if (step.nth > 1) return handedBack('준비물은 텐트와 침낭이에요.')
    if (asks) return { ...said('어느 캠핑장이에요?'), asked: true, delivered: false, files: [map] }
    await step.use('build', { what: '준비물 목록' })
    return { ...said('약도 먼저 보내요.'), files: [map] }
  }, undefined, async job => {
    await job.onObservation('file_create_copy', saved('list.txt', REVISIONS[1]!))
    saves()
    if (end === 'a stop in its own room') return new Promise<Made>((_, stop) => job.signal.addEventListener('abort', () => stop(new Error('aborted'))))
    return { answer: '목록을 만들었어요.' }
  })
  const kept = new Promise<void>(go => { saves = go }), shown = resultFiles(desk)
  await desk.chat('누리', '서연한테 캠핑장 약도랑 준비물 맡겨 줘')
  if (asks) {
    await vi.waitFor(async () => expect((await desk.jobs('서연'))[0]?.question).toBe('어느 캠핑장이에요?'))
    await desk.chat('서연', '가평 캠핑장')
  }
  await kept
  if (end === 'a stop in its own room') { await vi.waitFor(async () => expect((await desk.jobs('서연'))[0]!.state).toBe('waiting')); await desk.stop('서연') }
  await desk.idle()
  const names = (cards: ReturnType<typeof teamFiles> = []): string[] => cards.map(card => card.name).sort()
  expect(names(shown.at(-1))).toEqual(['list.txt', 'map.png'])
  expect(names((await desk.jobs('누리'))[0]!.team!.members[0]!.cards)).toEqual(['list.txt', 'map.png'])
})

it('O12: an own part still waiting for its turn when the app quit keeps both of its starts and begins from the words of the person', async () => {
  const jobs: MakeJob[] = [], open = restarts(jobs, { answer: '장부를 만들었어요.' })
  const first = await open()
  first.quit()
  await updateTask(first.paths, (await first.jobs('누리'))[0]!.id, task => { task.team!.members[0]!.state = 'hired' })
  const second = await open(first.paths)
  await second.idle()
  expect(jobs[1]!.resumed).toMatchObject({ prompt: '우리 빌라 관리비 장부 하나 만들어 줘', made: [] })
  expect((await second.jobs('누리'))[0]!.team!.members[0]!.attempts).toBeUndefined()
  expect((await second.room('누리')).filter(line => line === '관리비 장부 만들었어요.')).toHaveLength(1)
})

it('O10: an own part started again after a restart is told the files the person sent with the ask', async () => {
  const jobs: MakeJob[] = [], open = restarts(jobs, { answer: '장부를 만들었어요.' }, [], [`${REVISIONS[0]}-dues.csv`])
  const first = await open()
  first.quit()
  const second = await open(first.paths)
  await second.idle()
  expect(jobs[1]!.resumed!.prompt).toMatch(/우리 빌라 관리비 장부 하나 만들어 줘\n\nAttached: dues\.csv$/)
})

it('O10: a message that is being answered when the restart is worked through does not leave the own part behind', async () => {
  const jobs: MakeJob[] = [], first = await restarts(jobs)()
  first.quit()
  let free = (): void => undefined
  const second = await peerDesk([], async step => {
    if (step.extra?.report) return said('관리비 장부 만들었어요.')
    if (step.extra?.quiet) return said('')
    await new Promise<void>(go => { free = go })
    return said('내일은 화요일이에요.')
  }, first.paths, job => { jobs.push(job); return Promise.resolve({ answer: '장부를 만들었어요.' }) })
  void second.chat('누리', '내일 무슨 요일이야?')
  await vi.waitFor(() => expect(second.turns).toHaveLength(1))
  await second.tasks.resume(() => second.team.resume())
  free()
  await second.idle()
  expect(jobs).toHaveLength(2)
  expect((await second.jobs('누리')).map(job => job.state)).toEqual(['done', 'done'])
  expect((await second.room('누리')).slice(2)).toEqual(['나>내일 무슨 요일이야?', '내일은 화요일이에요.', '관리비 장부 만들었어요.'])
})

it('the build step of a resumed own part is told the files it saved before', async () => {
  const seen: ToolSessionJob[] = []
  const engine = { id: 'claude', desktopToolIsolation: true, detect: async () => ({ installed: true, loggedIn: true }), run: async function* () { yield { type: 'result', text: '' } }, runTools: async (job: ToolSessionJob) => { seen.push(job); return { answer: '이어서 끝냈어요.' } } } as unknown as Engine
  const root = await mkdtemp(join(process.cwd(), 'tmp', 'own-part-'))
  try {
    const world = await openWorld(root, engine)
    await makePart(world, '화단 물주기 표 이어서', { what: '화단 물주기 표', lane: 'x', signal: new AbortController().signal, tokenBudget: 50_000, onStart: () => undefined, onToken: () => undefined, onStep: () => undefined, onUsage: () => undefined, waitingForPerson: () => false, takeSteer: () => [], steered: () => new Promise(() => undefined), onObservation: async () => undefined, resumed: { prompt: '', since: 0, made: [{ name: 'water.csv', href: `${REVISIONS[0]}-water.csv` }] } }, [])
  } finally { await rm(root, { recursive: true, force: true }) }
  expect(seen[0]!.prompt).toContain('화단 물주기 표 이어서')
  expect(seen[0]!.prompt).toContain('- water.csv')
})

it('every own-part row of the state table is walked by this file', () => {
  const table = readFileSync(new URL('../../../docs/spec/TASK-TURN-STATES.md', import.meta.url), 'utf8')
  const ids = [...table.matchAll(/^\| (O\d+) \|/gm)].map(match => match[1])
  const titles = readFileSync(new URL(import.meta.url), 'utf8')
  expect(ids.length).toBeGreaterThan(0)
  for (const id of ids) expect(titles).toMatch(new RegExp(`it\\('[^']*\\b${id}\\b`))
})

it('the own part runs the same build step on both engines: big tier, its own build session, the build menu without build itself', async () => {
  const shape = async (id: 'claude' | 'codex') => {
    const seen: ToolSessionJob[] = []
    const engine = { id, desktopToolIsolation: true, detect: async () => ({ installed: true, loggedIn: true }), run: async function* () { yield { type: 'result', text: '' } }, runTools: async (job: ToolSessionJob) => { seen.push(job); return { answer: '모임 안내문을 만들었어요.' } } } as unknown as Engine
    const root = await mkdtemp(join(process.cwd(), 'tmp', 'own-part-'))
    const tool = (name: string, buildOnly: boolean): AgentTool => ({ name, description: name, argsSchema: { type: 'object', properties: {} }, acts: !buildOnly, ...(buildOnly ? { buildOnly: true } : {}), run: async () => 'ok' })
    try {
      const world = await openWorld(root, engine)
      const made = await makePart(world, '모임 안내문 문서로 써 줘', { what: '모임 안내문 문서', lane: 'x', signal: new AbortController().signal, tokenBudget: 50_000, onStep: () => undefined, onUsage: () => undefined, waitingForPerson: () => false }, [tool('file_read', false), tool('word_write', true)])
      return { answer: made.answer, jobs: seen.map(job => ({ tier: job.tier, session: job.sessionKey?.replace(/^.*:/, ':'), tools: job.tools.map(one => one.name) })) }
    } finally { await rm(root, { recursive: true, force: true }) }
  }
  const claude = await shape('claude'), codex = await shape('codex')
  expect(claude).toEqual({ answer: '모임 안내문을 만들었어요.', jobs: [{ tier: 'big', session: ':build', tools: ['file_read', 'word_write'] }] })
  expect(codex).toEqual(claude)
})

it('a long own-part answer reaches the result step and the thread whole, on both engines', async () => {
  const long = Array.from({ length: 150 }, (_, i) => `${i + 1}번 회원은 3월 회비 1만 원을 냈고 4월분은 아직 남아 있어요.`).join('\n')
  expect(long.length).toBeGreaterThan(5000)
  const run = async (id: 'claude' | 'codex') => {
    const engine = { id, desktopToolIsolation: true, detect: async () => ({ installed: true, loggedIn: true }), run: async function* () { yield { type: 'result', text: '' } }, runTools: async () => ({ answer: long }) } as unknown as Engine
    const root = await mkdtemp(join(process.cwd(), 'tmp', 'own-part-'))
    try {
      const world = await openWorld(root, engine), reports: string[] = []
      const desk = await peerDesk(['누리'], async step => {
        if (step.extra?.report) { reports.push(step.request.message); return said(long) }
        await step.use('build', { what: '회비 납부 현황 문서' })
        return said('납부 현황 정리할게요.')
      }, undefined, job => makePart(world, '회비 납부 현황 문서로 정리해 줘', job, []))
      await desk.chat('누리', '회비 납부 현황 문서로 정리해 줘')
      await desk.idle()
      const [job] = await desk.jobs('누리')
      return { result: job!.team!.members.find(m => m.own)!.result, reported: reports.length === 1 && reports[0]!.includes(long), shown: (await desk.room('누리')).filter(line => line === long).length }
    } finally { await rm(root, { recursive: true, force: true }) }
  }
  const claude = await run('claude'), codex = await run('codex')
  expect(claude).toEqual({ result: long, reported: true, shown: 1 })
  expect(codex).toEqual(claude)
})
