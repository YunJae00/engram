import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { HAND_OVER_NOW, LEAD_FOREGROUND_MS, type Engine, type ToolSessionJob } from 'core'

const chosen = vi.hoisted(() => ({ engine: undefined as unknown }))
vi.mock('electron', async () => (await import('./app-jobs.js')).mocks.electron())
vi.mock('../src/main/office-host.js', async original => (await import('./app-jobs.js')).mocks.office(await original()))
vi.mock('../src/main/brain-connections.js', async original => (await import('./app-jobs.js')).mocks.brain(await original()))
vi.mock('../src/main/ai-selection.js', async original => ({ ...(await original() as object), chatEngine: async () => chosen.engine }))
import { appWorld, host, scratchRoot } from './app-jobs.js'
import { registerIpc } from '../src/main/ipc.js'
import { fakeClockEach } from './helpers/fake-clock.js'

fakeClockEach()

let base = ''
beforeAll(async () => { base = await scratchRoot('bot-turn-calls') })
afterAll(async () => { await rm(base, { recursive: true, force: true }) })

it('a bot turn in a vault past the small-vault size with no search hit makes no model call before its lead turn: no retrieval call, no cold prompt', async () => {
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
  await host.handlers.get('chat:send')!({}, { message: '베란다 화분 마지막으로 물 준 날 언제야?', botId: world.bot.id, channel: world.channel, history: [], attachments: [] })
  await vi.waitFor(() => expect(calls).toContain('lead'))
  expect(calls.slice(0, calls.indexOf('lead') + 1)).toEqual(['lead'])
})

it.each([
  { id: 'claude', scheduled: false },
  { id: 'codex', scheduled: false },
  { id: 'claude', scheduled: true },
] as const)('a reply on $id that keeps reading is told to hand the rest over, unless a schedule started it (scheduled=$scheduled)', async ({ id, scheduled }) => {
  const world = await appWorld(id, join(base, `foreground-${id}-${scheduled}`))
  await mkdir(join(host.home, 'userData'), { recursive: true })
  const seen: string[] = []
  chosen.engine = { ...world.engine, runTools: async (job: ToolSessionJob) => {
    const read = async () => { seen.push(String(await job.tools.find(tool => tool.name === 'search_chats')!.run({ query: 'balcony' }))) }
    await read()
    await new Promise(done => setTimeout(done, LEAD_FOREGROUND_MS + 1))
    await read()
    return { answer: '화분은 여섯 개예요.' }
  } } as Engine
  registerIpc(world.ctx)
  await host.handlers.get('chat:send')!({}, { message: '베란다 화분 다 세어줘', botId: world.bot.id, channel: world.channel, history: [], attachments: [], ...(scheduled ? { scheduled } : {}) })
  await vi.waitFor(() => expect(seen).toHaveLength(2))
  expect(seen[0]).not.toContain(HAND_OVER_NOW)
  expect(seen[1]!.includes(HAND_OVER_NOW)).toBe(!scheduled)
})
