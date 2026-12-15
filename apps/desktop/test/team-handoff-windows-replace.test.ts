import './helpers/as-mac.js'
import { rm } from 'node:fs/promises'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

vi.mock('node:fs', async original => (await import('./helpers/windows-replace.js')).noMacBrowsers(await original()))
vi.mock('node:fs/promises', async original => (await import('./helpers/windows-replace.js')).windowsReplace(await original()))
vi.mock('../../../packages/core/src/rename-with-retry.js', async original => (await import('./helpers/windows-replace.js')).noRetry(await original()))
vi.mock('electron', async () => (await import('./app-jobs.js')).mocks.electron())
vi.mock('../src/main/office-host.js', async original => (await import('./app-jobs.js')).mocks.office(await original()))
vi.mock('../src/main/brain-connections.js', async original => (await import('./app-jobs.js')).mocks.brain(await original()))
vi.mock('../src/main/run-text.js', async original => ({ ...(await original() as object), runText: async () => ({ code: 0, out: '[]', err: '' }) }))
vi.mock('../src/main/ai-selection.js', async original => (await import('./app-jobs.js')).mocks.selection(await original()))
import { appWorld, freezeDate, scratchRoot, teamJobs } from './app-jobs.js'
import { refused } from './helpers/windows-replace.js'

const roots: string[] = []
afterAll(async () => { vi.useRealTimers(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

let team: Awaited<ReturnType<typeof teamJobs>>
beforeAll(async () => {
  freezeDate()
  const root = await scratchRoot('team-handoff-windows')
  roots.push(root)
  team = await teamJobs(await appWorld('claude', root))
})

it('a part handed on from one teammate to the next starts and hands back on a file system that refuses to replace a file someone has open', () => {
  expect(refused).toEqual([])
  expect([team.reading, team.maker, team.handed].map(job => job?.system.split(',')[0])).toEqual(['You are Haneul', 'You are Doyun', 'You are Bora'])
})

it('teammates get the web tools on a machine with no browser in the mac application folder', () => {
  const names = (job: { tools: { name: string }[] }) => job.tools.map(tool => tool.name)
  for (const job of [team.reading, team.handed]) expect(names(job)).toEqual(expect.arrayContaining(['search_web', 'open_page', 'read_open_page']))
  expect(names(team.maker)).toContain('open_page')
})
