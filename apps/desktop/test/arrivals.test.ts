import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, expect, it, vi } from 'vitest'
import { appendBotTurn, changeRooms, createBot, initVault, newRoom, putTurn, resultKey, type BotTurn, type DelegatedTask, type VaultPaths } from 'core'

import { updateBot } from 'core/src/bots'

const mocks = vi.hoisted(() => ({ supported: true, focused: new Set<string>(), shown: [] as { title: string; body: string }[], clicks: [] as (() => void)[], landed: undefined as (() => void) | undefined }))
vi.mock('electron', () => ({
  Notification: class {
    constructor(private readonly options: { title: string; body: string }) {}
    static isSupported() { return mocks.supported }
    on(_event: string, run: () => void) { mocks.clicks.push(run) }
    show() { mocks.shown.push(this.options); mocks.landed?.() }
  },
}))
vi.mock('../src/main/room-window.js', () => ({ roomFocused: (room: string) => mocks.focused.has(room) }))
const { arrive, hearArrivals, roomNames, setSurface, taskArrival, tells, turnArrival, untold } = await import('../src/main/arrivals.js')

const at = '2026-12-17T03:00:00.000Z'
const turn = (extra: Partial<BotTurn>): BotTurn => ({ role: 'assistant', text: '연남동 쪽 카페 두 곳 골라 놨어요.', at, ...extra })
let n = 0
const key = () => `k${++n}`

beforeEach(() => { mocks.supported = true; mocks.focused.clear(); mocks.shown.length = 0; mocks.clicks.length = 0; vi.stubEnv('ENGRAM_HIDDEN', undefined) })

it.each([
  [false, false, 'all', true], [false, false, undefined, true], [false, false, 'attention', false], [false, false, 'off', false],
  [true, false, 'all', true], [true, false, 'attention', true], [true, false, 'off', true],
  [false, true, 'all', false], [true, true, 'all', false], [true, true, 'off', false],
] as const)('a waiting card %s, focused %s, level %s: notifies %s', (waits, focused, level, expected) => {
  expect(tells({ room: 'r', key: 'k', body: 'b', ...waits ? { waits: true } : {} }, { title: '보람', level }, focused)).toBe(expected)
})

it('a room nobody can name notifies nothing', () => {
  expect(tells({ room: 'gone', key: 'k', body: 'b', waits: true }, undefined, false)).toBe(false)
})

it('every row that counts as unread arrives; the first line of a turn, steps, failures and the person\'s own words do not', () => {
  expect(turnArrival('bot-1', turn({ id: 't1' }))).toEqual({ room: 'bot-1', key: 'bot-1:t1', body: '연남동 쪽 카페 두 곳 골라 놨어요.' })
  expect(turnArrival('bot-1', turn({ id: 't2', key: 'first:t2' }))).toBeUndefined()
  expect(turnArrival('bot-1', turn({ progress: true }))).toBeUndefined()
  expect(turnArrival('bot-1', turn({ error: true }))).toBeUndefined()
  expect(turnArrival('bot-1', turn({ text: '  ' }))).toBeUndefined()
  expect(turnArrival('bot-1', turn({ role: 'user', text: '주말에 갈 만한 데 있어?' }))).toBeUndefined()
  expect(turnArrival('bot-1', turn({ id: 't3', key: 'result:j1', text: '## 정리\n\n**두 곳**이에요.' }))?.body).toBe('정리')
  expect(turnArrival('bot-1', turn({ id: 't4', options: ['오전', '오후'] }))?.waits).toBe(true)
  expect(turnArrival('group-g1', turn({ id: 't5', by: { id: 'bot-2', name: '하늘' } }))).toEqual({ room: 'group-g1', key: 'group-g1:t5', body: '하늘: 연남동 쪽 카페 두 곳 골라 놨어요.', by: 'bot-2' })
})

it('an approval a job waits on arrives as a waiting card in its bot\'s room, once per approval', () => {
  const job = (approvals: DelegatedTask['approvals'], state = 'waiting') => ({ id: 'j9', botId: 'bot-3', state, approvals }) as unknown as DelegatedTask
  const open = { id: 'a1', words: '예약 버튼 누르기', host: 'book.example', url: 'https://book.example', at }
  expect(taskArrival(job([open]))).toEqual({ room: 'bot-3', key: 'approval:j9:a1', body: '예약 버튼 누르기', waits: true })
  expect(taskArrival(job([{ ...open, answer: 'approve' }]))).toBeUndefined()
  expect(taskArrival(job([open], 'running'))).toBeUndefined()
  expect(taskArrival(job([], 'done'))).toBeUndefined()
})

it('one notification per row key, titled by who, and a click opens that room', async () => {
  const surface = vi.fn()
  setSurface(surface)
  hearArrivals(async room => room === 'bot-4' ? { title: '보람' } : undefined)
  const once = key()
  await arrive({ room: 'bot-4', key: once, body: '다 찾았어요.' })
  await arrive({ room: 'bot-4', key: once, body: '다 찾았어요.' })
  await arrive({ room: 'bot-unknown', key: key(), body: '누구?' })
  expect(mocks.shown).toEqual([{ title: '보람', body: '다 찾았어요.' }])
  expect(surface).not.toHaveBeenCalled()
  mocks.clicks[0]!()
  expect(surface).toHaveBeenCalledExactlyOnceWith('bot-4')
})

it.each(['focused', 'hidden', 'unsupported'])('nothing shows when the room is %s', async condition => {
  hearArrivals(async () => ({ title: '보람' }))
  if (condition === 'focused') mocks.focused.add('bot-5')
  if (condition === 'hidden') vi.stubEnv('ENGRAM_HIDDEN', '1')
  if (condition === 'unsupported') mocks.supported = false
  await arrive({ room: 'bot-5', key: key(), body: '확인해 주세요.', waits: true })
  expect(mocks.shown).toEqual([])
})

async function vault(): Promise<VaultPaths> {
  const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(temporary, { recursive: true })
  return initVault(await mkdtemp(join(temporary, 'engram-arrivals-')), { git: false })
}

it('names a room from stored data: a bot by its name and level, a group by its name and the speaker\'s level, a friend\'s bot by its name', async () => {
  const paths = await vault()
  const quiet = await updateBot(paths, (await createBot(paths, { name: '서리' })).id, { notify: 'off' })
  const loud = await createBot(paths, { name: '단비' })
  const made = await changeRooms(paths, (rooms, bots) => { const one = newRoom([quiet.id, loud.id], bots); rooms.push(one); return one })
  if (!made.ok) throw new Error(made.reason)
  const group = made.value
  const names = roomNames(paths, async () => [{ room: 'friend-yu:bot-9', name: '유하' }])
  expect(await names(quiet.id)).toEqual({ title: '서리', level: 'off' })
  expect(await names(loud.id)).toEqual({ title: '단비', level: undefined })
  expect(await names(group.id, quiet.id)).toEqual({ title: group.name, level: 'off' })
  expect(await names(group.id, loud.id)).toEqual({ title: group.name, level: undefined })
  expect(await names('friend-yu:bot-9')).toEqual({ title: '유하' })
  expect(await names('bot-gone')).toBeUndefined()
})

it('a row stored in a room the person is not looking at raises one notification; the same row stored again does not', async () => {
  const paths = await vault()
  const bot = await createBot(paths, { name: '모래' })
  hearArrivals(roomNames(paths, async () => []))
  const landed = new Promise<void>(done => { mocks.landed = done })
  const row = { role: 'assistant' as const, text: '오늘 환율은 1,385원이에요.', at, key: 'result:fx' }
  await appendBotTurn(paths, bot.id, row)
  await appendBotTurn(paths, bot.id, row)
  await landed
  expect(mocks.shown).toEqual([{ title: '모래', body: '오늘 환율은 1,385원이에요.' }])
})

it('a job\'s result row written again in place raises one notification more, with the new words, and none for the same words stored twice', async () => {
  const paths = await vault()
  const bot = await createBot(paths, { name: '여울' })
  hearArrivals(roomNames(paths, async () => []))
  const before = mocks.shown.length
  const row = (text: string): BotTurn => ({ role: 'assistant', text, at, key: resultKey('t-moving') })
  let landed = new Promise<void>(done => { mocks.landed = done })
  await putTurn(paths, bot.id, row('이삿짐 견적은 한 곳만 왔어요.'), () => true, true)
  await landed
  landed = new Promise<void>(done => { mocks.landed = done })
  untold(turnArrival(bot.id, row('이삿짐 견적 세 곳이 다 왔어요.')))
  expect((await putTurn(paths, bot.id, row('이삿짐 견적 세 곳이 다 왔어요.'), () => true, true)).replaced?.text).toBe('이삿짐 견적은 한 곳만 왔어요.')
  await landed
  await putTurn(paths, bot.id, row('이삿짐 견적 세 곳이 다 왔어요.'), () => true, true)
  await new Promise(done => setImmediate(done))
  expect(mocks.shown.slice(before)).toEqual([{ title: '여울', body: '이삿짐 견적은 한 곳만 왔어요.' }, { title: '여울', body: '이삿짐 견적 세 곳이 다 왔어요.' }])
})
