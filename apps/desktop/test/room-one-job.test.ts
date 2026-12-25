import { expect, it, vi } from 'vitest'
import { askCard, jobParts, jobRoom, listTasks, openJobOf, openJobsOf, type DelegatedTask } from 'core'
import { roomJobs } from '../src/main/room-jobs.js'
import { handedBack, peerDesk, said } from './peer-desk.js'
import { fakeClockEach } from './helpers/fake-clock.js'
import type { Made, MakeJob } from '../src/main/team-runner.js'

fakeClockEach()

const jobsIn = (tasks: readonly DelegatedTask[], room: string): DelegatedTask[] => tasks.filter(task => jobRoom(task) === room && !task.from && jobParts(task).length)

it('a later message whose step hands work out while the room\'s job is open adds to that job: assign and build join it, no second job is made, the joining turn ends at once and is not run again, and one result step is written', async () => {
  let go!: () => void
  const gate = new Promise<void>(resolve => { go = resolve })
  const facts: Record<string, unknown>[] = [], made: MakeJob[] = []
  const make = async (job: MakeJob): Promise<Made> => { made.push(job); await gate; return { answer: '숙소 비교표를 만들었어요.', files: [{ name: '숙소 비교.xlsx', href: 'stay.xlsx' }] } }
  const desk = await peerDesk(['누리', '서연', '도윤', '하람'], async step => {
    if (step.bot !== '누리') { await gate; return handedBack(`${step.bot}: 겨울 바다 숙소를 찾았어요.`) }
    if (step.extra?.report) return said('강릉, 속초, 양양 숙소를 표 하나로 정리했어요.')
    if (step.nth === 1) { facts.push(await step.use('assign', { ask: '강릉, 속초 겨울 바다 숙소', parts: [{ who: '서연', brief: '강릉 겨울 바다 숙소 찾아줘' }, { who: '도윤', brief: '속초 겨울 바다 숙소 찾아줘' }] })); return said('서연, 도윤한테 나눠 맡겼어요.') }
    if (step.nth === 2) { facts.push(await step.use('assign', { ask: '강릉, 속초, 양양 겨울 바다 숙소', parts: [{ who: '하람', brief: '양양 겨울 바다 숙소 찾아줘' }] })); return { answer: '', asked: false, unfinished: false, steps: 1, delegated: true } }
    facts.push(await step.use('build', { what: '겨울 바다 숙소 비교 엑셀' }))
    return { answer: '', asked: false, unfinished: false, steps: 1, delegated: true }
  }, undefined, make)
  const room = desk.bots['누리']!.id
  await desk.chat('누리', '강릉이랑 속초 겨울 바다 숙소 좀 알아봐 줘')
  await vi.waitFor(async () => expect((await desk.jobs('누리'))[0]!.state).toBe('waiting'))
  const first = (await desk.jobs('누리'))[0]!.id

  await desk.chat('누리', '아 양양도 같이 봐 줘')
  await vi.waitFor(() => expect(desk.turns.some(turn => turn.bot === '하람')).toBe(true))
  await desk.chat('누리', '다 되면 엑셀로도 하나 만들어 줘')
  await vi.waitFor(() => expect(made).toHaveLength(1))
  await vi.waitFor(async () => expect((await desk.jobs('누리')).map(job => job.state)).toEqual(['waiting', 'done', 'done']))

  expect(facts[1]).toEqual({ started: [{ who: '하람', part: expect.any(String) }], runs: expect.stringContaining('background') })
  expect(facts[2]).toEqual({ started: [{ part: expect.any(String) }], runs: expect.stringContaining('background') })
  const open = await listTasks(desk.paths)
  expect(jobsIn(open, room).map(job => job.id)).toEqual([first])
  expect(openJobOf(open, room)?.id).toBe(first)
  expect(jobParts(open.find(job => job.id === first)!).map(m => m.own ? 'own' : m.role)).toEqual(['서연', '도윤', '하람', 'own'])
  expect(open.find(job => job.id === first)!.team!.ask).toBe('강릉, 속초 겨울 바다 숙소\n강릉, 속초, 양양 겨울 바다 숙소')
  expect(desk.turns.filter(turn => turn.bot === '누리').map(turn => turn.message)).toEqual(['강릉이랑 속초 겨울 바다 숙소 좀 알아봐 줘', '아 양양도 같이 봐 줘', '다 되면 엑셀로도 하나 만들어 줘'])

  go()
  await desk.idle()
  expect(desk.turns.filter(turn => turn.report)).toHaveLength(1)
  expect((await desk.room('누리')).filter(line => line === '강릉, 속초, 양양 숙소를 표 하나로 정리했어요.')).toHaveLength(1)
  expect((await desk.jobs('누리')).map(job => job.state)).toEqual(['done', 'done', 'done'])
  expect(jobsIn(await listTasks(desk.paths), room).map(job => job.id)).toEqual([first])
  expect(openJobOf(await listTasks(desk.paths), room)).toBeUndefined()
})

it('work a bot hands out while it is on another bot\'s request stays that request\'s own job and never joins the job open in the bot\'s room', async () => {
  let go!: () => void
  const gate = new Promise<void>(resolve => { go = resolve })
  const desk = await peerDesk(['누리', '서연', '도윤', '하람'], async step => {
    if (step.bot === '누리') { if (step.extra?.report) return said('정리했어요.'); await step.use('assign', { ask: '봄 소풍 도시락 가게', parts: [{ who: '서연', brief: '봄 소풍 도시락 가게 찾아줘' }] }); return said('서연한테 맡겼어요.') }
    if (step.bot === '서연' && !step.extra?.peer) { if (step.extra?.report) return said('돗자리 파는 곳 찾았어요.'); await step.use('assign', { ask: '돗자리 파는 곳', parts: [{ who: '하람', brief: '돗자리 파는 곳 찾아줘' }] }); return said('하람한테 맡겼어요.') }
    if (step.bot === '서연') { if (step.extra?.report) return handedBack('서연: 도시락 가게를 찾았어요.'); await step.use('assign', { ask: '도시락 가게 후기', parts: [{ who: '도윤', brief: '도시락 가게 후기 찾아줘' }] }); return said('') }
    await gate
    return handedBack(`${step.bot}: 찾았어요.`)
  })
  await desk.chat('서연', '돗자리 파는 곳 좀 찾아줘')
  await vi.waitFor(() => expect(desk.turns.some(turn => turn.bot === '하람')).toBe(true))
  await desk.chat('누리', '봄 소풍 도시락 가게 알아봐 줘')
  await vi.waitFor(() => expect(desk.turns.some(turn => turn.bot === '도윤')).toBe(true))
  const mine = await desk.jobs('서연')
  expect(mine.map(job => [!!job.from, jobParts(job).map(m => m.role)])).toEqual([[false, ['하람']], [true, ['도윤']]])
  expect(openJobOf(await listTasks(desk.paths), desk.bots['서연']!.id)?.id).toBe(mine[0]!.id)
  go()
  await desk.idle()
  expect(await desk.room('서연')).toContain('돗자리 파는 곳 찾았어요.')
  expect(await desk.room('누리')).toContain('정리했어요.')
})

it('a later message the lead marks as a different ask is a job of its own: two jobs and two cards in the room, the first job\'s ask card and parts as they were, a line for everyone reaches only the newest, and each job writes its own one result', async () => {
  let first!: () => void, second!: () => void
  const gates = { '서연': new Promise<void>(resolve => { first = resolve }), '도윤': new Promise<void>(resolve => { second = resolve }) }
  const facts: Record<string, unknown>[] = []
  const desk = await peerDesk(['누리', '서연', '도윤'], async step => {
    if (step.bot !== '누리') { await gates[step.bot as '서연' | '도윤']; return handedBack(`${step.bot}: 찾았어요.`) }
    if (step.extra?.report) return said(step.request.message.includes('서연') ? '베란다 화분은 서연이 찾아 왔어요.' : '기타 줄은 도윤이 찾아 왔어요.')
    if (step.nth === 1) { facts.push(await step.use('assign', { ask: '베란다에 둘 화분 받침대', parts: [{ who: '서연', covers: '화분 받침대', brief: '베란다 화분 받침대 찾아줘' }] })); return said('서연한테 맡겼어요.') }
    if (step.nth === 2) { facts.push(await step.use('assign', { ask: '통기타 줄 가는 값', separate: true, parts: [{ who: '도윤', covers: '기타 줄 교체 값', brief: '통기타 줄 가는 값 찾아줘' }] })); return said('도윤한테 맡겼어요.') }
    facts.push(await step.use('steer', { ask: '통기타 줄 가는 값', tell: '집에서 삼십 분 안쪽 가게만' }))
    return said('삼십 분 안쪽으로 볼게요.')
  })
  const room = desk.bots['누리']!.id
  await desk.chat('누리', '베란다에 둘 화분 받침대 좀 알아봐 줘')
  await vi.waitFor(() => expect(desk.turns.some(turn => turn.bot === '서연')).toBe(true))
  const [older] = await desk.jobs('누리'), before = structuredClone(older!.team)
  await desk.chat('누리', '그리고 통기타 줄 가는 데 얼마 드는지도')
  await vi.waitFor(() => expect(desk.turns.some(turn => turn.bot === '도윤')).toBe(true))
  await vi.waitFor(async () => expect((await desk.jobs('누리')).map(job => job.state)).toEqual(['waiting', 'waiting']))
  expect(facts[1]).toEqual({ started: [{ who: '도윤', part: '기타 줄 교체 값' }], runs: expect.stringContaining('background') })
  let tasks = await listTasks(desk.paths)
  const newer = openJobOf(tasks, room)!
  expect(openJobsOf(tasks, room).map(job => job.id)).toEqual([newer.id, older!.id])
  expect(roomJobs(tasks, room).jobs.map(job => [job.id, job.parts.map(part => part.covers)])).toEqual([[older!.id, ['화분 받침대']], [newer.id, ['기타 줄 교체 값']]])
  expect([tasks.find(task => task.id === older!.id)!.team!.ask, tasks.find(task => task.id === older!.id)!.team!.members.map(m => [m.role, m.brief])]).toEqual([before!.ask, before!.members.map(m => [m.role, m.brief])])
  expect(newer.team!.ask).toBe('통기타 줄 가는 값')

  await desk.chat('누리', '너무 먼 데는 말고')
  await vi.waitFor(() => expect(facts).toHaveLength(3))
  expect(facts[2]).toEqual({ told: ['도윤'] })
  tasks = await listTasks(desk.paths)
  expect(askCard(tasks.find(task => task.id === newer.id)!.team)).toBe('통기타 줄 가는 값\n집에서 삼십 분 안쪽 가게만')
  expect([tasks.find(task => task.id === older!.id)!.team!.told, tasks.find(task => task.id === older!.id)!.team!.members[0]!.brief]).toEqual([undefined, '베란다 화분 받침대 찾아줘'])

  first()
  await vi.waitFor(async () => expect(await desk.room('누리')).toContain('베란다 화분은 서연이 찾아 왔어요.'))
  expect(desk.turns.filter(turn => turn.report)).toHaveLength(1)
  expect(await desk.room('누리')).not.toContain('기타 줄은 도윤이 찾아 왔어요.')
  expect(openJobsOf(await listTasks(desk.paths), room).map(job => job.id)).toEqual([newer.id])
  second()
  await desk.idle()
  const report = desk.turns.filter(turn => turn.report).map(turn => turn.message)
  expect(report).toHaveLength(2)
  expect(report[1]).toContain('Conditions the person added while the job ran: 1: "집에서 삼십 분 안쪽 가게만".')
  expect(report[0]).not.toContain('Conditions')
  expect((await desk.room('누리')).filter(line => line.endsWith('찾아 왔어요.'))).toEqual(['베란다 화분은 서연이 찾아 왔어요.', '기타 줄은 도윤이 찾아 왔어요.'])
  expect(openJobOf(await listTasks(desk.paths), room)).toBeUndefined()
})
