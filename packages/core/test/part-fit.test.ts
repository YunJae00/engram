import { beforeEach, expect, test, vi } from 'vitest'
import { createBot, loadBots, type Bot } from '../src/bots.js'
import { assignTool, MADE_FOR_OTHER, teamContext, type AssignHost } from '../src/company-tools.js'
import type { DelegatedTask } from '../src/delegated-tasks.js'
import { teamTool } from '../src/team-tools.js'
import { initVault, type VaultPaths } from '../src/vault.js'
import { peerEnds, tmpVaultRoot } from './helpers.js'

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T09:00:00Z') }) })

const job = (id: string, lead: Bot, goal: string): DelegatedTask => ({ id, goal, botId: lead.id, state: 'running', turns: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), approvals: [], log: [] })
type Facts = { started: { who?: string; part: string }[]; refused?: { who?: string; part?: string; reason: string; madeFor?: string }[]; addedToTeam?: string[] }

async function desk() {
  const paths = await initVault(await tmpVaultRoot('part-fit'), { git: false })
  const lead = await createBot(paths, { name: '바다' })
  const assign = async (task: DelegatedTask, parts: Record<string, unknown>[], said = task.goal, since = new Date().toISOString()): Promise<Facts> => {
    const host: AssignHost = { change: async work => work(task, [task]), release: async () => undefined, later: async () => undefined, running: async () => [], ...peerEnds(paths, task), said: () => said, since, job: () => ({ change: async () => undefined, later: async () => undefined }) }
    return JSON.parse(await assignTool(paths, host, () => undefined).run({ ask: task.goal, parts }, { task: '' }) as string) as Facts
  }
  return { paths, lead, assign, named: async (name: string) => (await loadBots(paths)).find(bot => bot.name === name) }
}
const roster = (paths: VaultPaths, lead: Bot): Promise<string> => teamContext(paths, lead.id, [], true)

test('a bot that assign adds takes the part\'s label as its role and records the job and label it was made for; one added by team alone carries no such record', async () => {
  const d = await desk(), first = job('t1', d.lead, '김장 준비 나눠서 알아봐줘')
  const out = await d.assign(first, [{ who: '배추 담당', covers: '절임배추 시세', brief: '이번 주 절임배추 20kg 시세를 알아봐줘' }])
  expect(out.started).toEqual([{ who: '배추 담당', part: '절임배추 시세' }])
  expect(await d.named('배추 담당')).toMatchObject({ label: '절임배추 시세', madeFor: { job: 't1', covers: '절임배추 시세' } })
  await teamTool(d.paths, () => undefined).run({ add: [{ name: '소금', role: '장보기 담당' }] }, { task: '' })
  const plain = (await d.named('소금'))!
  expect(plain.label).toBe('장보기 담당')
  expect(plain.madeFor).toBeUndefined()
})

test('a teammate team adds in the turn that then hands it a part is recorded as made for that part, and one added in an earlier turn is not', async () => {
  const d = await desk(), team = teamTool(d.paths, () => undefined)
  await team.run({ add: [{ name: '한결', role: '서류 담당' }] }, { task: '' })
  vi.setSystemTime(new Date('2026-12-25T09:05:00Z'))
  const turn = new Date().toISOString(), task = job('t1', d.lead, '이사 준비 나눠서 알아봐줘')
  vi.setSystemTime(new Date('2026-12-25T09:05:02Z'))
  await team.run({ add: [{ name: '누리', role: '이사 담당' }] }, { task: '' })
  const out = await d.assign(task, [{ who: '누리', covers: '포장이사 견적', brief: '포장이사 견적 세 곳을 알아봐줘' }, { who: '한결', covers: '전입신고 서류', brief: '전입신고에 필요한 서류를 알아봐줘' }], task.goal, turn)
  expect(out.started.map(one => one.who)).toEqual(['누리', '한결'])
  expect(await d.named('누리')).toMatchObject({ label: '포장이사 견적', madeFor: { job: 't1', covers: '포장이사 견적' } })
  expect(await d.named('한결')).toMatchObject({ label: '서류 담당' })
  expect((await d.named('한결'))!.madeFor).toBeUndefined()
})

test('the roster says what a job-made bot was made for and no longer offers every listed bot for splitting work', async () => {
  const d = await desk()
  await d.assign(job('t1', d.lead, '캠핑 준비 나눠서 알아봐줘'), [{ who: '텐트 조사', covers: '4인용 텐트 가격', brief: '4인용 텐트 가격대를 알아봐줘' }])
  await teamTool(d.paths, () => undefined).run({ add: [{ name: '마루', role: '요리 담당' }] }, { task: '' })
  const lines = (await roster(d.paths, d.lead)).split('\n')
  expect(lines[0]).toBe('Your team:')
  expect(lines.find(line => line.startsWith('- 텐트 조사'))).toBe('- 텐트 조사 (made for one part of a job, "4인용 텐트 가격"; other work is theirs only when the person names them). Inbox: 1 waiting. Now: no work in hand.')
  expect(lines.find(line => line.startsWith('- 마루'))).toBe('- 마루 (요리 담당). Inbox: 0 waiting. Now: no work in hand.')
})

test('a part for a bot made for another job\'s part is refused with its reason unless the person\'s words name that bot; the other rows of the call start either way, and its own job still takes it', async () => {
  const d = await desk(), first = job('t1', d.lead, '김장 준비 나눠서 알아봐줘')
  await d.assign(first, [{ who: '배추 담당', covers: '절임배추 시세', brief: '이번 주 절임배추 20kg 시세를 알아봐줘' }])
  await teamTool(d.paths, () => undefined).run({ add: [{ name: '소금', role: '장보기 담당' }] }, { task: '' })
  vi.setSystemTime(new Date('2026-12-25T09:10:00Z'))
  const rows = [{ who: '배추 담당', covers: '눈썰매장 요금', brief: '근교 눈썰매장 요금을 알아봐줘' }, { who: '소금', covers: '썰매 대여', brief: '썰매 대여 가격을 알아봐줘' }, { covers: '주차', brief: '눈썰매장 주차 요금을 알아봐줘' }]
  const unnamed = await d.assign(job('t2', d.lead, '주말 눈썰매장 나눠서 알아봐줘'), rows)
  expect(unnamed.refused).toEqual([{ who: '배추 담당', part: '눈썰매장 요금', reason: MADE_FOR_OTHER, madeFor: '절임배추 시세' }])
  expect(unnamed.started).toEqual([{ who: '소금', part: '썰매 대여' }, { part: '주차' }])
  const named = await d.assign(job('t3', d.lead, '눈썰매장은 배추 담당한테도 하나 맡겨줘'), rows)
  expect(named.refused).toBeUndefined()
  expect(named.started.map(one => one.who)).toEqual(['배추 담당', '소금', undefined])
  first.team!.members[0]!.state = 'done'
  const again = await d.assign(first, [{ who: '배추 담당', covers: '고춧가루 시세', brief: '고춧가루 1kg 시세를 알아봐줘' }], '고춧가루도 넣어줘')
  expect(again.refused).toBeUndefined()
  expect(again.started).toEqual([{ who: '배추 담당', part: '고춧가루 시세' }])
  expect((await d.named('배추 담당'))!.madeFor).toEqual({ job: 't1', covers: '절임배추 시세' })
})

test('one assign call with four new names makes four teammates and starts four parts, with no team call before it', async () => {
  const d = await desk(), task = job('t1', d.lead, '동네 도서관 네 곳 겨울 프로그램 알아봐줘')
  const names = ['숲속 조사', '강변 조사', '언덕 조사', '역앞 조사']
  const out = await d.assign(task, names.map(who => ({ who, covers: `${who.split(' ')[0]} 도서관`, brief: `${who.split(' ')[0]} 도서관 겨울 프로그램을 알아봐줘` })))
  expect(out.addedToTeam).toEqual(names)
  expect(out.started).toEqual(names.map(who => ({ who, part: `${who.split(' ')[0]} 도서관` })))
  expect(out.refused).toBeUndefined()
  expect((await loadBots(d.paths)).filter(bot => names.includes(bot.name)).map(bot => bot.madeFor?.job)).toEqual(['t1', 't1', 't1', 't1'])
  expect(task.team!.members.map(m => [m.role, m.title, m.state])).toEqual(names.map(who => [who, `${who.split(' ')[0]} 도서관`, 'hired']))
})
