import { expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ app: { isPackaged: true }, ipcMain: { handle: () => undefined }, systemPreferences: {} }))
vi.mock('../src/main/desktop-host.js', () => ({ DesktopHost: class {} }))
import { listeningSession } from '../src/main/speech.js'
import { fakeClockEach } from './helpers/fake-clock.js'

fakeClockEach()

const world = (working = () => false) => {
  const asked: (string | null)[] = [], told: (string | null)[] = []
  const session = listeningSession(async room => { asked.push(room) }, now => { told.push(now ? `${now.room}${now.pill ? ' pill' : ''}` : null) }, working)
  return { asked, told, session }
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

it('a room session ends by itself 1.2 s after a final with nothing new heard, with no window or renderer attached', async () => {
  const { asked, told, session } = world()
  await session.change({ room: 'a', pill: false }, true)
  session.heard('a', false)
  await pass(5000)
  session.heard('a', true)
  await pass(1199)
  session.heard('a', false)
  await pass(3000)
  expect(asked).toEqual(['a'])
  session.heard('a', true)
  await pass(1199)
  expect(asked).toEqual(['a'])
  await pass(1)
  expect(asked).toEqual(['a', null])
  expect(told).toEqual(['a', null])
  expect(session.now()).toBeNull()
})

it('a room session ends at 30 s however much is heard, and words heard for another room change nothing', async () => {
  const { asked, session } = world()
  await session.change({ room: 'a', pill: false }, true)
  session.heard('b', true)
  await pass(20_000)
  session.heard('a', false)
  await pass(9999)
  expect(asked).toEqual(['a'])
  await pass(1)
  expect(asked).toEqual(['a', null])
})

it('a stop ends the session at once and leaves no timer that would stop a later one', async () => {
  const { asked, session } = world()
  await session.change({ room: 'a', pill: false }, true)
  session.heard('a', true)
  await session.change(null, false)
  await session.change({ room: 'b', pill: false }, true)
  await pass(1500)
  expect(asked).toEqual(['a', null, 'b'])
  await pass(28_500)
  expect(asked).toEqual(['a', null, 'b', null])
})

it('the pill session stays on after a final, and goes off after 30 s with nothing heard and nothing running', async () => {
  let running = false
  const { asked, told, session } = world(() => running)
  await session.change({ room: 'p', pill: true }, true)
  session.heard('p', true)
  await pass(20_000)
  session.heard('p', false)
  await pass(29_999)
  expect(asked).toEqual(['p'])
  running = true
  await pass(45_000)
  expect(asked).toEqual(['p'])
  running = false
  await pass(30_000)
  expect(asked).toEqual(['p', null])
  expect(told).toEqual(['p pill', null])
})

it('a start still on its way when a newer one is asked is not the session, and each ask is told once', async () => {
  const open: (() => void)[] = [], told: (string | null)[] = []
  const session = listeningSession(room => room === 'slow' ? new Promise<void>(resolve => open.push(resolve)) : Promise.resolve(), now => told.push(now?.room ?? null), () => false)
  const slow = session.change({ room: 'slow', pill: false }, true)
  await session.change({ room: 'next', pill: true }, true)
  open[0]!()
  await slow
  expect(session.now()).toEqual({ room: 'next', pill: true })
  expect(told).toEqual(['next', 'slow'])
})
