import { beforeEach, expect, it, vi } from 'vitest'
import { PART_WATCH_MS, stallWatch, type WatchEnd } from '../src/main/stall-watch.js'

beforeEach(() => { vi.useFakeTimers() })

const { start, silence } = PART_WATCH_MS
type Row = { name: string; responses: number[]; held?: [number, number]; ends: [WatchEnd, number] | undefined; until: number }
const rows: Row[] = [
  { name: 'no response at all ends as never started at the start window', responses: [], ends: ['never-started', start], until: start * 3 },
  { name: 'a first response at 14 s is inside the start window', responses: [14_000], ends: ['stalled', 14_000 + silence], until: 14_000 + silence },
  { name: 'a first response at 16 s, past the silence window, is not a stall', responses: [16_000], ends: undefined, until: 16_000 + silence - 1 },
  { name: 'the start window is 18 s from dispatch', responses: [], ends: undefined, until: start - 1 },
  { name: 'a first response one tick after the start window is too late', responses: [start + 1], ends: ['never-started', start], until: start * 2 },
  { name: 'silence is measured from the latest response', responses: [1_000, 10_000, 20_000], ends: ['stalled', 20_000 + silence], until: 60_000 },
  { name: 'an approval hold before any response pauses the start window', responses: [], held: [0, 40_000], ends: ['never-started', start * 3], until: start * 3 },
  { name: 'an approval hold after a response pauses the silence window', responses: [1_000], held: [2_000, 50_000], ends: ['stalled', 1_000 + silence * 4], until: 1_000 + silence * 4 },
]

const setups = [0, start - 1, start + 5_000, start * 10]
it.each(rows.flatMap(row => setups.map(setup => ({ ...row, setup }))))('$name, dispatched after $setup ms of setup', async ({ responses, held, ends, until, setup }) => {
  let ended: [WatchEnd, number] | undefined, from = Date.now()
  const holding = (): boolean => !!held && Date.now() - from >= held[0] && Date.now() - from < held[1]
  const watch = stallWatch(PART_WATCH_MS, holding, reason => { ended ??= [reason, Date.now() - from] })
  await vi.advanceTimersByTimeAsync(setup)
  expect(ended).toBeUndefined()
  from = Date.now()
  watch.dispatched()
  for (const at of responses) setTimeout(() => watch.responded(), at)
  await vi.advanceTimersByTimeAsync(until)
  expect(ended).toEqual(ends)
  watch.release()
})

it('a watch that is never dispatched never ends, whatever time passes', async () => {
  const end = vi.fn()
  const watch = stallWatch(PART_WATCH_MS, () => false, end)
  await vi.advanceTimersByTimeAsync(start * 100)
  expect(end).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
  watch.release()
})

it('a response with no dispatch signal starts the silence window, and a later dispatch signal does not reopen the start window', async () => {
  const ends: [WatchEnd, number][] = [], from = Date.now()
  const watch = stallWatch(PART_WATCH_MS, () => false, reason => { ends.push([reason, Date.now() - from]) })
  await vi.advanceTimersByTimeAsync(start * 2)
  watch.responded()
  await vi.advanceTimersByTimeAsync(silence - 1)
  watch.dispatched()
  await vi.advanceTimersByTimeAsync(1)
  expect(ends).toEqual([['stalled', start * 2 + silence]])
  watch.release()
})

it('a released watch never ends and ignores later signals', async () => {
  const end = vi.fn()
  const watch = stallWatch(PART_WATCH_MS, () => false, end)
  watch.release()
  watch.dispatched()
  watch.responded()
  await vi.advanceTimersByTimeAsync(start * 4)
  expect(end).not.toHaveBeenCalled()
})
