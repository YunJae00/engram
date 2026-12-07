import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { FRIEND_LINK, type Engine, type ToolSessionJob } from 'core'

const chosen = vi.hoisted(() => ({ engine: undefined as unknown }))
vi.mock('electron', async () => (await import('./app-jobs.js')).mocks.electron())
vi.mock('../src/main/office-host.js', async original => (await import('./app-jobs.js')).mocks.office(await original()))
vi.mock('../src/main/brain-connections.js', async original => (await import('./app-jobs.js')).mocks.brain(await original()))
vi.mock('../src/main/ai-selection.js', async original => ({ ...(await original() as object), chatEngine: async () => chosen.engine }))
import { appWorld, host, scratchRoot } from './app-jobs.js'
import { friendLinkOpened, registerIpc } from '../src/main/ipc.js'

let base = ''
beforeAll(async () => { base = await scratchRoot('friend-link-open') })
afterAll(async () => { await rm(base, { recursive: true, force: true, maxRetries: 5 }) })

it('a friend link opened from outside the app, even before the app is ready, arrives as one message of the person in the main thread and takes the one path; any other address is ignored', async () => {
  const world = await appWorld('claude', join(base, 'open'))
  await mkdir(join(host.home, 'userData'), { recursive: true })
  const asked: string[] = []
  chosen.engine = { ...world.engine, runTools: async (job: ToolSessionJob) => { asked.push(job.prompt); return { answer: '친구 링크 열었어요.' } } } as Engine
  const link = `${FRIEND_LINK}eyJ2IjoyfQ.abcd`
  friendLinkOpened('https://example.com/공방')
  friendLinkOpened(link)
  registerIpc(world.ctx)
  await vi.waitFor(() => expect(asked).toHaveLength(1), { timeout: 10_000 })
  expect(asked[0]).toContain(link)
  expect(asked[0]).not.toContain('example.com')
  const { readBotTranscript } = await import('core')
  expect((await readBotTranscript(world.paths, world.bot.id)).filter(turn => turn.role === 'user').map(turn => turn.text)).toEqual([link])
})
