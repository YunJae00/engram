import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { addBotTask, createBot, inboxFile, initVault, listTasks, loadBots, openItems, pauseKept, readRuns, updateTask, type VaultPaths } from 'core'
import { tmpVaultRoot } from '../../../packages/core/test/helpers.js'
import { runNow, standingTick, startStanding, stopStanding, STANDING_TICK_MS, type RunEnd, type ScheduledRun } from '../src/main/standing.js'
import { watchKeys } from '../src/main/task-watch.js'
import { peekFiles, type Peek } from '../src/main/watch-files.js'
import { FENCE } from '../../../packages/core/test/outside-text.js'
import { done, setup } from './task-runner-fixture.js'

async function tempPaths(): Promise<VaultPaths> {
  const dir = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(dir, { recursive: true })
  const root = await mkdtemp(join(dir, 'engram-standing-'))
  return { root, workspace: root, cache: join(root, '.engram') } as unknown as VaultPaths
}

type Stored = { bots: { id: string; tasks?: Record<string, unknown>[] }[] }
const botsFile = (paths: VaultPaths) => join(paths.cache, 'bots.json')
async function edit(paths: VaultPaths, change: (stored: Stored) => void): Promise<void> {
  const stored = JSON.parse(await readFile(botsFile(paths), 'utf8')) as Stored
  change(stored)
  await writeFile(botsFile(paths), JSON.stringify(stored, null, 2))
}
const setPaused = (paths: VaultPaths, taskId: string, paused: boolean) => edit(paths, stored => {
  for (const task of stored.bots.flatMap(bot => bot.tasks ?? [])) if (task['id'] === taskId) { if (paused) task['paused'] = true; else delete task['paused'] }
})
const kept = new Date(2026, 7, 1, 8, 0)
const runs = () => {
  const said: ScheduledRun[] = []
  return { said, runPrompt: async (run: ScheduledRun) => (said.push(run), { ok: true as const, ended: Promise.resolve<RunEnd>({ state: 'done' }) }) }
}

describe('run history', () => {
  it('a run that has to wait its turn moves the last-run time when it is queued and writes its start only when it is taken, and is not asked for twice, also not by a process that started meanwhile', async () => {
    const paths = await tempPaths()
    const bot = await createBot(paths, { name: '다온' })
    const task = await addBotTask(paths, bot.id, { name: '재고', goal: '창고 재고 세기', schedule: { days: [0, 1, 2, 3, 4, 5, 6], hour: 7, minute: 40 } }, new Date(2026, 7, 20, 9, 0))
    const gate: { take(): void; end(end: RunEnd): void } = { take: () => undefined, end: () => undefined }
    const asked: ScheduledRun[] = [], finishing: Promise<void>[] = []
    const deps = { paths, runRoutine: async () => ({ ok: true }), now: () => new Date(2026, 7, 21, 7, 41), track: (finish: Promise<void>) => finishing.push(finish), runPrompt: async (run: ScheduledRun) => { asked.push(run); return { ok: true as const, started: new Promise<void>(resolve => { gate.take = resolve }), ended: new Promise<RunEnd>(resolve => { gate.end = resolve }) } } }
    const kept = async () => (await loadBots(paths)).find(one => one.id === bot.id)!.tasks!.find(one => one.id === task.id)!
    expect(await standingTick(deps)).toEqual([task.id])
    expect(asked.map(run => run.id)).toEqual([task.id])
    expect((await kept()).lastRunAt).toBe(new Date(2026, 7, 21, 7, 41).toISOString())
    expect((await readRuns(paths)).filter(line => line.task === task.id)).toEqual([])
    expect(await standingTick(deps)).toEqual([])
    expect(asked).toHaveLength(1)
    vi.resetModules()
    const relaunched = await import('../src/main/standing.js')
    expect(await relaunched.standingTick({ ...deps, now: () => new Date(2026, 7, 21, 7, 42) })).toEqual([])
    expect(asked).toHaveLength(1)
    gate.take()
    await vi.waitFor(async () => expect((await readRuns(paths)).filter(line => line.task === task.id).map(line => line.state)).toEqual(['started']))
    gate.end({ state: 'done' })
    await Promise.all(finishing)
    expect((await readRuns(paths)).filter(line => line.task === task.id).map(line => line.state)).toEqual(['done'])
    expect(await standingTick(deps)).toEqual([])
  })

  it('a due schedule whose queued item is rebuilt after an unreadable inbox runs once: the next tick does not queue the same occurrence again', async () => {
    const ran: string[] = []
    let free = (): void => undefined
    const script: Parameters<typeof setup>[0] = async request => {
      if (request.scheduled) ran.push(request.message)
      else if (request.message === '먼저 하던 일') await new Promise<void>(open => { free = open })
      return done('네')
    }
    const first = await setup(script)
    const bot = await createBot(first.paths, { name: '다온' })
    const task = await addBotTask(first.paths, bot.id, { name: '재고', goal: '창고 재고 세기', schedule: { days: [0, 1, 2, 3, 4, 5, 6], hour: 7, minute: 40 } }, new Date(2026, 7, 20, 9, 0))
    const ticking = (tick: typeof standingTick, world: Awaited<ReturnType<typeof setup>>, minute: number) => tick({
      paths: world.paths, runRoutine: async () => ({ ok: true }), now: () => new Date(2026, 7, 21, 7, minute),
      runPrompt: async run => {
        const accepted = await world.runner.accept({ engineId: '', botId: run.room, channel: `bot-${run.room}`, message: run.goal, history: [], scheduled: true }, 'scheduled', { id: `scheduled:${run.id}` })
        return accepted.id ? { ok: true as const, started: accepted.started, ended: accepted.done.then((): RunEnd => ({ state: 'done' })) } : { ok: false as const }
      },
    })
    void first.chat('먼저 하던 일', bot.id)
    await vi.waitFor(() => expect(first.sent).toHaveLength(1))
    expect(await ticking(standingTick, first, 41)).toEqual([task.id])
    expect((await openItems(first.paths, bot.id)).map(item => `${item.kind}:${item.state}`)).toEqual(['user:claimed', 'scheduled:queued'])
    await writeFile(inboxFile(first.paths, bot.id), '{"items":[{"id":"i-1","botId')
    vi.resetModules()
    const relaunched = await import('../src/main/standing.js')
    const second = await setup(script, undefined, first.paths)
    await second.runner.resume()
    await vi.waitFor(() => expect(ran).toEqual(['창고 재고 세기']))
    await vi.waitFor(async () => expect((await openItems(second.paths, bot.id)).filter(item => item.kind === 'scheduled')).toEqual([]))
    expect(await ticking(relaunched.standingTick, second, 42)).toEqual([])
    expect(await ticking(relaunched.standingTick, second, 43)).toEqual([])
    expect((await openItems(second.paths, bot.id)).filter(item => item.kind === 'scheduled')).toEqual([])
    expect(ran).toEqual(['창고 재고 세기'])
    free()
  })

  it('a catch-up after three passed-over days writes three missed lines and one late start, in order, and the end turns that start into done', async () => {
    const paths = await tempPaths()
    const bot = await createBot(paths, { name: '라온' })
    const task = await addBotTask(paths, bot.id, { name: '밀가루', goal: '밀가루 주문량 확인', schedule: { days: [0, 1, 2, 3, 4, 5, 6], hour: 7, minute: 40 } }, new Date(2026, 7, 20, 9, 0))
    const finishing: Promise<void>[] = []
    await standingTick({ paths, runRoutine: async () => ({ ok: true }), ...runs(), now: () => new Date(2026, 7, 21, 7, 41), track: finish => finishing.push(finish) })
    await Promise.all(finishing)
    await standingTick({ paths, runRoutine: async () => ({ ok: true }), ...runs(), now: () => new Date(2026, 7, 25, 12, 0), track: finish => finishing.push(finish) })
    await Promise.all(finishing)
    const lines = (await readRuns(paths)).filter(line => line.task === task.id)
    expect(lines.map(line => [line.state, new Date(line.due!).getDate(), line.late ?? false, line.missed ?? 0])).toEqual([
      ['done', 21, false, 0], ['missed', 22, false, 0], ['missed', 23, false, 0], ['missed', 24, false, 0], ['done', 25, true, 3],
    ])
    expect(lines.every(line => line.what === '밀가루 주문량 확인' && line.bot === bot.id)).toBe(true)
  })

  it('a run the person stops ends as stopped, one that cannot reach a model as failed, and no other line changes', async () => {
    const paths = await tempPaths()
    const bot = await createBot(paths, { name: '라온' })
    await addBotTask(paths, bot.id, { name: '하나', goal: '반죽 확인', schedule: { days: [4], hour: 9, minute: 0 } }, kept)
    await addBotTask(paths, bot.id, { name: '둘', goal: '오븐 예열', schedule: { days: [4], hour: 9, minute: 0 } }, kept)
    const ends: (() => Promise<RunEnd>)[] = [async () => ({ state: 'stopped' }), async () => { throw new Error('no model') }]
    const finishing: Promise<void>[] = []
    const deps = { paths, runRoutine: async () => ({ ok: true }), runPrompt: async () => ({ ok: true as const, ended: ends.shift()!() }), now: () => new Date(2026, 7, 27, 9, 5), track: (finish: Promise<void>) => finishing.push(finish) }
    await standingTick(deps)
    await standingTick(deps)
    await Promise.all(finishing)
    expect((await readRuns(paths)).filter(line => line.state !== 'missed').map(line => [line.what, line.state])).toEqual([['반죽 확인', 'stopped'], ['오븐 예열', 'failed']])
  })

  it('an unreadable bots file writes one unread line per outage, not per tick', async () => {
    const paths = await tempPaths()
    await createBot(paths, { name: '라온' })
    const whole = await readFile(botsFile(paths), 'utf8')
    await writeFile(botsFile(paths), '{"bots": [')
    const deps = { paths, runRoutine: async () => ({ ok: true }), now: () => new Date(2026, 7, 27, 9, 5) }
    await standingTick(deps)
    await standingTick(deps)
    await writeFile(botsFile(paths), whole)
    await standingTick(deps)
    await writeFile(botsFile(paths), '{"bots": [')
    await standingTick(deps)
    expect((await readRuns(paths)).map(line => line.state)).toEqual(['unread', 'unread'])
  })
})

describe('standingTick', () => {
  it('a schedule kept in a teammate\'s room starts in that room and adds no bot; a stored room that is gone falls back to the bot that keeps it', async () => {
    const paths = await tempPaths()
    await createBot(paths, { name: '엔그램' })
    const raon = await createBot(paths, { name: '라온' })
    const count = await addBotTask(paths, raon.id, { name: '재고', goal: '목요일 재고 실사 목록 정리', schedule: { days: [4], hour: 11, minute: 0 } }, kept)
    const old = await addBotTask(paths, raon.id, { name: '반죽', goal: '반죽 숙성 시간 확인', schedule: { days: [4], hour: 11, minute: 0 } }, kept)
    await edit(paths, stored => { stored.bots[1]!.tasks![1]!['chat'] = 'bot-gone' })
    const { said, runPrompt } = runs()
    const deps = { paths, runRoutine: async () => ({ ok: true }), runPrompt, now: () => new Date(2026, 7, 27, 11, 1) }
    expect(await standingTick(deps)).toEqual([count.id, old.id])
    expect(await standingTick(deps)).toEqual([])
    expect(said.map(run => run.room)).toEqual([raon.id, raon.id])
    expect((await loadBots(paths)).map(bot => bot.name)).toEqual(['엔그램', '라온'])
    expect((await loadBots(paths))[1]!.tasks!.every(task => !('chat' in task) || task.chat === 'bot-gone')).toBe(true)
  })

  it('everything due at the same minute starts in one tick, in kept order inside a bot, and a bot whose listing is slow to read or whose start fails holds back no other bot', async () => {
    const paths = await tempPaths()
    const due = { days: [4], hour: 8, minute: 30 }
    const [slow, broken, calm] = [await createBot(paths, { name: '새벽' }), await createBot(paths, { name: '한낮' }), await createBot(paths, { name: '노을' })]
    const watched = await addBotTask(paths, slow!.id, { name: '우편함', goal: '우편함 새 편지 확인', schedule: due, watch: { tool: 'files', args: {} } }, kept)
    const failing = await addBotTask(paths, broken!.id, { name: '난로', goal: '난로 재 비우기', schedule: due }, kept)
    const quiet = [await addBotTask(paths, calm!.id, { name: '창문', goal: '창문 닫혔나 보기', schedule: due }, kept), await addBotTask(paths, calm!.id, { name: '현관', goal: '현관 등 끄기', schedule: due }, kept)]
    let listed!: (items: { key: string }[]) => void
    const listing = new Promise<{ key: string }[]>(resolve => { listed = resolve })
    const said: string[] = [], logged: unknown[] = []
    const runPrompt = async (run: ScheduledRun) => { if (run.id === failing.id) throw new Error('the room could not be read'); said.push(run.id); return { ok: true as const, ended: Promise.resolve<RunEnd>({ state: 'done' }) } }
    const ticked = standingTick({ paths, runRoutine: async () => ({ ok: true }), runPrompt, peek: () => listing, now: () => new Date(2026, 7, 27, 8, 30), log: error => logged.push(error) })
    await vi.waitFor(() => expect(said).toEqual(quiet.map(task => task.id)))
    listed([{ key: 'letter' }])
    expect(await ticked).toEqual([watched.id, ...quiet.map(task => task.id)])
    expect(logged.map(String)).toEqual(['Error: the room could not be read'])
    expect((await loadBots(paths)).flatMap(bot => bot.tasks!.map(task => !!task.lastRunAt))).toEqual([true, false, true, true])
  })

  it('a room that is busy is not started and the run stays owed; ten ticks later, idle, it starts once and is told it is late', async () => {
    const paths = await tempPaths()
    const bot = await createBot(paths, { name: '라온' })
    const task = await addBotTask(paths, bot.id, { name: '밀가루', goal: '밀가루 주문량 확인', schedule: { days: [0, 1, 2, 3, 4, 5, 6], hour: 7, minute: 40 } }, kept)
    let clock = new Date(2026, 7, 27, 7, 40), busy = true
    const said: ScheduledRun[] = []
    const deps = { paths, runRoutine: async () => ({ ok: true }), now: () => clock, runPrompt: async (run: ScheduledRun) => busy ? { ok: false as const } : (said.push(run), { ok: true as const, ended: Promise.resolve<RunEnd>({ state: 'done' }) }) }
    for (let n = 0; n < 10; n++) { expect(await standingTick(deps)).toEqual([]); clock = new Date(clock.getTime() + 60_000) }
    expect((await loadBots(paths))[0]!.tasks![0]!.lastRunAt).toBeUndefined()
    busy = false
    expect(await standingTick(deps)).toEqual([task.id])
    expect(await standingTick(deps)).toEqual([])
    expect(said).toHaveLength(1)
    expect(said[0]!.context).toContain('starts 10 min late')
  })

  it('one task whose schedule cannot be read is skipped and logged once, the tasks around it run, and its record is left as it was', async () => {
    const paths = await tempPaths()
    const bot = await createBot(paths, { name: '라온' })
    const first = await addBotTask(paths, bot.id, { name: '하나', goal: '첫 반죽', schedule: { days: [4], hour: 9, minute: 0 } }, kept)
    await addBotTask(paths, bot.id, { name: '둘', goal: '깨진 것', schedule: { days: [4], hour: 9, minute: 0 } }, kept)
    const third = await addBotTask(paths, bot.id, { name: '셋', goal: '마지막 반죽', schedule: { days: [4], hour: 9, minute: 0 } }, kept)
    await edit(paths, stored => { stored.bots[0]!.tasks![1]!['schedule'] = { days: 'mon' } })
    const bad = JSON.stringify((JSON.parse(await readFile(botsFile(paths), 'utf8')) as Stored).bots[0]!.tasks![1])
    const logged: unknown[] = []
    const deps = { paths, runRoutine: async () => ({ ok: true }), ...runs(), now: () => new Date(2026, 7, 27, 9, 5), log: (error: unknown) => logged.push(error) }
    expect(await standingTick(deps)).toEqual([first.id, third.id])
    expect(await standingTick(deps)).toEqual([])
    expect(logged).toHaveLength(1)
    expect(JSON.stringify((JSON.parse(await readFile(botsFile(paths), 'utf8')) as Stored).bots[0]!.tasks![1])).toBe(bad)
  })

  it('a bots file holding half a document starts nothing, logs once and stays as it is; mended, what was passed over runs once', async () => {
    const paths = await tempPaths()
    const bot = await createBot(paths, { name: '라온' })
    const task = await addBotTask(paths, bot.id, { name: '밀가루', goal: '밀가루 주문량 확인', schedule: { days: [0, 1, 2, 3, 4, 5, 6], hour: 7, minute: 40 } }, new Date(2026, 7, 24, 9, 0))
    const whole = await readFile(botsFile(paths), 'utf8')
    const half = whole.slice(0, Math.floor(whole.length / 2))
    await writeFile(botsFile(paths), half)
    const logged: unknown[] = []
    const { said, runPrompt } = runs()
    let clock = new Date(2026, 7, 25, 9, 0)
    const deps = { paths, runRoutine: async () => ({ ok: true }), runPrompt, now: () => clock, log: (error: unknown) => logged.push(error) }
    expect(await standingTick(deps)).toEqual([])
    clock = new Date(2026, 7, 27, 9, 0)
    expect(await standingTick(deps)).toEqual([])
    expect(logged).toHaveLength(1)
    expect(await readFile(botsFile(paths), 'utf8')).toBe(half)
    await writeFile(botsFile(paths), whole)
    expect(await standingTick(deps)).toEqual([task.id])
    expect(await standingTick(deps)).toEqual([])
    expect(said).toHaveLength(1)
    expect(said[0]!.context).toContain('2 earlier runs were passed over: 2026-08-25, 2026-08-26.')
  })

  it('a stored task with no kept time and no run is stamped and waits for its next due time', async () => {
    const paths = await tempPaths()
    const bot = await createBot(paths, { name: '라온' })
    const task = await addBotTask(paths, bot.id, { name: '재고', goal: '재고 세기', schedule: { days: [0, 1, 2, 3, 4, 5, 6], hour: 9, minute: 0 } }, kept)
    await edit(paths, stored => { delete stored.bots[0]!.tasks![0]!['since'] })
    const { said, runPrompt } = runs()
    let clock = new Date(2026, 7, 27, 9, 30)
    const deps = { paths, runRoutine: async () => ({ ok: true }), runPrompt, now: () => clock }
    expect(await standingTick(deps)).toEqual([])
    expect((await loadBots(paths))[0]!.tasks![0]!.since).toBe(new Date(clock.getTime() - 1).toISOString())
    expect(await standingTick(deps)).toEqual([])
    clock = new Date(2026, 7, 28, 9, 0)
    expect(await standingTick(deps)).toEqual([task.id])
    expect(said).toHaveLength(1)
  })

  it('a one-time reminder for yesterday evening runs today and stays kept until its run starts', async () => {
    const paths = await tempPaths()
    const bot = await createBot(paths, { name: '라온' })
    const once = await addBotTask(paths, bot.id, { name: '세탁소', goal: '세탁소 들르기 알려줘', schedule: { days: [], hour: 18, minute: 30, on: '2026-08-26' } }, kept)
    let busy = true
    const said: ScheduledRun[] = []
    const deps = { paths, runRoutine: async () => ({ ok: true }), now: () => new Date(2026, 7, 27, 10, 0), runPrompt: async (run: ScheduledRun) => busy ? { ok: false as const } : (said.push(run), { ok: true as const, ended: Promise.resolve<RunEnd>({ state: 'done' }) }) }
    expect(await standingTick(deps)).toEqual([])
    expect((await loadBots(paths))[0]!.tasks!.map(task => task.id)).toEqual([once.id])
    busy = false
    expect(await standingTick(deps)).toEqual([once.id])
    expect((await loadBots(paths))[0]!.tasks).toEqual([])
    expect(said[0]!.context).toContain('This run was due 2026-08-26 18:30')
  })

  it('starts a due saved procedure once and leaves the rest alone', async () => {
    const paths = await tempPaths()
    const bot = await createBot(paths, { name: 'Desk', purpose: 'chores' })
    const morning = new Date(2026, 7, 25, 8, 0)
    const due = await addBotTask(paths, bot.id, { name: 'Notice', goal: 'Check portal notices', routineId: 'rt-1', schedule: { days: [1, 2, 3, 4, 5], hour: 9, minute: 0 } }, morning)
    await addBotTask(paths, bot.id, { name: 'Later', goal: 'x', routineId: 'rt-2', schedule: { days: [1, 2, 3, 4, 5], hour: 15, minute: 0 } }, morning)
    await addBotTask(paths, bot.id, { name: 'Plain', goal: 'y' }, kept)
    const ran: string[] = []
    const now = () => new Date(2026, 7, 25, 9, 10)
    const deps = { paths, runRoutine: async (id: string) => (ran.push(id), { ok: true }), now }
    expect(await standingTick(deps)).toEqual([due.id])
    expect(await standingTick(deps)).toEqual([])
    expect(ran).toEqual(['rt-1'])
    expect((await loadBots(paths))[0]?.tasks?.find((t) => t.id === due.id)?.lastRunAt).toBe(now().toISOString())
  })

  it('a moment of trouble is tried again; a refusal is not', async () => {
    const paths = await tempPaths()
    const bot = await createBot(paths, { name: 'Desk', purpose: 'chores' })
    await addBotTask(paths, bot.id, { name: 'Notice', goal: 'x', routineId: 'rt-1', schedule: { days: [1, 2, 3, 4, 5], hour: 9, minute: 0 } }, kept)
    const now = () => new Date(2026, 7, 25, 9, 10)
    let calls = 0
    const busy = { paths, runRoutine: async () => (calls++, { ok: false }), now }
    await standingTick(busy)
    await standingTick(busy)
    expect(calls).toBe(2)
    const refused = { paths, runRoutine: async () => (calls++, { ok: false, blocked: true }), now }
    await standingTick(refused)
    await standingTick(refused)
    expect(calls).toBe(3)
  })

  it('a watched request with a clock runs only when its listing shows something new, in the room that keeps it', async () => {
    const paths = await tempPaths()
    const bot = await createBot(paths, { name: 'Desk', purpose: 'chores' })
    const task = await addBotTask(paths, bot.id, { name: 'Mail', goal: 'Sort new mail', schedule: { days: [0, 1, 2, 3, 4, 5, 6], hour: 0, minute: 0, every: 15 }, watch: { tool: 'outlook_mail', args: {} } }, kept)
    let listing: { key: string; id?: string }[] | null = [{ key: 'a', id: 'a' }]
    let clock = new Date(2026, 7, 25, 9, 0)
    const { said, runPrompt } = runs()
    const finishing: Promise<void>[] = []
    const deps = { paths, now: () => clock, runRoutine: async () => ({ ok: true }), peek: async () => listing, runPrompt, track: (finish: Promise<void>) => finishing.push(finish) }
    expect(await standingTick(deps)).toEqual([task.id])
    await Promise.all(finishing)
    clock = new Date(2026, 7, 25, 9, 15)
    expect(await standingTick(deps)).toEqual([])
    listing = null
    clock = new Date(2026, 7, 25, 9, 30)
    expect(await standingTick(deps)).toEqual([])
    listing = [{ key: 'b', id: 'b' }, { key: 'a', id: 'a' }, { key: 'c9f' }]
    expect(await standingTick(deps)).toEqual([task.id])
    expect(said.map(run => run.room)).toEqual([bot.id, bot.id])
    expect((await loadBots(paths))[0]?.tasks?.[0]).toMatchObject({ seen: ['b', 'a', 'c9f'] })
    expect((await loadBots(paths))[0]?.tasks?.[0]).not.toHaveProperty('chat')
  })

  it('a paused task is not run, not removed, not marked, and does not stop the next due task', async () => {
    const paths = await tempPaths()
    const bot = await createBot(paths, { name: 'Desk', purpose: 'chores' })
    const routine = await addBotTask(paths, bot.id, { name: 'Notice', goal: 'x', routineId: 'rt-paused', schedule: { days: [1, 2, 3, 4, 5], hour: 9, minute: 0 } }, kept)
    const today = await addBotTask(paths, bot.id, { name: 'Call', goal: 'Remind me to call', schedule: { days: [], hour: 9, minute: 0, on: '2026-08-25' } }, kept)
    const next = await addBotTask(paths, bot.id, { name: 'Next', goal: 'y', routineId: 'rt-next', schedule: { days: [1, 2, 3, 4, 5], hour: 9, minute: 0 } }, kept)
    for (const task of [routine, today]) await setPaused(paths, task.id, true)
    const ran: string[] = []
    const { said, runPrompt } = runs()
    const now = () => new Date(2026, 7, 25, 9, 10)
    expect(await standingTick({ paths, now, runRoutine: async (id: string) => (ran.push(id), { ok: true }), runPrompt })).toEqual([next.id])
    expect(ran).toEqual(['rt-next'])
    expect(said).toEqual([])
    const tasks = (await loadBots(paths))[0]?.tasks ?? []
    expect(tasks.map((t) => t.name)).toEqual(['Notice', 'Call', 'Next'])
    expect(tasks.find((t) => t.id === routine.id)?.lastRunAt).toBeUndefined()
  })
})

describe('a kept request paused, resumed or run now by chat', () => {
  const daily = { days: [0, 1, 2, 3, 4, 5, 6], hour: 6, minute: 15 }
  const world = async () => {
    const paths = await tempPaths()
    const bot = await createBot(paths, { name: '하린', purpose: '화분 돌보기' })
    const task = await addBotTask(paths, bot.id, { name: '물주기', goal: '베란다 화분 흙 마름 확인', schedule: daily }, new Date(2026, 2, 2, 20, 0))
    const { said, runPrompt } = runs(), finishing: Promise<void>[] = []
    const at = (day: number, hour: number, minute: number) => ({ paths, runRoutine: async () => ({ ok: false }), runPrompt, now: () => new Date(2026, 2, day, hour, minute), track: (finish: Promise<void>) => finishing.push(finish) })
    const tick = async (day: number, hour: number, minute: number) => { const started = await standingTick(at(day, hour, minute)); await Promise.all(finishing.splice(0)); return started }
    const stored = async () => (await loadBots(paths))[0]!.tasks!.find(one => one.id === task.id)!
    const lines = async () => (await readRuns(paths)).filter(line => line.task === task.id).map(line => ({ state: line.state, at: line.at, ...(line.missed ? { missed: line.missed } : {}), ...(line.late ? { late: true } : {}) }))
    return { paths, task, said, at, tick, stored, lines, finishing }
  }

  it('a paused request does not run while paused, and once resumed it owes nothing for the days it was off and runs at its next regular time', async () => {
    const { paths, task, said, tick, stored, lines } = await world()
    expect(await tick(3, 6, 16)).toEqual([task.id])
    expect(await pauseKept(paths, task.id, true, new Date(2026, 2, 3, 9, 0))).toBe(true)
    expect((await stored()).paused).toBe(true)
    for (const day of [4, 5, 6]) expect(await tick(day, 6, 16)).toEqual([])
    expect(await pauseKept(paths, task.id, false, new Date(2026, 2, 6, 13, 30))).toBe(true)
    expect((await stored()).paused).toBeUndefined()
    expect(await tick(6, 13, 31)).toEqual([])
    expect(await tick(7, 6, 16)).toEqual([task.id])
    expect(said.map(run => run.id)).toEqual([task.id, task.id])
    expect(await lines()).toEqual([{ state: 'done', at: new Date(2026, 2, 3, 6, 16).toISOString() }, { state: 'done', at: new Date(2026, 2, 7, 6, 16).toISOString() }])
    expect(await pauseKept(paths, 'task-none', true, new Date(2026, 2, 7, 7, 0))).toBe(false)
  })

  it('run now starts the request once in its own room and leaves its next regular time where it was', async () => {
    const { task, said, at, tick, stored, lines, finishing } = await world()
    expect(await tick(3, 6, 16)).toEqual([task.id])
    const before = (await stored()).lastRunAt
    expect(await runNow(at(3, 11, 5), task.id)).toBe(true)
    await Promise.all(finishing.splice(0))
    expect(said.map(run => ({ id: run.id, room: run.room, goal: run.goal }))).toEqual([1, 2].map(() => ({ id: task.id, room: said[0]!.room, goal: '베란다 화분 흙 마름 확인' })))
    expect((await stored()).lastRunAt).toBe(before)
    expect(await tick(3, 11, 6)).toEqual([])
    expect(await tick(4, 6, 16)).toEqual([task.id])
    expect(await lines()).toEqual([3, 3, 4].map((day, n) => ({ state: 'done', at: new Date(2026, 2, day, [6, 11, 6][n]!, [16, 5, 16][n]!).toISOString() })))
    expect(await runNow(at(4, 7, 0), 'task-none')).toBe(false)
  })
})

it('keeps the production minute interval, never overlaps ticks during a slow operation, and logs a tick that throws', async () => {
  const paths = await tempPaths()
  const bot = await createBot(paths, { name: 'Slow' })
  await addBotTask(paths, bot.id, { name: 'Due', goal: 'Read', routineId: 'routine', schedule: { days: [2], hour: 9, minute: 0 } }, kept)
  let release!: () => void
  const runRoutine = vi.fn(() => new Promise<{ ok: boolean }>(resolve => { release = () => resolve({ ok: true }) }))
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  try {
    startStanding({ paths, runRoutine, now: () => new Date(2026, 7, 25, 9, 10) })
    await vi.advanceTimersByTimeAsync(STANDING_TICK_MS - 1)
    expect(runRoutine).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await vi.waitFor(() => expect(runRoutine).toHaveBeenCalledOnce())
    await vi.advanceTimersByTimeAsync(2 * STANDING_TICK_MS)
    expect(runRoutine).toHaveBeenCalledOnce()
    release()
    await vi.waitFor(async () => expect((await loadBots(paths))[0]?.tasks?.[0]?.lastRunAt).toBeDefined())
    stopStanding()
    const logged: unknown[] = []
    startStanding({ paths, runRoutine, now: () => { throw new Error('clock broke') }, log: error => logged.push(error) })
    await vi.advanceTimersByTimeAsync(STANDING_TICK_MS)
    await vi.waitFor(() => expect(String(logged[0])).toContain('clock broke'))
  } finally { stopStanding(); vi.useRealTimers() }
})

describe('a watched schedule: the person sees the words they saved, the model reads what is new', () => {
  const inbox = [
    { id: 'AAMkAGI2THVSAAA=', subject: '견적서 회신 부탁드립니다', from: '박서준 <seojun@example.com>', received: '2026-08-27T08:41:00', unread: true },
    { id: 'AAMkAGI2THVSAAB=', subject: '다음 주 워크숍 장소 변경', from: '이하늘 <haneul@example.com>', received: '2026-08-27T08:55:00', unread: true },
  ]
  async function scheduledRun(paths: VaultPaths, goal: string, watch: { tool: string; args: Record<string, unknown> }, peek: Peek) {
    const bot = await createBot(paths, { name: '라온' })
    await addBotTask(paths, bot.id, { name: '확인', goal, schedule: { days: [0, 1, 2, 3, 4, 5, 6], hour: 9, minute: 0 }, watch, seen: ['before'] }, new Date(2026, 7, 27, 8, 0))
    const t = await setup(async () => done('새로 온 게 두 건 있어요.'), undefined, paths)
    const finishing: Promise<void>[] = []
    const runPrompt = async (run: ScheduledRun) => {
      const ended = t.runner.chat({ engineId: '', botId: run.room, channel: `bot-${run.room}`, message: run.goal, history: [], scheduled: true, ...(run.context ? { context: run.context } : {}) }).then((): RunEnd => ({ state: 'done' }))
      return { ok: true as const, ended }
    }
    expect(await standingTick({ paths, runRoutine: async () => ({ ok: true }), runPrompt, peek, now: () => new Date(2026, 7, 27, 9, 2), track: finish => finishing.push(finish) })).toHaveLength(1)
    await Promise.all(finishing)
    expect(t.sent).toHaveLength(1)
    const { request, extra } = t.sent[0]!
    for (const row of [request.message, ...t.delivered]) expect(row).not.toMatch(FENCE)
    expect(request.message).toBe(goal)
    return extra?.context ?? ''
  }

  it('a mail watch keeps every row free of the wrapper and hands the model each new mail\'s sender, subject and time', async () => {
    const paths = await tempPaths()
    const context = await scheduledRun(paths, '받은편지함에 새로 온 거 있으면 짧게 알려줘', { tool: 'outlook_mail', args: { folder: 'inbox' } }, async () => watchKeys(JSON.stringify({ messages: inbox })))
    expect(context).toMatch(FENCE)
    for (const mail of inbox) {
      const line = context.split('\n').find(one => one.includes(mail.id))!
      expect(line).toContain(mail.subject)
      expect(line).toContain(mail.from)
      expect(line).toContain(mail.received)
    }
  })

  it('a folder watch names each new file in the model\'s context and nowhere in the rows', async () => {
    const paths = await initVault(await tmpVaultRoot('watched-folder-rows'), { git: false })
    await mkdir(join(paths.workspace, '스캔본'), { recursive: true })
    await writeFile(join(paths.workspace, '스캔본', '임대차 계약 사본.pdf'), '')
    const context = await scheduledRun(paths, '스캔본 폴더 새 파일 정리해줘', { tool: 'files', args: { folder: '스캔본' } }, watch => peekFiles(paths, watch.args['folder']))
    expect(context).toContain('- 임대차 계약 사본.pdf')
  })

  it('every later turn of the watched run, continued, answered or after a restart, still reads each new mail\'s sender and subject', async () => {
    const paths = await tempPaths()
    const bot = await createBot(paths, { name: '하람' })
    await addBotTask(paths, bot.id, { name: '메일', goal: '거래처 메일 오면 답장 초안 잡아줘', schedule: { days: [0, 1, 2, 3, 4, 5, 6], hour: 9, minute: 0 }, watch: { tool: 'outlook_mail', args: { folder: 'inbox' } }, seen: ['before'] }, new Date(2026, 7, 27, 8, 0))
    const script = async (_request: unknown, turn: number) => turn === 1 ? { ...done('초안 하나 잡는 중이에요.', 1), unfinished: true, unfinishedReason: 'Second draft not written yet' } : turn === 2 ? { answer: '두 번째 건은 회신할까요?', asked: true, unfinished: false, steps: 1 } : done('초안 두 개 잡았어요.', 1)
    const t = await setup(script, undefined, paths)
    const finishing: Promise<void>[] = []
    const runPrompt = async (run: ScheduledRun) => ({ ok: true as const, ended: t.runner.chat({ engineId: '', botId: run.room, channel: `bot-${run.room}`, message: run.goal, history: [], scheduled: true, ...(run.context ? { context: run.context } : {}) }).then((): RunEnd => ({ state: 'done' })) })
    await standingTick({ paths, runRoutine: async () => ({ ok: true }), runPrompt, peek: async () => watchKeys(JSON.stringify({ messages: inbox })), now: () => new Date(2026, 7, 27, 9, 2), track: finish => finishing.push(finish) })
    await Promise.all(finishing)
    await t.settle('waiting')
    await t.runner.chat({ engineId: '', botId: bot.id, channel: `bot-${bot.id}`, message: '응 둘 다', history: [] })
    const [task] = await listTasks(paths)
    await updateTask(paths, task!.id, one => { one.state = 'running' })
    const reopened = await setup(async () => done('다시 이어서 마쳤어요.', 1), undefined, paths)
    await reopened.runner.resume()
    await vi.waitFor(() => expect(reopened.sent).toHaveLength(1))
    const turns = [...t.sent, ...reopened.sent]
    expect(turns).toHaveLength(4)
    for (const { request, extra } of turns) {
      expect(request.message).not.toMatch(FENCE)
      for (const mail of inbox) {
        expect(extra?.context).toContain(mail.subject)
        expect(extra?.context).toContain(mail.from)
      }
    }
  })

  it('a long or many-field item is cut to a short summary next to its key', () => {
    const [item] = watchKeys(JSON.stringify([{ id: 'k1', subject: '가'.repeat(500), from: 'a@example.com', preview: 'x '.repeat(400), nested: { deep: 1 } }]))
    expect(item!.key).toBe('k1')
    expect(item!.about!.length).toBeLessThanOrEqual(240)
    expect(item!.about).toContain('subject 가')
    expect(item!.about).not.toContain('nested')
  })

  it('every short field of an item survives whole however long the fields before it are', () => {
    const received = '2026-12-09 17:45'
    const [item] = watchKeys(JSON.stringify({ value: [{ id: 'm1', subject: '분기 예산 재검토 '.repeat(30), from: '홍길동 (재무기획) '.repeat(20), cc: 'someone@example.org; '.repeat(40), received, unread: true, preview: '본문 '.repeat(300) }] }))
    expect(item!.about!.length).toBeLessThanOrEqual(240)
    expect(item!.about).toContain(`received ${received}`)
    expect(item!.about).toContain('unread true')
    for (const name of ['subject 분기', 'from 홍길동', 'cc someone', 'preview 본문']) expect(item!.about).toContain(name)
  })
})
