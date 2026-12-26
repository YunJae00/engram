import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { createTask, listTasks, readBotTranscript, ROUTINE_CARD_TTL_MS, updateTask, type DelegatedTask, type VaultPaths } from 'core'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({ ipcMain: { handle: (name: string, fn: (...args: unknown[]) => unknown) => handlers.set(name, fn) } }))
vi.mock('../src/main/flog.js', () => ({ flog: () => {} }))
import { taskRunner, type TurnOutcome } from '../src/main/task-runner.js'
import type { Ask } from '../src/main/page-actions.js'
import { friendRoom } from '../src/shared/rooms.js'
import { DELETE_CARD } from '../src/shared/task-waits.js'
import { fakeClockEach } from './helpers/fake-clock.js'

fakeClockEach()

const KILN = 'https://kiln.example/schedule'
const DAY = 24 * 60 * 60_000

async function vault(): Promise<VaultPaths> {
  const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(temporary, { recursive: true })
  const root = await mkdtemp(join(temporary, 'engram-approval-rows-'))
  const paths = { root, workspace: root, cache: join(root, '.engram'), privateDir: join(root, 'private'), inbox: join(root, 'inbox') } as unknown as VaultPaths
  await mkdir(paths.inbox, { recursive: true })
  return paths
}

function runnerOn(paths: VaultPaths, script: (ask: (words: string, url: string) => Promise<string>) => Promise<string> = ask => ask('Book the kiln slot', KILN), now?: () => number) {
  const confirm = vi.fn<Ask>(async () => 'approve')
  let last: TurnOutcome | undefined
  const runner: ReturnType<typeof taskRunner> = taskRunner({
    paths,
    send: async (request) => {
      const answer = await script((words, url) => runner.askFor(request.channel!, confirm)!({ words, url }))
      last = { answer, asked: false, unfinished: false, steps: 1 }
    },
    outcome: () => { const o = last; last = undefined; return o },
    abort: () => {},
    stop: async () => false,
    broadcast: () => {},
    remember: async () => {},
    deliver: async () => {},
    notify: () => {},
    ...(now ? { now } : {}),
  })
  handlers.clear()
  runner.register()
  return { runner, confirm }
}

const cards = async (paths: VaultPaths, room = 'bot-1') => (await readBotTranscript(paths, room, Infinity)).filter(turn => turn.card).map(turn => ({ key: turn.key, role: turn.role, text: turn.text, card: turn.card }))
const openCard = (paths: VaultPaths) => vi.waitFor(async () => {
  const task = (await listTasks(paths)).at(-1)!
  expect(task.approvals).toHaveLength(1)
  expect(await cards(paths)).toHaveLength(1)
  return task
}, { timeout: 5000 })
const row = (task: string, id: string, fate?: string) => ({ key: `card:${task}:${id}`, role: 'assistant', text: '', card: { task, id, words: 'Book the kiln slot', url: KILN, host: 'kiln.example', ...(fate ? { fate } : {}) } })

describe('an approval card is a stored row that settles where it stood', () => {
  it('stores the card as one row, keeps it open a day later, and settles it as allowed', async () => {
    const paths = await vault()
    let offset = 0
    const { runner, confirm } = runnerOn(paths, undefined, () => Date.now() + offset)
    const running = runner.chat({ engineId: '', botId: 'bot-1', channel: 'bot-bot-1', message: '가마 예약 잡아줘', history: [] })
    const task = await openCard(paths)
    const id = task.approvals[0]!.id
    expect(await cards(paths)).toEqual([row(task.id, id)])
    offset = DAY
    await new Promise(resolve => setTimeout(resolve, 1500))
    expect((await listTasks(paths)).at(-1)!.approvals.map(a => a.answer)).toEqual([undefined])
    expect(await cards(paths)).toEqual([row(task.id, id)])
    await handlers.get('tasks:decide')!({}, task.id, id, 'approve')
    await running
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(await cards(paths)).toEqual([row(task.id, id, 'approved')])
  })

  it('settles a refused card as declined and never runs the action', async () => {
    const paths = await vault()
    const { runner, confirm } = runnerOn(paths)
    const running = runner.chat({ engineId: '', botId: 'bot-1', channel: 'bot-bot-1', message: '가마 예약 잡아줘', history: [] })
    const task = await openCard(paths)
    await handlers.get('tasks:decide')!({}, task.id, task.approvals[0]!.id, 'decline')
    await running
    expect(confirm).not.toHaveBeenCalled()
    expect(await cards(paths)).toEqual([row(task.id, task.approvals[0]!.id, 'declined')])
  })

  it('expires a card raised by a friend\'s ask in the asked bot\'s own room when its line wait ends, and the ask gets nothing', async () => {
    const paths = await vault()
    const { runner } = runnerOn(paths)
    const room = friendRoom('mina')
    const said = runner.lend(room, 'bot-1', 'Mina', { words: 'Book the kiln slot', url: KILN }, 2_000, new AbortController().signal)
    const task = await vi.waitFor(async () => {
      const one = (await listTasks(paths)).find(t => t.botId === 'bot-1')!
      expect(one.approvals).toHaveLength(1)
      return one
    }, { timeout: 5000 })
    expect(task.room).toBe(room)
    expect(await said).toBe('later')
    expect(await cards(paths)).toEqual([row(task.id, task.approvals[0]!.id, 'expired')])
    expect(await cards(paths, room)).toEqual([])
  })

  it('closes the row of a card whose work was stopped before an answer', async () => {
    const paths = await vault()
    const { runner, confirm } = runnerOn(paths)
    const running = runner.chat({ engineId: '', botId: 'bot-1', channel: 'bot-bot-1', message: '가마 예약 잡아줘', history: [] })
    const task = await openCard(paths)
    await runner.stopChannel('bot-bot-1')
    await running.catch(() => undefined)
    expect(confirm).not.toHaveBeenCalled()
    expect(await cards(paths)).toEqual([row(task.id, task.approvals[0]!.id, 'closed')])
  })

  it('gives a card left open before the app started its row once', async () => {
    const paths = await vault()
    const task = await createTask(paths, '가마 예약 잡아줘', 'bot-1')
    await updateTask(paths, task.id, t => { t.state = 'waiting'; t.approvals.push({ id: 'a-kiln', words: 'Book the kiln slot', host: 'kiln.example', url: KILN, at: new Date().toISOString() }) })
    const { runner } = runnerOn(paths)
    await runner.resume()
    await vi.waitFor(async () => expect(await cards(paths)).toEqual([row(task.id, 'a-kiln')]), { timeout: 5000 })
    await runnerOn(paths).runner.resume()
    await new Promise(resolve => setTimeout(resolve, 200))
    expect(await cards(paths)).toEqual([row(task.id, 'a-kiln')])
  })

  it.each<[string, (t: DelegatedTask) => void]>([
    ['a routine', t => { t.scheduled = true }],
    ['another bot\'s request', t => { t.from = { botId: 'bot-2', job: 'job-glaze', part: 'p-1', hop: 1, root: 'job-glaze', path: ['bot-2'] } }],
  ])('expires a card raised by %s after 30 minutes unanswered, refuses the action once and never runs it', async (_kind, by) => {
    const paths = await vault()
    const start = Date.now()
    const task = await createTask(paths, '가마 예약 잡아줘', 'bot-1')
    await updateTask(paths, task.id, t => { by(t); t.state = 'waiting'; t.approvals.push({ id: 'a-kiln', words: 'Book the kiln slot', host: 'kiln.example', url: KILN, at: new Date(start).toISOString() }) })
    const asked: string[] = []
    const { runner, confirm } = runnerOn(paths, async ask => { const said = await ask('Book the kiln slot', KILN); asked.push(said); return said })
    await runner.resume()
    await vi.waitFor(async () => expect(await cards(paths)).toEqual([row(task.id, 'a-kiln')]), { timeout: 5000 })
    expect((await listTasks(paths)).find(t => t.id === task.id)!.approvals.map(a => a.answer)).toEqual([undefined])
    vi.setSystemTime(start + ROUTINE_CARD_TTL_MS)
    await vi.waitFor(async () => expect(await cards(paths)).toEqual([row(task.id, 'a-kiln', 'expired')]), { timeout: 5000 })
    const card = (await listTasks(paths)).find(t => t.id === task.id)!.approvals[0]!
    expect([card.answer, card.settled, card.ended]).toEqual(['decline', true, 'expired'])
    await vi.waitFor(() => expect(asked).toEqual(['cancel']), { timeout: 5000 })
    expect(confirm).not.toHaveBeenCalled()
  })
})

it('a delete card answered for the whole task still covers one file only: the same file asks again', async () => {
  const paths = await vault()
  const { runner, confirm } = runnerOn(paths, async ask => `${await ask('glaze-notes.md', DELETE_CARD)} ${await ask('glaze-notes.md', DELETE_CARD)}`)
  const running = runner.chat({ engineId: '', botId: 'bot-1', channel: 'bot-bot-1', message: '유약 메모 치워줘', history: [] })
  const first = await openCard(paths)
  await handlers.get('tasks:decide')!({}, first.id, first.approvals[0]!.id, 'approve-task')
  const second = await vi.waitFor(async () => {
    const task = (await listTasks(paths)).at(-1)!
    expect(task.approvals.map(card => card.answer)).toEqual(['approve-task', undefined])
    return task
  }, { timeout: 5000 })
  expect(confirm).toHaveBeenCalledTimes(1)
  await handlers.get('tasks:decide')!({}, second.id, second.approvals[1]!.id, 'decline')
  await running
  expect(confirm).toHaveBeenCalledTimes(1)
  expect((await listTasks(paths)).at(-1)!.result).toBe('approve cancel')
})
