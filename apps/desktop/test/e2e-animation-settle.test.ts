import { readdirSync, readFileSync } from 'node:fs'
import { expect, test, vi } from 'vitest'
import { settleAnimations } from '../e2e/navigation.js'

const RAW = /\.finished\b(?!\.catch\()/

test('no spec awaits an animation that can be cancelled without catching it: a cancelled animation rejects its finished promise', () => {
  const dir = new URL('../e2e/', import.meta.url)
  const hits = readdirSync(dir).filter(name => /\.(ts|mjs)$/.test(name)).flatMap(name => readFileSync(new URL(name, dir), 'utf8').split('\n').flatMap((line, index) => RAW.test(line) ? [`${name}:${index + 1}`] : []))
  expect(hits).toEqual([])
  expect(['one.finished)', 'one.finished.then(', 'all.map(a => a.finished)'].map(line => RAW.test(line))).toEqual([true, true, true])
  expect(['one.finished.catch(() => undefined)', 'member.finishedAt'].map(line => RAW.test(line))).toEqual([false, false])
})

test('settling counts frames until no finite animation runs, so one whose finished promise never settles cannot hold it', async () => {
  const fake = (frames: number, endTime: number) => ({ frames, playState: 'running', finished: new Promise(() => undefined), effect: { getComputedTiming: () => ({ endTime }) } })
  const fading = fake(3, 72), swapped = fake(1, 200), looping = fake(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY)
  let painted = 0
  vi.stubGlobal('requestAnimationFrame', (done: () => void) => {
    painted += 1
    for (const one of [fading, swapped]) if (--one.frames <= 0) one.playState = one === swapped ? 'idle' : 'finished'
    done()
  })
  try {
    const node = { getAnimations: () => [looping, fading, swapped] }
    await settleAnimations({ page: () => undefined, evaluate: (fn: (el: unknown) => Promise<void>) => fn(node) } as never)
  } finally { vi.unstubAllGlobals() }
  expect([fading.playState, swapped.playState, looping.playState, painted]).toEqual(['finished', 'idle', 'running', 5])
})

test('settling a page with nothing finite running waits for no frame at all', async () => {
  let painted = 0
  vi.stubGlobal('requestAnimationFrame', (done: () => void) => { painted += 1; done() })
  try {
    const looping = { playState: 'running', effect: { getComputedTiming: () => ({ endTime: Number.POSITIVE_INFINITY }) } }, done = { playState: 'finished', effect: { getComputedTiming: () => ({ endTime: 200 }) } }
    await settleAnimations({ page: () => undefined, evaluate: (fn: (el: unknown) => Promise<void>) => fn({ getAnimations: () => [looping, done] }) } as never)
  } finally { vi.unstubAllGlobals() }
  expect(painted).toBe(0)
})
