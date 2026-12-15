import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createTask, listTasks, updateTask } from '../src/delegated-tasks.js'
import { initVault, type VaultPaths } from '../src/vault.js'
import { refused } from '../../../apps/desktop/test/helpers/windows-replace.js'

vi.mock('node:fs/promises', async original => (await import('../../../apps/desktop/test/helpers/windows-replace.js')).windowsReplace(await original()))
vi.mock('../src/rename-with-retry.js', async original => (await import('../../../apps/desktop/test/helpers/windows-replace.js')).noRetry(await original()))

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

it('a task change lands while other work keeps reading the task list, on a file system that refuses to replace a file someone has open', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tasks-windows-'))
  roots.push(root)
  const paths: VaultPaths = await initVault(join(root, 'vault'), { git: false })
  const task = await createTask(paths, 'sort the receipts', 'b1')
  refused.length = 0
  const steps = Array.from({ length: 12 }, (_, at) => at)
  let writing = true
  const reader = async (): Promise<void> => { while (writing) await listTasks(paths) }
  const readers = [reader(), reader(), reader()]
  for (const at of steps) await updateTask(paths, task.id, live => { live.log.push({ at: new Date().toISOString(), line: `step ${at}` }) })
  writing = false
  await Promise.all(readers)
  expect(refused).toEqual([])
  expect((await listTasks(paths)).find(one => one.id === task.id)?.log.filter(one => one.line.startsWith('step ')).map(one => one.line)).toEqual(steps.map(at => `step ${at}`))
})
