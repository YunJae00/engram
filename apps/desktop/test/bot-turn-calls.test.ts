import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import type { Engine, ToolSessionJob } from 'core'

const chosen = vi.hoisted(() => ({ engine: undefined as unknown }))
vi.mock('electron', async () => (await import('./app-jobs.js')).mocks.electron())
vi.mock('../src/main/office-host.js', async original => (await import('./app-jobs.js')).mocks.office(await original()))
vi.mock('../src/main/brain-connections.js', async original => (await import('./app-jobs.js')).mocks.brain(await original()))
vi.mock('../src/main/ai-selection.js', async original => ({ ...(await original() as object), chatEngine: async () => chosen.engine }))
import { appWorld, host, scratchRoot } from './app-jobs.js'
import { registerIpc } from '../src/main/ipc.js'

let base = ''
beforeAll(async () => { base = await scratchRoot('bot-turn-calls') })
afterAll(async () => { await rm(base, { recursive: true, force: true }) })

it('a bot turn in a vault past the small-vault size with no search hit makes the retrieval call before its lead turn today', async () => {
  const world = await appWorld('claude', join(base, 'calls'))
  await mkdir(join(host.home, 'userData'), { recursive: true })
  const note = (at: number) => ({ front: { id: `note-${at}`, status: 'current', created: '2026-11-01T09:00:00Z', triggers: [], derived_from: [], links: [], related: [] }, body: `화분 물 주기 기록 ${at}` })
  const notes = Array.from({ length: 13 }, (_, at) => note(at))
  Object.assign(world.ctx, { store: { getAll: () => notes, search: () => [], get: (id: string) => notes.find(one => one.front.id === id) ?? null } })
  const calls: string[] = []
  chosen.engine = {
    ...world.engine,
    run: async function* (job: { prompt: string }) { calls.push(`run ${job.prompt.split('\n')[0]!.slice(0, 40)}`); yield { type: 'result', text: '{"queries":[]}' } },
    runTools: async (job: ToolSessionJob) => { calls.push('lead'); world.jobs.push(job); return { answer: '됐어요.' } },
  } as Engine
  registerIpc(world.ctx)
  await host.handlers.get('chat:send')!({}, { message: '베란다 화분 마지막으로 물 준 날 언제야?', botId: world.bot.id, channel: world.channel, history: [] })
  await vi.waitFor(() => expect(calls).toContain('lead'), { timeout: 10_000 })
  expect(calls.slice(0, calls.indexOf('lead') + 1)).toEqual(['run We are running a full-text search (BM25-', 'lead'])
})
