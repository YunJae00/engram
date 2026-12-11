import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createTask, listTasks, restartJob, updateTask, type VaultPaths } from '../src/index.js'
import { cardParts, resultOwed } from '../src/job-ledger.js'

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
  expect(decided).toEqual({ 't-card': 'closed', 't-job': 'resume', 't-own': 'resume' })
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

it('a team an older app had already reported before a late part (lateTold, no told marks) owes only the late part', async () => {
  const team = { members: [part('m1', { state: 'done', result: 'first kiln: cone 6' }), part('m2', { state: 'done', result: 'second kiln: cone 10', late: true })], hires: 2, maxHires: 6, maxDepth: 2, big: false, lateTold: true }
  const older = { ...base, id: 't-late', goal: 'two kiln schedules', botId: 'b-lead', state: 'waiting', awaitingEmployees: true, team }
  const [task] = await listTasks(await vault({ tasks: [older] }))
  expect(task!.team!.members.map(m => [m.id, m.told])).toEqual([['m1', true], ['m2', undefined]])
  expect(cardParts(task!).map(m => m.id)).toEqual(['m2'])
  expect(resultOwed(task!)).toBe(true)
  const [same] = await listTasks(await vault({ version: 2, tasks: [older] }))
  expect(same!.team!.members.map(m => m.told)).toEqual([undefined, undefined])
})
