import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { listTasks, type Engine, type ToolSessionJob } from 'core'

const chosen = vi.hoisted(() => ({ engine: undefined as unknown }))
const ahead = vi.hoisted(() => ({ started: 0, lanes: [] as string[] }))
vi.mock('electron', async () => (await import('./app-jobs.js')).mocks.electron())
vi.mock('../src/main/office-host.js', async original => (await import('./app-jobs.js')).mocks.office(await original()))
vi.mock('../src/main/brain-connections.js', async original => (await import('./app-jobs.js')).mocks.brain(await original()))
vi.mock('../src/main/ai-selection.js', async original => ({ ...(await original() as object), chatEngine: async () => chosen.engine }))
vi.mock('../src/main/agent-browser.js', async original => ({ ...(await original() as object), startAgentBrowser: () => { ahead.started++ }, openLaneAhead: (lane: string) => { ahead.lanes.push(lane) } }))
import { appWorld, host, scratchRoot } from './app-jobs.js'
import { fakeClock } from './helpers/fake-clock.js'
import { registerIpc } from '../src/main/ipc.js'
import { asBackground, WorkerPool } from '../src/main/worker-pool.js'

let base = ''
beforeAll(async () => { base = await scratchRoot('started-ahead') })
afterAll(async () => { await rm(base, { recursive: true, force: true }) })
beforeEach(() => { fakeClock(1_000); ahead.started = 0; ahead.lanes = [] })

it('a message the person sends in a bot room starts the search browser, a teammate\'s part opens its page as its turn starts and waits for a worker ahead of a chore that queued first', async () => {
  const world = await appWorld('claude', join(base, 'ferry'))
  await mkdir(join(host.home, 'userData'), { recursive: true })
  const pool = new WorkerPool({ base: 1, sample: async () => ({ freePct: 60, swapGrowthBytes: 0, cpuBusyPct: 10 }), log: () => undefined })
  const held = await pool.acquire(), order: string[] = []
  const chore = asBackground(() => pool.acquire()).then(free => { order.push('chore'); free?.() })
  const startedAtLead: number[] = []
  let parts = 0
  chosen.engine = { ...world.engine, runTools: async (job: ToolSessionJob) => {
    const assign = job.tools.find(tool => tool.name === 'assign')
    if (job.tools.some(tool => tool.name === 'hand_back')) {
      parts++
      job.onStart?.()
      const free = await pool.acquire()
      order.push('part')
      free?.()
      const said = 'The night ferry leaves at 23:10'
      await job.tools.find(tool => tool.name === 'hand_back')!.run({ items: [{ text: said, sources: ['https://ferry.example/night'] }], status: 'done' }, { task: '' })
      return { answer: said }
    }
    if (!assign) return { answer: '가온이 찾아 왔어요. 밤 배는 23시 10분에 떠나요.' }
    startedAtLead.push(ahead.started)
    await assign.run({ ask: '밤 배편 시간', parts: [{ who: '가온', brief: '목포에서 제주 가는 밤 배편 시간 찾기', want: 1 }] })
    return { answer: '가온한테 맡겼어요.' }
  } } as Engine
  registerIpc(world.ctx)
  await host.handlers.get('chat:send')!({}, { message: '가온한테 목포에서 제주 가는 밤 배편 시간 찾아 달라고 해줘', botId: world.bot.id, channel: world.channel, history: [], attachments: [] })
  expect(startedAtLead).toEqual([1])
  await vi.waitFor(() => expect(pool.queued).toBe(2))
  const teammate = (await listTasks(world.paths))[0]!.team!.members[0]!.botId!
  expect(ahead.lanes).toHaveLength(1)
  expect(ahead.lanes[0]).toContain(teammate)
  expect(ahead.lanes[0]).not.toBe(world.channel)
  held!()
  await chore
  await vi.waitFor(() => expect(order).toEqual(['part', 'chore']))
  expect(parts).toBe(1)
  expect(ahead.started).toBe(1)
}, 30_000)
