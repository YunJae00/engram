import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { AuthError, readBotTranscript, type Engine, type ToolSessionJob } from 'core'

const chosen = vi.hoisted(() => ({ engine: undefined as unknown }))
vi.mock('electron', async () => (await import('./app-jobs.js')).mocks.electron())
vi.mock('../src/main/office-host.js', async original => (await import('./app-jobs.js')).mocks.office(await original()))
vi.mock('../src/main/brain-connections.js', async original => (await import('./app-jobs.js')).mocks.brain(await original()))
vi.mock('../src/main/ai-selection.js', async original => ({ ...(await original() as object), chatEngine: async () => chosen.engine }))
import { appWorld, host, scratchRoot } from './app-jobs.js'
import { registerIpc } from '../src/main/ipc.js'
import { engineHealthOf, tapBroadcast } from '../src/main/engine-health.js'
import { signInMessage } from '../src/main/usage-limit.js'
import type { EngramEvent } from '../src/shared/types.js'

let base = ''
beforeAll(async () => { base = await scratchRoot('signed-out-turn') })
afterAll(async () => { await rm(base, { recursive: true, force: true }) })

it.each([
  ['claude', '옥상 텃밭 상추 언제 심으면 좋아?', true, async () => ({ answer: '', error: 'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has been revoked."}}', errorKind: 'auth' as const })],
  ['codex', 'When should I plant lettuce on the roof?', false, async () => { throw new AuthError('unexpected status 401 Unauthorized: not logged in') }],
] as const)('%s: a turn refused for sign-in makes one call, says the signed-out line as a plain reply, and hands the words back to be sent again', async (id, ask, korean, refuse) => {
  const world = await appWorld(id, join(base, id))
  await mkdir(join(host.home, 'userData'), { recursive: true })
  const calls: ToolSessionJob[] = []
  chosen.engine = { ...world.engine, runTools: async (job: ToolSessionJob) => { calls.push(job); return refuse() } } as Engine
  const events: EngramEvent[] = []
  const untap = tapBroadcast(event => { if ('channel' in event && event.channel === world.channel) events.push(event) })
  try {
    registerIpc(world.ctx)
    await host.handlers.get('chat:send')!({}, { message: ask, botId: world.bot.id, channel: world.channel, history: [], attachments: [] })
    await vi.waitFor(() => expect(events.some(event => event.type === 'chat:done')).toBe(true))
    const line = signInMessage(korean)
    expect(calls).toHaveLength(1)
    expect(events.filter(event => event.type === 'chat:error')).toEqual([])
    expect(events.filter(event => event.type === 'chat:done')).toEqual([{ type: 'chat:done', channel: world.channel, text: line, resend: true }])
    const stored = (await readBotTranscript(world.paths, world.bot.id)).filter(turn => !turn.progress)
    expect(stored.map(turn => [turn.role, turn.text, !!turn.error])).toEqual([['user', ask, false], ['assistant', line, false]])
    await vi.waitFor(() => expect(engineHealthOf(id)).toEqual({ healthy: false, reason: 'auth' }))
  } finally { untap() }
})
