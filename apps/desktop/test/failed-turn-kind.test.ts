import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { readBotTranscript, type Engine, type ToolSessionResult } from 'core'

const chosen = vi.hoisted(() => ({ engine: undefined as unknown }))
vi.mock('electron', async () => (await import('./app-jobs.js')).mocks.electron())
vi.mock('../src/main/office-host.js', async original => (await import('./app-jobs.js')).mocks.office(await original()))
vi.mock('../src/main/brain-connections.js', async original => (await import('./app-jobs.js')).mocks.brain(await original()))
vi.mock('../src/main/ai-selection.js', async original => ({ ...(await original() as object), chatEngine: async () => chosen.engine }))
import { appWorld, host, scratchRoot } from './app-jobs.js'
import { fakeClock, ripe } from './helpers/fake-clock.js'
import { registerIpc } from '../src/main/ipc.js'
import { tapBroadcast } from '../src/main/engine-health.js'
import { usageLimitMessage } from '../src/main/usage-limit.js'
import { taskLimitMessage } from '../src/main/task-closing.js'
import type { EngramEvent } from '../src/shared/types.js'

let base = ''
beforeAll(async () => { base = await scratchRoot('failed-turn-kind') })
afterAll(async () => { await rm(base, { recursive: true, force: true }) })
beforeEach(() => { fakeClock(1_000) })

async function room(name: string, reply: () => ToolSessionResult) {
  const world = await appWorld('claude', join(base, name))
  await mkdir(join(host.home, 'userData'), { recursive: true })
  const calls: string[] = []
  let failing = true
  chosen.engine = { ...world.engine, runTools: async job => { calls.push(job.prompt); return failing ? reply() : { answer: '도서관은 월요일에 쉬어요.' } } } as Engine
  const events: EngramEvent[] = []
  const untap = tapBroadcast(event => { if ('channel' in event && event.channel === world.channel) events.push(event) })
  registerIpc(world.ctx)
  const send = (message: string) => host.handlers.get('chat:send')!({}, { message, botId: world.bot.id, channel: world.channel, history: [], attachments: [] })
  const stored = async () => (await readBotTranscript(world.paths, world.bot.id)).filter(turn => turn.role === 'assistant' && !turn.progress)
  const heal = (): void => { failing = false }
  return { calls, events, untap, send, stored, heal }
}

const falseLimits = [usageLimitMessage(true), taskLimitMessage(true)]

async function failsOnce(name: string, reply: () => ToolSessionResult, kind: string) {
  const one = await room(name, reply)
  try {
    await one.send('구립 도서관 휴관일 알려줘')
    await ripe(async () => (await one.stored()).length > 0)
    const rows = await one.stored()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ error: true, errorKind: kind })
    for (const line of falseLimits) expect(rows[0]!.text).not.toBe(line)
    expect(one.events.filter(event => event.type === 'chat:error')).toHaveLength(1)
    const asked = one.calls.length
    one.heal()
    await one.send('그럼 다시 알려줘')
    await ripe(async () => (await one.stored()).length > 1)
    expect(one.calls.length).toBe(asked + 1)
    expect((await one.stored()).at(-1)!.text).toBe('도서관은 월요일에 쉬어요.')
    return asked
  } finally { one.untap() }
}

it('an empty reply is asked for once more, and a second empty one is an ordinary failed row, never a limit line, and the room stays open', async () => {
  expect(await failsOnce('empty', () => ({ answer: '' }), 'crash')).toBe(2)
}, 30_000)

it('a rate limit ends as a failed row of its own kind after one more try, and the next message reaches the model at once', async () => {
  expect(await failsOnce('rate', () => ({ answer: '', error: 'API Error: 429 rate_limit_error, retry-after: 90', errorKind: 'rate' }), 'rate')).toBe(2)
}, 30_000)

it('an outage that comes back after the one more try is stored, so it is still there when the room is opened again', async () => {
  expect(await failsOnce('outage', () => ({ answer: '', error: '503 Service Unavailable', errorKind: 'outage' }), 'outage')).toBe(2)
}, 30_000)

it('a used-up plan with no time given says the limit once and guesses no lock: the next message tries the model again', async () => {
  const one = await room('quota', () => ({ answer: '', error: "You've hit your usage limit.", errorKind: 'quota' }))
  try {
    await one.send('구청 민원실 몇 시에 열어?')
    await ripe(async () => (await one.stored()).length > 0)
    expect((await one.stored())[0]!.text).toBe(usageLimitMessage(true))
    const asked = one.calls.length
    one.heal()
    await one.send('지금은 돼?')
    await ripe(async () => (await one.stored()).length > 1)
    expect(one.calls.length).toBe(asked + 1)
  } finally { one.untap() }
}, 30_000)
