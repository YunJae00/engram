import { expect, it, vi } from 'vitest'
import { laneReads } from '../src/main/lane-reads.js'

type Tab = { name: string; close: ReturnType<typeof vi.fn> }
const abortable = <T>(work: Promise<T>, signal?: AbortSignal): Promise<T> => signal ? Promise.race([work, new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new Error('canceled')), { once: true }))]) : work

function setup() {
  const shown: Tab = { name: 'shown', close: vi.fn(async () => undefined) }
  let made = 0
  const background: Tab[] = []
  const read = laneReads<Tab>(3, async () => shown, async () => { const tab = { name: `back-${++made}`, close: vi.fn(async () => undefined) }; background.push(tab); return tab }, abortable)
  return { shown, background, read }
}

it('reads three pages of one lane at once: the first on the shown tab, the others on background tabs closed after', async () => {
  const { shown, background, read } = setup()
  const gates: (() => void)[] = [], used: string[] = []
  const reading = (url: string) => read('bot-ferry', undefined, async (tab, visible) => {
    const page = await tab()
    used.push(`${url}@${page.name}:${visible}`)
    await new Promise<void>(go => gates.push(go))
    return `${url} read on ${page.name}`
  })
  const runs = ['https://ferry.example/a', 'https://ferry.example/b', 'https://ferry.example/c', 'https://ferry.example/d'].map(reading)
  for (let i = 0; i < 5; i++) await Promise.resolve()
  expect(used).toEqual(['https://ferry.example/a@shown:true', 'https://ferry.example/b@back-1:false', 'https://ferry.example/c@back-2:false'])
  gates[1]!()
  for (let i = 0; i < 5; i++) await Promise.resolve()
  expect(used[3]).toBe('https://ferry.example/d@back-3:false')
  for (const go of gates.slice(2)) go()
  gates[0]!()
  expect(await Promise.all(runs)).toEqual(['https://ferry.example/a read on shown', 'https://ferry.example/b read on back-1', 'https://ferry.example/c read on back-2', 'https://ferry.example/d read on back-3'])
  expect(background.every(tab => tab.close.mock.calls.length === 1)).toBe(true)
  expect(shown.close).not.toHaveBeenCalled()
})

it('gives the shown tab back to the next read once it is free, and keeps lanes apart', async () => {
  const { read } = setup()
  let release!: () => void
  const first = read('bot-a', undefined, async (_, visible) => { await new Promise<void>(go => { release = go }); return visible })
  expect(await read('bot-b', undefined, async (_, visible) => visible)).toBe(true)
  expect(await read('bot-a', undefined, async (_, visible) => visible)).toBe(false)
  release()
  expect(await first).toBe(true)
  expect(await read('bot-a', undefined, async (_, visible) => visible)).toBe(true)
})

it('a read waiting for a slot that is stopped never runs and does not hold the slot', async () => {
  const { read } = setup()
  const gates: (() => void)[] = []
  const held = [0, 1, 2].map(() => read('bot-c', undefined, () => new Promise<void>(go => gates.push(go))))
  const stop = new AbortController(), ran = vi.fn()
  const waiting = read('bot-c', stop.signal, async () => { ran() })
  stop.abort()
  await expect(waiting).rejects.toThrow('canceled')
  for (const go of gates) go()
  await Promise.all(held)
  expect(ran).not.toHaveBeenCalled()
  expect(await read('bot-c', undefined, async (_, visible) => visible)).toBe(true)
})

it('a read stopped while its background tab is still opening closes that tab once it opens and frees the slot', async () => {
  const shown: Tab = { name: 'shown', close: vi.fn(async () => undefined) }
  const late: Tab = { name: 'harbor-late', close: vi.fn(async () => undefined) }
  let opens!: (tab: Tab) => void
  const read = laneReads<Tab>(2, async () => shown, () => new Promise<Tab>(go => { opens = go }), abortable)
  let release!: () => void
  const first = read('bot-harbor', undefined, () => new Promise<void>(go => { release = go }))
  const stop = new AbortController()
  const second = read('bot-harbor', stop.signal, async tab => abortable(tab(), stop.signal))
  for (let i = 0; i < 5; i++) await Promise.resolve()
  stop.abort()
  await expect(second).rejects.toThrow('canceled')
  expect(late.close).not.toHaveBeenCalled()
  opens(late)
  for (let i = 0; i < 5; i++) await Promise.resolve()
  expect(late.close).toHaveBeenCalledTimes(1)
  expect(await read('bot-harbor', undefined, async (_, visible) => visible)).toBe(false)
  release()
  await first
  expect(shown.close).not.toHaveBeenCalled()
})
