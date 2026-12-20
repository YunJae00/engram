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

it('in a group room a member busy in a long tool holds nobody back: another member\'s reply is stored and drawn while the first still works, words never interleave, and every row stays where its words began', async () => {
  const world = await appWorld('claude', join(base, 'claude'))
  const other = await createBot(world.paths, { name: '나린' })
  const made = await changeRooms(world.paths, (rooms, bots) => { const one = newRoom([world.bot.id, other.id], bots); rooms.push(one); return one })
  if (!made.ok) throw new Error(made.reason)
  const room = made.value.id
  let release = (): void => undefined, working = (): void => undefined
  const inTool = new Promise<void>(open => { working = open }), held = new Promise<void>(open => { release = open })
  chosen.engine = { ...world.engine, runTools: async (job: ToolSessionJob) => {
    if (job.system.startsWith('You are 나린,')) {
      await inTool
      for (const piece of ['저는 ', '목요일 저녁이 ', '좋아요.']) job.onToken?.(piece)
      return { answer: '저는 목요일 저녁이 좋아요.' }
    }
    job.onToken?.('달력부터 볼게요.'); job.onReset?.('look_calendar')
    working()
    await held
    for (const piece of ['다들 ', '금요일은 ', '어려워요.']) job.onToken?.(piece)
    return { answer: '다들 금요일은 어려워요.' }
  } } as Engine
  const events: EngramEvent[] = []
  const untap = tapBroadcast(event => { events.push(event) })
  const mine = place(room, world.bot.id).channel, theirs = place(room, other.id).channel
  const words = (): string[] => events.flatMap(event => (event.type === 'chat:token' || event.type === 'chat:first') && (event.channel === mine || event.channel === theirs) && event.text ? [`${event.channel === mine ? 'A' : 'B'}:${event.type === 'chat:first' ? 'first' : 'token'}`] : [])
  const rows = async (): Promise<string[]> => (await readBotTranscript(world.paths, room)).filter(turn => !turn.event).map(turn => `${turn.by?.name ?? '나'}>${turn.text}`)
  try {
    registerIpc(world.ctx)
    await host.handlers.get('chat:say')!({}, botChannel(room), '회식 언제가 좋을까?')
    await vi.waitFor(async () => expect(await rows()).toContain('나린>저는 목요일 저녁이 좋아요.'), { timeout: 15_000 })
    expect(await rows()).toEqual(['나>회식 언제가 좋을까?', `${world.bot.name}>달력부터 볼게요.`, '나린>저는 목요일 저녁이 좋아요.'])
    const shown = words()
    expect(shown.slice(0, 2)).toEqual(['A:token', 'A:first'])
    expect(shown.slice(2).every(one => one === 'B:token')).toBe(true)
    release()
    await vi.waitFor(async () => expect((await rows()).at(-1)).toBe(`${world.bot.name}>다들 금요일은 어려워요.`), { timeout: 15_000 })
    expect(words().slice(-3)).toEqual(['A:token', 'A:token', 'A:token'])
  } finally { release(); untap() }
}, 40_000)
