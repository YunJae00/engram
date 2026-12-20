import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { listTasks, readBotTranscript, readNotices, type Engine, type ToolSessionJob } from 'core'

const chosen = vi.hoisted(() => ({ engine: undefined as unknown, standing: undefined as undefined | { runPrompt(run: { room: string; name: string; goal: string }): Promise<unknown> } }))
vi.mock('electron', async () => (await import('./app-jobs.js')).mocks.electron())
vi.mock('../src/main/office-host.js', async original => (await import('./app-jobs.js')).mocks.office(await original()))
vi.mock('../src/main/brain-connections.js', async original => (await import('./app-jobs.js')).mocks.brain(await original()))
vi.mock('../src/main/standing.js', async original => ({ ...(await original() as object), startStanding: (deps: typeof chosen.standing) => { chosen.standing = deps } }))
vi.mock('../src/main/ai-selection.js', async original => ({ ...(await original() as object), chatEngine: async () => chosen.engine }))
import { appWorld, host, scratchRoot } from './app-jobs.js'
import { registerIpc } from '../src/main/ipc.js'
import { tapBroadcast } from '../src/main/engine-health.js'
import type { EngramEvent } from '../src/shared/types.js'

let base = ''
beforeAll(async () => { base = await scratchRoot('scheduled-file-turn') })
afterAll(async () => { await rm(base, { recursive: true, force: true }) })

it('a scheduled run that makes a file and writes no words shows its ask and the file card in the room, like the task it ends', async () => {
  const world = await appWorld('claude', join(base, 'claude'))
  await mkdir(join(host.home, 'userData'), { recursive: true })
  let handed = false
  chosen.engine = { ...world.engine, runTools: async (job: ToolSessionJob) => {
    const build = handed ? undefined : job.tools.find(tool => tool.name === 'build')
    if (build) { handed = true; await build.run({ what: '화분 물주기 표' }) }
    else await job.tools.find(tool => tool.name === 'file_create_copy')?.run({ name: '물주기.txt', content: '몬스테라 월요일\n스투키 격주' })
    return { answer: '' }
  } } as Engine
  const events: EngramEvent[] = []
  const untap = tapBroadcast(event => { events.push(event) })
  try {
    registerIpc(world.ctx)
    await host.handlers.get('chat:send')!({}, { message: '매주 화분 물주기 표 만들어줘', botId: world.bot.id, channel: world.channel, history: [], attachments: [], scheduled: true })
    await vi.waitFor(() => expect(events.some(event => event.type === 'chat:done')).toBe(true), { timeout: 15_000 })
    const stored = (await readBotTranscript(world.paths, world.bot.id)).filter(turn => !turn.progress)
    expect(stored.map(turn => [turn.role, turn.files?.map(card => card.name)])).toEqual([['user', undefined], ['assistant', ['물주기.txt']]])
    expect(stored[1]?.text).toContain('[물주기.txt](engram-artifact:')
    expect(events.some(event => event.type === 'bot:quiet')).toBe(false)
    expect((await listTasks(world.paths)).at(-1)?.result).toContain('물주기.txt')
  } finally { untap() }
}, 30_000)

it('a scheduled run that made a file and wrote no words keeps its notice, named after the file', async () => {
  const world = await appWorld('claude', join(base, 'notice'))
  await mkdir(join(host.home, 'userData'), { recursive: true })
  let handed = false
  chosen.engine = { ...world.engine, runTools: async (job: ToolSessionJob) => {
    const build = handed ? undefined : job.tools.find(tool => tool.name === 'build')
    if (build) { handed = true; await build.run({ what: '주간 장보기 목록' }) }
    else await job.tools.find(tool => tool.name === 'file_create_copy')?.run({ name: '장보기.txt', content: '우유\n달걀' })
    return { answer: '' }
  } } as Engine
  registerIpc(world.ctx)
  await chosen.standing!.runPrompt({ room: world.bot.id, name: '장보기', goal: '매주 장보기 목록 만들어줘' })
  await vi.waitFor(async () => expect((await readNotices(world.paths)).find(item => item.kind === 'scheduled')).toMatchObject({ running: false, read: false, text: expect.stringContaining('장보기.txt') }), { timeout: 20_000 })
}, 30_000)

it('a scheduled run shows an app-created link returned by its tool', async () => {
  const world = await appWorld('claude', join(base, 'linked'))
  await mkdir(join(host.home, 'userData'), { recursive: true })
  const { FRIEND_LINK } = await import('core')
  const link = `${FRIEND_LINK}Qm9va2NsdWI-x7.Rz2`
  let made = ''
  chosen.engine = { ...world.engine, runTools: async (job: ToolSessionJob) => {
    made = String(await job.tools.find(tool => tool.name === 'search_chats')?.run({ query: link }))
    return { answer: '' }
  } } as Engine
  const events: EngramEvent[] = []
  const untap = tapBroadcast(event => { events.push(event) })
  try {
    registerIpc(world.ctx)
    await host.handlers.get('chat:send')!({}, { message: '매일 아침 독서모임 초대 상황 확인해줘', botId: world.bot.id, channel: world.channel, history: [], attachments: [], scheduled: true })
    await vi.waitFor(() => expect(events.some(event => event.type === 'bot:working' && !event.working)).toBe(true), { timeout: 15_000 })
    expect(made).toContain(link)
    expect((await readBotTranscript(world.paths, world.bot.id)).filter(turn => !turn.progress).map(turn => turn.text)).toEqual(['매일 아침 독서모임 초대 상황 확인해줘', link])
  } finally { untap() }
}, 30_000)
