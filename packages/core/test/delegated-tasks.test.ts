import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { continuationPrompt, createMember, createTask, hireRefusal, listTasks, logTask, personStarted, releaseMembers, startMember, TASK_MAX_TURNS, TASK_TOKEN_BUDGET, updateTask, type DelegatedTask, type TeamMember } from '../src/delegated-tasks.js'
import type { VaultPaths } from '../src/vault.js'

async function tempPaths(): Promise<VaultPaths> {
  const root = await mkdtemp(join(tmpdir(), 'engram-tasks-'))
  return { root, workspace: root, cache: join(root, '.engram') } as unknown as VaultPaths
}

it('keeps delegated tasks on disk through concurrent changes and bounds their log', async () => {
  const paths = await tempPaths()
  const [a, b] = await Promise.all([createTask(paths, '  Reconcile the September invoices  ', 'bot-a'), createTask(paths, 'Draft the weekly report', 'bot-b')])
  expect(a.goal).toBe('Reconcile the September invoices')
  await Promise.all([
    updateTask(paths, a.id, (t) => { t.state = 'running'; for (let i = 0; i < 80; i++) logTask(t, `step ${i}`) }),
    updateTask(paths, b.id, (t) => { t.close = { key: `${b.id}:lead`, covers: [], phase: 'delivered', draft: 'Drafted.', calls: 1 }; t.state = 'done' }),
  ])
  const tasks = await listTasks(paths)
  expect(tasks.map((t) => t.state).sort()).toEqual(['done', 'running'])
  expect(tasks.find((t) => t.id === a.id)!.log).toHaveLength(60)
  expect(tasks.find((t) => t.id === b.id)!.finishedAt).toBeTruthy()
  expect(JSON.parse(await readFile(join(paths.cache, 'tasks.json'), 'utf8')).tasks).toHaveLength(2)
  await expect(createTask(paths, '   ', 'bot-c')).rejects.toThrow('Say what the task is')
})

it('continues with the goal verbatim and says why', async () => {
  const paths = await tempPaths()
  const task = await createTask(paths, 'File the expense report\nKeep receipts attached.', 'bot-a')
  const restart = continuationPrompt(task, 'restart')
  expect(restart).toContain('The app restarted mid-job. The person was already told the job goes on; do only what is left')
  expect(restart.endsWith('The delegated task, verbatim:\nFile the expense report\nKeep receipts attached.')).toBe(true)
  expect(continuationPrompt(task, 'answer', 'Their answer: use the team card')).toContain('Their answer: use the team card')
  expect(continuationPrompt(task, 'report')).toContain('its name, what they found, its source link; nothing after it.\n')
  expect(continuationPrompt({ ...task, result: 'draft' }, 'limit')).not.toContain('draft')
  for (const reason of ['limit', 'restart', 'answer', 'approved', 'report'] as const) expect(continuationPrompt({ ...task, result: 'The ledger totals 9,180.' }, reason)).not.toMatch(/report_result_check|check the result|9,180/)
})

it('creates, starts and cancels three ferry comparisons through one stored lifecycle', async () => {
  const paths = await tempPaths()
  const task = await createTask(paths, 'Compare ferry departures for three islands', 'bot-a')
  const at = '2026-11-30T00:00:00.000Z'
  await updateTask(paths, task.id, t => {
    t.team = { members: [], hires: 0, maxHires: 8, maxDepth: 3, big: false }
    for (const island of ['Ulleungdo', 'Geojedo', 'Wando']) createMember(t, null, { role: island, brief: `${island} ferry departures` }, at)
    expect(t.team.hires).toBe(3)
    expect(t.team.members.map(startMember).map(m => m?.state)).toEqual(['working', 'working', 'working'])
  })
  const stored = (await listTasks(paths)).find(t => t.id === task.id)!
  expect(stored.team!.members.map(m => m.sessionKey)).toEqual(['team-' + task.id + '-m1', 'team-' + task.id + '-m2', 'team-' + task.id + '-m3'])
  await updateTask(paths, task.id, t => { expect(releaseMembers(t.team!, at)).toHaveLength(3) })
  expect((await listTasks(paths)).find(t => t.id === task.id)!.team!.members.map(m => m.state)).toEqual(['released', 'released', 'released'])
})

it('refuses each job limit for library opening-hour parts with a reason, counting open parts across the app', () => {
  const at = '2026-11-30T00:00:00.000Z'
  const job = (id: string, botId: string, parts: Partial<TeamMember>[], over: Partial<DelegatedTask> = {}): DelegatedTask => ({ id, goal: 'Check library opening hours', botId, state: 'running', turns: 1, createdAt: at, updatedAt: at, approvals: [], log: [], ...over,
    team: { members: parts.map((m, i) => ({ id: `m${i + 1}`, parentId: null, depth: 1, role: `branch ${i + 1}`, brief: 'opening hours', state: 'working', sessionKey: `k${i}`, hiredAt: at, ...m })), hires: parts.length, maxHires: 6, maxDepth: 2, big: false } })
  const fresh = job('a', 'lib', [])
  expect(hireRefusal(fresh, null, 6, 0, [])).toBeUndefined()
  expect(hireRefusal(fresh, null, 7, 0, [])).toMatch(/^Hire budget: 0 of 6 used, 6 left/)
  const nested = job('a', 'lib', [{}, { id: 'm2', parentId: 'm1', depth: 2 }])
  expect(hireRefusal(nested, 'm1', 1, 0, [])).toBeUndefined()
  expect(hireRefusal(nested, 'm2', 1, 0, [])).toBe('Depth limit: a depth-2 member cannot hire. Do this part yourself.')
  expect(hireRefusal(nested, 'm1', 1, 1, [])).toMatch(/^Depth limit: a part of your own runs at depth 1/)
  const elsewhere = job('b', 'lib', [{ own: true }, { own: true, state: 'done' }, { botId: 'lib' }])
  expect(hireRefusal(fresh, null, 1, 1, [elsewhere])).toBeUndefined()
  expect(hireRefusal(fresh, null, 2, 2, [elsewhere])).toMatch(/^Own part limit: 1 of 2/)
  expect(hireRefusal(fresh, null, 2, 2, [{ ...elsewhere, state: 'stopped' }])).toBeUndefined()
  const busy = [job('c', 'museum', [{}, {}, {}, {}]), job('d', 'park', [{}, {}, { state: 'waiting' }])]
  expect(hireRefusal(fresh, null, 1, 0, busy)).toBeUndefined()
  expect(hireRefusal(fresh, null, 2, 0, busy)).toBe('Running limit: 7 of 8 parts are working across the app. Hire at most 1 or do the work yourself.')
  expect(hireRefusal(job('a', 'lib', [], { tokensUsed: TASK_TOKEN_BUDGET }), null, 1, 0, [])).toMatch(/^Job limit/)
  expect(hireRefusal(job('a', 'lib', [], { turns: TASK_MAX_TURNS }), null, 1, 0, [])).toMatch(/^Job limit/)
})

it('still reads a stored job whose helpers went three levels deep under the old limit', async () => {
  const paths = await tempPaths()
  const task = await createTask(paths, 'Compare bakery opening hours', 'bot-a')
  const at = '2026-11-30T00:00:00.000Z'
  await updateTask(paths, task.id, t => {
    t.team = { members: [], hires: 0, maxHires: 8, maxDepth: 3, big: false }
    createMember(t, null, { role: 'Mapo', brief: 'hours' }, at)
    createMember(t, 'm1', { role: 'helper', brief: 'hours' }, at)
    createMember(t, 'm2', { role: 'deep', brief: 'hours' }, at)
  })
  expect((await listTasks(paths))[0]!.team!.members.map(m => m.depth)).toEqual([1, 2, 3])
})

it('holds a running stored job from the older, larger limits to the current hire and depth limits', async () => {
  const paths = await tempPaths()
  const task = await createTask(paths, 'Compare swimming pool lane hours', 'bot-pool')
  const at = '2026-11-30T00:00:00.000Z'
  await updateTask(paths, task.id, t => {
    t.state = 'running'
    t.team = { members: [], hires: 0, maxHires: 8, maxDepth: 3, big: false }
    for (const pool of ['Mokdong', 'Jamsil', 'Olympic', 'Ttukseom', 'Yeouido']) createMember(t, null, { role: pool, brief: 'lane hours' }, at)
    createMember(t, 'm1', { role: 'Mokdong weekend', brief: 'weekend lane hours' }, at)
  })
  const stored = (await listTasks(paths))[0]!
  expect(hireRefusal(stored, null, 1, 0, [])).toBe('Hire budget: 6 of 6 used, 0 left. Hire at most 0 or do the work yourself.')
  expect(hireRefusal({ ...stored, team: { ...stored.team!, hires: 2 } }, 'm6', 1, 0, [])).toBe('Depth limit: a depth-2 member cannot hire. Do this part yourself.')
})

it('lets only one of two jobs that change at the same moment take the last app-wide working slot', async () => {
  const paths = await tempPaths()
  const at = '2026-11-30T00:00:00.000Z'
  const open = async (botId: string, parts: number) => {
    const task = await createTask(paths, 'Check bike rental stations', botId)
    await updateTask(paths, task.id, t => { t.state = 'running'; t.team = { members: [], hires: 0, maxHires: 6, maxDepth: 2, big: false }; for (let i = 0; i < parts; i++) createMember(t, null, { role: `station ${i + 1}`, brief: 'free bikes now' }, at) })
    return task.id
  }
  const ids = [await open('bot-east', 4), await open('bot-west', 3)]
  const said = await Promise.all(ids.map(id => updateTask(paths, id, (t, all) => { const refuse = hireRefusal(t, null, 1, 0, all); if (!refuse) createMember(t, null, { role: 'riverside', brief: 'free bikes now' }, at); t.question = refuse ?? '' })))
  expect(said.map(t => t!.question)).toEqual(['', 'Running limit: 8 of 8 parts are working across the app. Hire at most 0 or do the work yourself.'])
  expect((await listTasks(paths)).flatMap(t => t.team!.members).length).toBe(8)
})

it('a job counts as the person\'s only when the message that started its chain was theirs', () => {
  const from = (root: string) => ({ botId: 'b2', job: root, part: 'm1', hop: 1, root, path: ['b1', 'b2'] })
  const tasks = [{ id: 'typed' }, { id: 'routine', scheduled: true as const }, { id: 'for-typed', from: from('typed') }, { id: 'for-routine', from: from('routine') }]
  expect(tasks.map(task => personStarted(task, tasks))).toEqual([true, false, true, false])
  expect(personStarted({ id: 'orphan', from: from('gone') }, tasks)).toBe(false)
})
