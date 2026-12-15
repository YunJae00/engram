import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { listTasks, openItems, readBotTranscript, type Engine } from 'core'

const chosen = vi.hoisted(() => ({ engine: undefined as unknown }))
vi.mock('electron', async () => (await import('./app-jobs.js')).mocks.electron())
vi.mock('../src/main/office-host.js', async original => (await import('./app-jobs.js')).mocks.office(await original()))
vi.mock('../src/main/brain-connections.js', async original => (await import('./app-jobs.js')).mocks.brain(await original()))
vi.mock('../src/main/ai-selection.js', async original => ({ ...(await original() as object), chatEngine: async () => chosen.engine }))
import { appWorld, host, scratchRoot } from './app-jobs.js'
import { registerIpc } from '../src/main/ipc.js'
import { tapBroadcast } from '../src/main/engine-health.js'
import type { EngramEvent } from '../src/shared/types.js'

let base = ''
beforeAll(async () => { base = await scratchRoot('ask-recorded-once') })
afterAll(async () => { await rm(base, { recursive: true, force: true }) })

it('a message said while an answer runs is stored once, read by that step, and never run as a turn of its own', async () => {
  const world = await appWorld('claude', join(base, 'claude'))
  let calls = 0, open = (): void => undefined
  const held = new Promise<void>(resolve => { open = resolve })
  chosen.engine = { ...world.engine, runTools: async () => { calls++; await held; return { answer: '세 시로 옮겼고, 회의실은 4층이에요.' } } } as Engine
  const first = '회의 몇 시로 옮겼지?', second = '회의실은 몇 층이야?'
  const events: EngramEvent[] = []
  const untap = tapBroadcast(event => { events.push(event) })
  try {
    registerIpc(world.ctx)
    const sent = host.handlers.get('chat:send')!({}, { message: first, botId: world.bot.id, channel: world.channel, history: [], attachments: [] })
    await vi.waitFor(() => expect(calls).toBe(1), { timeout: 15_000 })
    const said = host.handlers.get('chat:say')!({}, world.channel, second) as Promise<{ ok: boolean; inbox?: string; waits?: boolean }>
    await vi.waitFor(async () => expect((await readBotTranscript(world.paths, world.bot.id)).filter(turn => turn.role === 'user').map(turn => [turn.text, !!turn.aside])).toEqual([[first, false], [second, true]]), { timeout: 15_000 })
    open()
    await sent
    expect(await said).toMatchObject({ ok: true })
    expect((await said).waits).toBeUndefined()
    await vi.waitFor(() => expect(events.some(event => event.type === 'bot:working' && !event.working)).toBe(true), { timeout: 15_000 })
    await vi.waitFor(async () => expect((await readBotTranscript(world.paths, world.bot.id)).filter(turn => turn.inbox)).toEqual([]), { timeout: 15_000 })
    const stored = (await readBotTranscript(world.paths, world.bot.id)).filter(turn => !turn.progress)
    expect(stored.map(turn => [turn.role, turn.text])).toEqual([['user', first], ['user', second], ['assistant', '세 시로 옮겼고, 회의실은 4층이에요.']])
    expect(await openItems(world.paths, world.bot.id)).toEqual([])
    expect(events.filter(event => event.type === 'chat:done')).toHaveLength(1)
    expect((await listTasks(world.paths)).map(task => [task.goal, task.state])).toEqual([[first, 'done']])
  } finally { untap() }
}, 40_000)
