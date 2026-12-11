import { mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createBot, createTask, initVault, listTasks, pairedHub, pairedTransport, restartJob, updateTask, type FriendDesk } from 'core'
import { createMember, startMember } from '../../../packages/core/src/delegated-tasks.js'
import { memorySecrets } from '../src/main/connectors.js'
import { friendDesk } from '../src/main/friends.js'
import { fakeClock } from './helpers/fake-clock.js'

beforeEach(() => { fakeClock() })
const open: FriendDesk[] = []
afterEach(async () => { await Promise.all(open.splice(0).map(desk => desk.close())) })

it('at start the friend desk closes only the cards it raised for an asker that asks again; a job with parts or a scheduled job in any room is left to the one restart path, which keeps or reports it', async () => {
  const root = await realpath(await mkdtemp(resolve('tmp/friend-restart-')))
  const paths = await initVault(join(root, 'vault'), { git: false })
  await createBot(paths, { name: 'Fern' })
  const lent = await createTask(paths, 'tide table question', 'friend-aa')
  await updateTask(paths, lent.id, t => { t.state = 'running'; t.lent = true })
  const parted = await createTask(paths, 'compare two tide tables', 'friend-aa')
  await updateTask(paths, parted.id, t => {
    t.state = 'running'
    t.team = { members: [], hires: 0, maxHires: 3, maxDepth: 1, big: false }
    startMember(createMember(t, null, { role: 'tides', brief: 'tide table', background: true }, t.createdAt))
  })
  const scheduled = await createTask(paths, 'weekly tide summary', 'friend-aa')
  await updateTask(paths, scheduled.id, t => { t.state = 'running'; t.scheduled = true })
  const desk = friendDesk({ paths, secrets: memorySecrets(), person: 'Ash', loopback: true, transport: allowed => pairedTransport(pairedHub(), '127.0.0.9', allowed), answer: { engine: async () => undefined, owner: async () => 'cancel' } })
  open.push(desk)
  await desk.ready
  const state = async (id: string) => (await listTasks(paths)).find(t => t.id === id)!
  expect((await state(lent.id)).state).toBe('stopped')
  expect((await state(parted.id)).state).toBe('running')
  expect((await state(scheduled.id)).state).toBe('running')
  let decided: ReturnType<typeof restartJob> | undefined
  await updateTask(paths, parted.id, t => { decided = restartJob(t, new Date()) })
  expect(decided).toBe('resume')
})

it('at start the friend desk also closes an open card an older app raised before cards were marked lent', async () => {
  const root = await realpath(await mkdtemp(resolve('tmp/friend-restart-')))
  const paths = await initVault(join(root, 'vault'), { git: false })
  await createBot(paths, { name: 'Fern' })
  const at = new Date().toISOString()
  const card = { id: 't-card', goal: 'Ondo', botId: 'friend-bb', state: 'waiting', turns: 0, approvals: [{ url: 'engram-owner:x', answer: undefined }], log: [], createdAt: at, updatedAt: at }
  await writeFile(join(paths.cache, 'tasks.json'), JSON.stringify({ tasks: [card] }))
  const desk = friendDesk({ paths, secrets: memorySecrets(), person: 'Ash', loopback: true, transport: allowed => pairedTransport(pairedHub(), '127.0.0.9', allowed), answer: { engine: async () => undefined, owner: async () => 'cancel' } })
  open.push(desk)
  await desk.ready
  const [stored] = await listTasks(paths)
  expect([stored!.state, stored!.lent]).toEqual(['stopped', true])
})
