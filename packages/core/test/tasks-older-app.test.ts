import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { continuationPrompt, createTask, WAITING_ON_TEAM_LOG, listTasks, restartJob, updateTask, type VaultPaths } from '../src/index.js'
import { closeJob, resultOwed, toldBy } from '../src/job-ledger.js'
import { readCard } from './result-card.js'

const at = '2026-12-10T03:00:00.000Z'
const base = { turns: 0, approvals: [], log: [], createdAt: at, updatedAt: at }
const part = (id: string, extra: Record<string, unknown>) => ({ id, parentId: null, depth: 1, role: `Kit${id}`, brief: `brief ${id}`, botId: `b-${id}`, background: true, sessionKey: `s-${id}`, hiredAt: at, ...extra })

async function vault(file: Record<string, unknown>): Promise<VaultPaths> {
  const root = await mkdtemp(join(tmpdir(), 'tasks-older-')), paths = { cache: join(root, '.engram') } as unknown as VaultPaths
  await mkdir(paths.cache, { recursive: true })
  await writeFile(join(paths.cache, 'tasks.json'), JSON.stringify(file))
  return paths
}

const roomCard = { ...base, id: 't-card', goal: 'Ondo', botId: 'friend-0a1b2c3d', state: 'running' }
const roomJob = { ...base, id: 't-job', goal: 'two kiln schedules', botId: 'friend-0a1b2c3d', state: 'running', team: { members: [part('m1', { state: 'working' })], hires: 1, maxHires: 6, maxDepth: 2, big: false } }
const ownCard = { ...base, id: 't-own', goal: 'glaze notes', botId: 'b-lead', state: 'running' }

it('an open card holder in a friend room saved by an older app, without the lent mark, reads as lent and closes at restart; a room job with parts and a job in an own room do not', async () => {
  const paths = await vault({ tasks: [roomCard, roomJob, ownCard] })
  const tasks = await listTasks(paths)
  expect(tasks.map(t => [t.id, t.lent])).toEqual([['t-card', true], ['t-job', undefined], ['t-own', undefined]])
  const decided: Record<string, string> = {}
  for (const t of tasks) await updateTask(paths, t.id, open => { decided[t.id] = restartJob(open, new Date(at)) }, new Date(at))
  expect(decided).toEqual({ 't-card': 'closed', 't-job': 'leave', 't-own': 'resume' })
  expect((await listTasks(paths)).find(t => t.id === 't-card')!.state).toBe('stopped')
})

it('once the file is saved by this app, a room task that has no parts yet is never taken for a card holder', async () => {
  const paths = await vault({ tasks: [ownCard] })
  const made = await createTask(paths, 'weekly kiln log', 'friend-0a1b2c3d', new Date(at))
  expect((await listTasks(paths)).find(t => t.id === made.id)!.lent).toBeUndefined()
  await updateTask(paths, made.id, t => { t.state = 'running'; t.scheduled = true })
  const again = (await listTasks(paths)).find(t => t.id === made.id)!
  expect(again.lent).toBeUndefined()
  let decision: string | undefined
  await updateTask(paths, made.id, t => { decision = restartJob(t, new Date(at)) }, new Date(at))
  expect(decision).not.toBe('closed')
})

const lateTeam = () => ({ members: [part('m1', { state: 'done', result: 'first kiln: cone 6' }), part('m2', { state: 'done', result: 'second kiln: cone 10', late: true })], hires: 2, maxHires: 6, maxDepth: 2, big: false, lateTold: true, lateDone: true })
const afterStep = { at, line: WAITING_ON_TEAM_LOG }
const unproven = {
  'flag set, no closing turn stored': { state: 'waiting', awaitingEmployees: true },
  'flag set, its result step failed': { state: 'waiting', awaitingEmployees: true, answered: true, result: 'Handing the two schedules to the team.', log: [afterStep, { at, line: 'Failed: the model call ended.' }] },
  'flag set, its result step came back empty': { state: 'waiting', awaitingEmployees: true, answered: true, result: '', log: [afterStep] },
  'flag set, its result step still in flight at quit': { state: 'running', answered: true, result: 'Handing the two schedules to the team.', log: [afterStep] },
}

it.each(Object.entries(unproven))('a late-told team from an older app (%s) claims no part as told: every ended part stays owed in the result and the job cannot close as delivered', async (_, shape) => {
  const older = { ...base, id: 't-late', goal: 'two kiln schedules', botId: 'b-lead', team: lateTeam(), ...shape }
  const [task] = await listTasks(await vault({ tasks: [older] }))
  expect(task!.team!.members.map(m => [m.id, m.told])).toEqual([['m1', undefined], ['m2', undefined]])
  expect([task!.team!.lateTold, task!.team!.lateDone]).toEqual([undefined, undefined])
  expect(toldBy(task!)).toEqual(['m1', 'm2'])
  expect(resultOwed(task!)).toBe(true)
  expect(closeJob(structuredClone(task!), 'delivered', 'Done')).toBe('failed')
})

const spoken = { state: 'waiting', awaitingEmployees: true, answered: true, result: 'first kiln: cone 6', log: [{ at, line: 'Assigned' }, afterStep] }
const proven = {
  'flag set, a closing turn stored after it, the late part ended': lateTeam(),
  'flag set, a closing turn stored after it, the late part still working': { ...lateTeam(), members: [lateTeam().members[0], part('m2', { state: 'working', late: true })], lateDone: undefined },
}

it.each(Object.entries(proven))('a late-told team from an older app (%s) keeps the parts its stored closing turn told: only the late part is new in the result', async (_, team) => {
  const [task] = await listTasks(await vault({ tasks: [{ ...base, id: 't-late', goal: 'two kiln schedules', botId: 'b-lead', ...spoken, team }] }))
  expect(task!.team!.members.map(m => [m.id, m.told])).toEqual([['m1', true], ['m2', undefined]])
  expect(readCard(continuationPrompt(task!, 'report')).parts.map(one => one.told)).toEqual([true, undefined])
  expect(toldBy(task!)).toEqual(task!.team!.members[1]!.state === 'done' ? ['m2'] : [])
  expect(resultOwed(task!)).toBe(task!.team!.members[1]!.state === 'done')
})

it('a closed job from an older app stays closed, and a file this app saved is read as written', async () => {
  const done = { ...base, id: 't-done', goal: 'two kiln schedules', botId: 'b-lead', team: lateTeam(), state: 'done', answered: true, result: 'first kiln: cone 6; second kiln: cone 10' }
  const [task] = await listTasks(await vault({ tasks: [done] }))
  expect([task!.state, task!.result]).toEqual(['done', done.result])
  const [same] = await listTasks(await vault({ version: 2, tasks: [done] }))
  expect([same!.team!.lateTold, same!.team!.lateDone]).toEqual([true, true])
})
