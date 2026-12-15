import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { listTasks, readBotTranscript, type Engine, type ToolSessionJob } from 'core'

const chosen = vi.hoisted(() => ({ engine: undefined as unknown }))
vi.mock('electron', async () => (await import('./app-jobs.js')).mocks.electron())
vi.mock('../src/main/office-host.js', async original => (await import('./app-jobs.js')).mocks.office(await original()))
vi.mock('../src/main/brain-connections.js', async original => (await import('./app-jobs.js')).mocks.brain(await original()))
vi.mock('../src/main/ai-selection.js', async original => ({ ...(await original() as object), chatEngine: async () => chosen.engine }))
import { appWorld, host, scratchRoot } from './app-jobs.js'
import { fakeClock } from './helpers/fake-clock.js'
import { registerIpc } from '../src/main/ipc.js'
import { tapBroadcast } from '../src/main/engine-health.js'
import { stopLine } from '../src/main/locale/stop-words.js'
import { roomJobs } from '../src/main/room-jobs.js'
import type { EngramEvent } from '../src/shared/types.js'

let base = ''
beforeAll(async () => { base = await scratchRoot('stop-typed') })
afterAll(async () => { await rm(base, { recursive: true, force: true }) })
beforeEach(() => { fakeClock(1_000) })

it.each(['그만해 줘', 'stop it', '중지'])('a typed "%s" sent through the room entry while a teammate part works stops the part and starts no job', async said => {
  const world = await appWorld('claude', join(base, encodeURIComponent(said)))
  await mkdir(join(host.home, 'userData'), { recursive: true })
  const parts: { aborted: boolean }[] = []
  let leads = 0
  chosen.engine = { ...world.engine, runTools: async (job: ToolSessionJob) => {
    const assign = job.tools.find(tool => tool.name === 'assign')
    if (!assign || job.tools.some(tool => tool.name === 'hand_back')) {
      const part = { aborted: false }
      parts.push(part)
      job.onStart?.()
      return new Promise(resolve => job.signal!.addEventListener('abort', () => { part.aborted = true; resolve({ answer: '', error: 'canceled' }) }))
    }
    leads++
    await assign.run({ ask: '동네 수영장 세 곳', parts: [{ who: '하람', brief: '동네 수영장 세 곳 찾기', want: 3 }] })
    return { answer: '하람한테 맡겼어요.' }
  } } as Engine
  const events: EngramEvent[] = []
  const untap = tapBroadcast(event => { if ('channel' in event && event.channel === world.channel) events.push(event) })
  const send = (message: string) => host.handlers.get('chat:send')!({}, { message, botId: world.bot.id, channel: world.channel, history: [], attachments: [] })
  try {
    registerIpc(world.ctx)
    await send('하람한테 동네 수영장 세 곳 찾아 달라고 해줘')
    await vi.waitFor(() => expect(parts).toHaveLength(1))
    const [job, theirs] = await listTasks(world.paths)
    expect(job!.team!.members[0]).toMatchObject({ state: 'working', sessionKey: '', peer: { inbox: `peer:${job!.id}:${job!.team!.members[0]!.id}` } })
    expect([theirs!.goal, theirs!.state, theirs!.botId]).toEqual(['동네 수영장 세 곳 찾기', 'running', job!.team!.members[0]!.botId])
    const before = events.length
    await send(said)
    const line = stopLine(true)
    await vi.waitFor(() => expect(parts[0]!.aborted).toBe(true))
    const tasks = await listTasks(world.paths)
    expect(tasks.map(task => [task.goal, task.state])).toEqual([[job!.goal, 'stopped'], [theirs!.goal, 'stopped']])
    expect(tasks[0]!.team!.members.map(m => m.state)).toEqual(['released'])
    expect(leads).toBe(1)
    expect(parts).toHaveLength(1)
    const stored = (await readBotTranscript(world.paths, world.bot.id)).filter(turn => !turn.progress && !turn.sent)
    expect(stored.slice(-2).map(turn => [turn.role, turn.text])).toEqual([['user', said], ['assistant', line]])
    expect(stored.filter(turn => turn.role === 'assistant' && turn.text === line)).toHaveLength(1)
    expect(events.slice(before).filter(event => event.type === 'chat:done')).toEqual([{ type: 'chat:done', channel: world.channel, text: line, stop: stored.at(-1)!.id }])
    expect(events.slice(before).filter(event => event.type === 'chat:error')).toEqual([])
    expect(tasks.some(task => task.close?.fixedKind === 'limit')).toBe(false)
    expect(roomJobs(tasks, world.bot.id).jobs.flatMap(job => job.parts.map(part => part.state))).toEqual(['stopped'])
  } finally { untap() }
}, 30_000)
