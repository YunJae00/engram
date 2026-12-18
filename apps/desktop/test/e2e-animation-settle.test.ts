import { readdirSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { settleAnimations } from '../e2e/navigation.js'

const RAW = /\.finished\b(?!\.catch\()/

test('no spec awaits an animation that can be cancelled without catching it: a cancelled animation rejects its finished promise', () => {
  const dir = new URL('../e2e/', import.meta.url)
  const hits = readdirSync(dir).filter(name => /\.(ts|mjs)$/.test(name)).flatMap(name => readFileSync(new URL(name, dir), 'utf8').split('\n').flatMap((line, index) => RAW.test(line) ? [`${name}:${index + 1}`] : []))
  expect(hits).toEqual([])
  expect(['one.finished)', 'one.finished.then(', 'all.map(a => a.finished)'].map(line => RAW.test(line))).toEqual([true, true, true])
  expect(['one.finished.catch(() => undefined)', 'member.finishedAt'].map(line => RAW.test(line))).toEqual([false, false])
})

test('settling waits out an animation that was cancelled and one that started in its place', async () => {
  const fake = (state: string, finished: Promise<unknown>) => ({ playState: state, finished, effect: { getComputedTiming: () => ({ endTime: 200 }) } })
  let next: ReturnType<typeof fake> | undefined
  const cancelled = fake('running', Promise.reject(new DOMException('The user aborted a request.', 'AbortError')).finally(() => { cancelled.playState = 'idle'; next = restarted }))
  const restarted = { ...fake('running', Promise.resolve()), get finished() { restarted.playState = 'finished'; return Promise.resolve() } }
  const looping = { playState: 'running', finished: new Promise(() => undefined), effect: { getComputedTiming: () => ({ endTime: Infinity }) } }
  let calls = 0
  const node = { getAnimations: () => { calls += 1; return [looping, ...(next ? [next] : [cancelled])] } }
  await settleAnimations({ page: () => undefined, evaluate: (fn: (el: unknown) => Promise<void>) => fn(node) } as never)
  expect([cancelled.playState, restarted.playState, calls]).toEqual(['idle', 'finished', 3])
})
