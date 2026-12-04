import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { cometRecord, continuationPrompt, createMember, createTask, hireRefusal, listTasks, logTask, releaseMembers, startMember, tasksToResume, TASK_MAX_TURNS, TASK_TOKEN_BUDGET, updateTask, type DelegatedTask, type TeamMember } from '../src/delegated-tasks.js'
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
    updateTask(paths, b.id, (t) => { t.state = 'done' }),
  ])
  const tasks = await listTasks(paths)
  expect(tasks.map((t) => t.state).sort()).toEqual(['done', 'running'])
  expect(tasks.find((t) => t.id === a.id)!.log).toHaveLength(60)
  expect(tasks.find((t) => t.id === b.id)!.finishedAt).toBeTruthy()
  expect(JSON.parse(await readFile(join(paths.cache, 'tasks.json'), 'utf8')).tasks).toHaveLength(2)
  expect(tasksToResume(tasks).map((t) => t.id)).toEqual([a.id])
  await expect(createTask(paths, '   ', 'bot-c')).rejects.toThrow('Say what the task is')
})

it('continues with the goal verbatim and says why', async () => {
  const paths = await tempPaths()
  const task = await createTask(paths, 'File the expense report\nKeep receipts attached.', 'bot-a')
  const restart = continuationPrompt(task, 'restart')
  expect(restart).toContain('The app restarted')
  expect(restart.endsWith('The delegated task, verbatim:\nFile the expense report\nKeep receipts attached.')).toBe(true)
  expect(continuationPrompt(task, 'answer', 'Their answer: use the team card')).toContain('Their answer: use the team card')
  expect(continuationPrompt(task, 'report')).toContain('its teammate\'s name, what they found, its source link; nothing after it. A part still running gets its row and one plain sentence that it is still coming. Call no tools.')
  task.verificationIssue = 'The output has an unsupported claim.'
  const verify = continuationPrompt(task, 'verify')
  expect(verify).toContain('report_result_check')
  expect(verify).toContain('its outputs, terms and rules count as part of the request')
  expect(verify).toContain('Do not promote optional inspection methods or extra workflows into new requirements')
  expect(verify).toContain('original sources and user request, not your own outputs')
  expect(verify).toContain('Previous check did not pass: The output has an unsupported claim.')
  expect(continuationPrompt({ ...task, result: '[Report](engram-artifact:report.md)' }, 'verify')).toContain('Check this result and correct only what is wrong; do not redo the task:\n[Report](engram-artifact:report.md)')
  expect(continuationPrompt({ ...task, result: 'draft' }, 'limit')).not.toContain('draft')
  expect(verify).toContain('do not keep adding exploratory checks')
  expect(verify).toContain('a mismatch you corrected and confirmed is a pass')
  expect(verify).toContain('nothing to apply to in this result is not_applicable, not unknown')
  expect(verify).toContain('Nothing the request itself asks for can be not_applicable')
})

it('counts how often a comet\'s checked work was confirmed, leaving unchecked tasks out', async () => {
  const paths = await tempPaths()
  const mine = await createTask(paths, 'Report', 'bot-1')
  const unconfirmed = await createTask(paths, 'Sheet', 'bot-1')
  await createTask(paths, 'Question', 'bot-1')
  const theirs = await createTask(paths, 'Other', 'bot-2')
  await updateTask(paths, mine.id, task => { task.verified = true })
  await updateTask(paths, unconfirmed.id, task => { task.verificationIssue = 'The check ran out of time.' })
  await updateTask(paths, theirs.id, task => { task.verified = true })
  expect(cometRecord(await listTasks(paths), 'bot-1')).toEqual({ confirmed: 1, checked: 2 })
  expect(cometRecord(await listTasks(paths), 'bot-3')).toEqual({ confirmed: 0, checked: 0 })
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
  const elsewhere = job('b', 'lib', [{ botId: 'lib' }, { botId: 'lib', state: 'done' }])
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
