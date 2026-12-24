import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { changeRooms, createBot, newRoom, readBotTranscript, type Engine, type ToolSessionJob } from 'core'

const chosen = vi.hoisted(() => ({ engine: undefined as unknown }))
vi.mock('electron', async () => (await import('./app-jobs.js')).mocks.electron())
vi.mock('../src/main/office-host.js', async original => (await import('./app-jobs.js')).mocks.office(await original()))
vi.mock('../src/main/brain-connections.js', async original => (await import('./app-jobs.js')).mocks.brain(await original()))
vi.mock('../src/main/ai-selection.js', async original => ({ ...(await original() as object), chatEngine: async () => chosen.engine }))
import { appWorld, host, scratchRoot } from './app-jobs.js'
import { registerIpc } from '../src/main/ipc.js'
import { tapBroadcast } from '../src/main/engine-health.js'
import { botChannel, place } from '../src/shared/place.js'
import type { EngramEvent } from '../src/shared/types.js'

let base = ''
beforeAll(async () => { base = await scratchRoot('group-floor') })
afterAll(async () => { await rm(base, { recursive: true, force: true, maxRetries: 5 }) })

it('in a group room an unnamed message goes to one member: its row opens at once, its words are not streamed, its sentence before a tool is never stored, the other member is not started while it works, and its final text is its one bubble', async () => {
  const world = await appWorld('claude', join(base, 'claude'))
  const other = await createBot(world.paths, { name: '나린' })
  const made = await changeRooms(world.paths, (rooms, bots) => { const one = newRoom([world.bot.id, other.id], bots); rooms.push(one); return one })
  if (!made.ok) throw new Error(made.reason)
  const room = made.value.id
  let release = (): void => undefined, working = (): void => undefined, others = 0
  const inTool = new Promise<void>(open => { working = open }), held = new Promise<void>(open => { release = open })
  chosen.engine = { ...world.engine, runTools: async (job: ToolSessionJob) => {
    if (job.system.startsWith('You are 나린,')) { others++; return { answer: '저는 목요일 저녁이 좋아요.' } }
    job.onToken?.('달력부터 볼게요.'); job.onReset?.('look_calendar')
    working()
    await held
    for (const piece of ['다들 ', '금요일은 ', '어려워요.']) job.onToken?.(piece)
    return { answer: '다들 금요일은 어려워요.' }
  } } as Engine
  const events: EngramEvent[] = []
  const untap = tapBroadcast(event => { events.push(event) })
  const mine = place(room, world.bot.id).channel, theirs = place(room, other.id).channel
  const drawn = (): string[] => events.flatMap(event => 'channel' in event && event.channel === mine && (event.type === 'chat:token' || event.type === 'chat:first' || event.type === 'chat:done') ? [event.type === 'chat:token' ? event.reset ? 'reset' : event.text ? 'words' : 'row' : event.type] : [])
  const rows = async (): Promise<string[]> => (await readBotTranscript(world.paths, room)).filter(turn => !turn.event).map(turn => `${turn.by?.name ?? '나'}>${turn.text}`)
  try {
    registerIpc(world.ctx)
    await host.handlers.get('chat:say')!({}, botChannel(room), '회식 언제가 좋을까?')
    await inTool
    await vi.waitFor(() => expect(events.some(event => event.type === 'bot:step' && event.channel === mine && event.line === 'said: 달력부터 볼게요.')).toBe(true), { timeout: 15_000 })
    expect(drawn()).toEqual(['row'])
    expect(await rows()).toEqual(['나>회식 언제가 좋을까?'])
    expect(others).toBe(0)
    release()
    await vi.waitFor(async () => expect((await rows()).at(-1)).toBe(`${world.bot.name}>다들 금요일은 어려워요.`), { timeout: 15_000 })
    expect(await rows()).toEqual(['나>회식 언제가 좋을까?', `${world.bot.name}>다들 금요일은 어려워요.`])
    expect(drawn()).toEqual(['row', 'chat:done'])
    expect(events.some(event => 'channel' in event && event.channel === theirs)).toBe(false)
    expect(others).toBe(0)
  } finally { release(); untap() }
}, 40_000)
