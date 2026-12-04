import { beforeEach, expect, it, vi } from 'vitest'
import type { MemberState } from 'core'

const fake = vi.hoisted(() => ({
  reads: [] as { resolve(tasks: unknown): void; reject(error: Error): void }[],
  emit: (() => undefined) as (event: { type: string }) => void,
}))
vi.mock('../src/renderer/src/api.js', () => ({
  api: {
    tasksList: () => new Promise((resolve, reject) => { fake.reads.push({ resolve, reject }) }),
    onEvent: (handler: (event: { type: string }) => void) => { fake.emit = handler; return () => undefined },
  },
}))
vi.mock('react', async (actual) => ({ ...(await actual<typeof import('react')>()), useSyncExternalStore: (subscribe: unknown, snapshot: unknown) => ({ subscribe, snapshot }) }))

type Live = { subscribe(listener: () => void): () => void; snapshot(): { members: { id: string; state: string }[] } | undefined }
let watch: (botId: string) => Live

const tasks = (state: MemberState = 'working') => [
  { id: 't-north', botId: 'north', state: 'running', goal: '자료 모아줘', team: { members: [{ id: 'w1', parentId: null, role: '조사', state }] } },
  { id: 't-south', botId: 'south', state: 'running', goal: '표 만들어줘', team: { members: [{ id: 'w2', parentId: null, role: '정리', state: 'working' }] } },
]
const flush = () => new Promise(resolve => setTimeout(resolve, 0))
const answer = async (index: number, value: unknown) => { fake.reads[index]!.resolve(value); await flush() }

beforeEach(async () => {
  fake.reads = []
  vi.resetModules()
  const { useTeam } = await import('../src/renderer/src/lib/teamLive.js')
  watch = botId => useTeam(botId) as unknown as Live
})

it('reads the task list once however many rooms watch it', async () => {
  const told = vi.fn()
  watch('north').subscribe(told)
  watch('south').subscribe(vi.fn())
  expect(fake.reads).toHaveLength(1)
  await answer(0, tasks())
  expect(watch('north').snapshot()?.members[0]?.id).toBe('w1')
  expect(told).toHaveBeenCalledOnce()
  watch('north').subscribe(vi.fn())
  expect(fake.reads).toHaveLength(1)
})

it('folds many change events during a read into one more read', async () => {
  watch('north').subscribe(vi.fn())
  for (let n = 0; n < 4; n++) fake.emit({ type: 'tasks:changed' })
  expect(fake.reads).toHaveLength(1)
  await answer(0, tasks())
  expect(fake.reads).toHaveLength(2)
  await answer(1, tasks('done'))
  expect(fake.reads).toHaveLength(2)
  expect(watch('north').snapshot()?.members[0]?.state).toBe('done')
})

it('keeps showing the last team when a read fails, and reads again on the next event', async () => {
  const told = vi.fn()
  watch('north').subscribe(told)
  await answer(0, tasks())
  const shown = watch('north').snapshot()
  fake.emit({ type: 'tasks:changed' })
  fake.reads[1]!.reject(new Error('offline'))
  await flush()
  expect(watch('north').snapshot()).toBe(shown)
  expect(told).toHaveBeenCalledOnce()
  fake.emit({ type: 'vault:ready' })
  expect(fake.reads).toHaveLength(3)
})

it('tells watchers only when a team really changed, and keeps the others as they were', async () => {
  const told = vi.fn()
  watch('north').subscribe(told)
  await answer(0, tasks())
  const [north, south] = [watch('north').snapshot(), watch('south').snapshot()]
  fake.emit({ type: 'tasks:changed' })
  await answer(1, tasks())
  expect(watch('north').snapshot()).toBe(north)
  expect(told).toHaveBeenCalledOnce()
  fake.emit({ type: 'tasks:changed' })
  await answer(2, tasks('reviewing'))
  expect(watch('north').snapshot()).not.toBe(north)
  expect(watch('south').snapshot()).toBe(south)
  expect(told).toHaveBeenCalledTimes(2)
})

it('keeps a finished team with its final states', async () => {
  watch('north').subscribe(vi.fn())
  await answer(0, tasks())
  fake.emit({ type: 'tasks:changed' })
  await answer(1, [{ ...tasks()[0], state: 'done', team: { members: [{ id: 'w1', parentId: null, role: '조사', state: 'done' }] } }, tasks()[1]])
  expect(watch('north').snapshot()?.members).toMatchObject([{ id: 'w1', state: 'done' }])
  expect(watch('south').snapshot()).toBeDefined()
})

it('tries again for the next watcher after the first read failed', async () => {
  watch('north').subscribe(vi.fn())
  fake.reads[0]!.reject(new Error('offline'))
  await flush()
  watch('south').subscribe(vi.fn())
  expect(fake.reads).toHaveLength(2)
})
