import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { within } from './helpers/fake-clock.js'
import { appendBotTurn, readBotTranscript, type Engine } from 'core'

const chosen = vi.hoisted(() => ({ engine: undefined as unknown }))
vi.mock('electron', async () => (await import('./app-jobs.js')).mocks.electron())
vi.mock('../src/main/office-host.js', async original => (await import('./app-jobs.js')).mocks.office(await original()))
vi.mock('../src/main/brain-connections.js', async original => (await import('./app-jobs.js')).mocks.brain(await original()))
vi.mock('../src/main/ai-selection.js', async original => ({ ...(await original() as object), chatEngine: async () => chosen.engine }))
import { appWorld, host, scratchRoot } from './app-jobs.js'
import { registerIpc } from '../src/main/ipc.js'
import { followUp } from '../src/main/midstream-followup.js'
import { tapBroadcast } from '../src/main/engine-health.js'
import type { EngramEvent } from '../src/shared/types.js'

let base = ''
beforeAll(async () => { base = await scratchRoot('ask-recorded-once') })
afterAll(async () => { await rm(base, { recursive: true, force: true }) })

it('a message already stored while the last answer ran keeps one row when its own answer is delivered', within(30_000, async () => {
  const world = await appWorld('claude', join(base, 'claude'))
  chosen.engine = { ...world.engine, runTools: async () => ({ answer: '내일 오후 세 시예요.' }) } as Engine
  const message = '회의 몇 시로 옮겼지?'
  await appendBotTurn(world.paths, world.bot.id, { role: 'user', text: message, at: new Date().toISOString() })
  await followUp(world.channel, message)
  const events: EngramEvent[] = []
  const untap = tapBroadcast(event => { events.push(event) })
  try {
    registerIpc(world.ctx)
    await host.handlers.get('chat:send')!({}, { message, botId: world.bot.id, channel: world.channel, history: [], attachments: [] })
    await vi.waitFor(() => expect(events.some(event => event.type === 'chat:done')).toBe(true))
    const stored = (await readBotTranscript(world.paths, world.bot.id)).filter(turn => !turn.progress)
    expect(stored.map(turn => [turn.role, turn.text])).toEqual([['user', message], ['assistant', '내일 오후 세 시예요.']])
  } finally { untap() }
}))
