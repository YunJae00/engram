import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { backgroundOpen, listTasks, restartJob, updateTask, type DelegatedTask, type VaultPaths } from '../src/index.js'

const at = new Date().toISOString()
const oldTask = {
  id: 't-old', goal: '의자 다리 다 깎으면 알려줘', botId: 'b1', state: 'waiting', awaitingEmployees: true, turns: 1, approvals: [], log: [], createdAt: at, updatedAt: at,
  team: { members: [{ id: 'm1', parentId: null, depth: 1, role: '사포', brief: '다리 네 개 깎기', botId: 'b2', background: true, state: 'working', sessionKey: 'team-t-old-m1', hiredAt: at }], hires: 1, maxHires: 6, maxDepth: 2, big: false },
}

async function stored(): Promise<VaultPaths> {
  const root = await mkdtemp(join(tmpdir(), 'friend-part-')), paths = { cache: join(root, '.engram') } as unknown as VaultPaths
  await mkdir(paths.cache, { recursive: true })
  await writeFile(join(paths.cache, 'tasks.json'), JSON.stringify({ tasks: [oldTask] }))
  return paths
}

it('a tasks.json written before friend parts reads as before and is not rewritten by reading', async () => {
  const paths = await stored()
  const before = await readFile(join(paths.cache, 'tasks.json'), 'utf8')
  const [task] = await listTasks(paths)
  expect(task!.team!.members[0]).toEqual(oldTask.team.members[0])
  expect(backgroundOpen(task!)).toBe(true)
  expect(await readFile(join(paths.cache, 'tasks.json'), 'utf8')).toBe(before)
})

it('a restart re-hires an open teammate part of a job, as today', async () => {
  const paths = await stored()
  let decision: string | undefined
  const task = await updateTask(paths, 't-old', t => { decision = restartJob(t, new Date()) }) as DelegatedTask
  expect(decision).toBe('resume')
  expect(task.team!.members[0]!.state).toBe('hired')
})
