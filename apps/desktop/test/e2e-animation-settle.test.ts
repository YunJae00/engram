import { readdirSync, readFileSync } from 'node:fs'
import { expect, test, vi } from 'vitest'
import { settleAnimations } from '../e2e/navigation.js'

const RAW = /\.finished\b/

test('no spec awaits an animation\'s finished promise: a cancelled animation rejects it, and one in a turn drawn off screen under content-visibility reads finished while its promise never settles', () => {
  const dir = new URL('../e2e/', import.meta.url)
  const hits = readdirSync(dir).filter(name => /\.(ts|mjs)$/.test(name)).flatMap(name => readFileSync(new URL(name, dir), 'utf8').split('\n').flatMap((line, index) => RAW.test(line) ? [`${name}:${index + 1}`] : []))
  expect(hits).toEqual([])
  expect(['one.finished)', 'one.finished.then(', 'all.map(a => a.finished)', 'one.finished.catch(() => undefined)'].map(line => RAW.test(line))).toEqual([true, true, true, true])
  expect(['member.finishedAt', 'team.members[0]!.finishedAt!'].map(line => RAW.test(line))).toEqual([false, false])
})

test('no spec takes settled animations for a drawn thread: after a jump a turn stays undrawn for a frame with nothing animating, so jumps go through scrollThread', () => {
  const JUMP = /scrollTop = .*\n\s*await settleAnimations\(/
  const dir = new URL('../e2e/', import.meta.url)
  expect(readdirSync(dir).filter(name => name.endsWith('.ts') && JUMP.test(readFileSync(new URL(name, dir), 'utf8')))).toEqual([])
  expect(JUMP.test('await thread.evaluate(node => { node.scrollTop = 0 })\n  await settleAnimations(page)')).toBe(true)
})

test('settling counts frames until no finite animation runs and stops on the frame it ends, so one whose finished promise never settles cannot hold it and a hidden window drawing a few frames a second pays no frames after it', async () => {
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
  expect([fading.playState, swapped.playState, looping.playState, painted]).toEqual(['finished', 'idle', 'running', 3])
})

test('settling a node with nothing moving returns without waiting a frame, so a hidden window drawing a few frames a second pays nothing for each layout check', async () => {
  let painted = 0
  vi.stubGlobal('requestAnimationFrame', (done: () => void) => { painted += 1; done() })
  try {
    const looping = { playState: 'running', effect: { getComputedTiming: () => ({ endTime: Number.POSITIVE_INFINITY }) } }
    const ended = { playState: 'finished', effect: { getComputedTiming: () => ({ endTime: 220 }) } }
    await settleAnimations({ page: () => undefined, evaluate: (fn: (el: unknown) => Promise<void>) => fn({ getAnimations: () => [looping, ended] }) } as never)
  } finally { vi.unstubAllGlobals() }
  expect(painted).toBe(0)
})

test('a tiling check measures in the frame the last finite animation ends, paying no paint frames after it on every poll', async () => {
  const { expectTiled } = await import('../e2e/navigation.js')
  const box = (left: number, right: number) => ({ left, right, top: 0, bottom: 600, width: right - left, height: 600 })
  const sliding = { frames: 2, playState: 'running', effect: { getComputedTiming: () => ({ endTime: 220 }) } }
  const looping = { playState: 'running', effect: { getComputedTiming: () => ({ endTime: Number.POSITIVE_INFINITY }) } }
  const chat = { getAttribute: () => 'chat', getBoundingClientRect: () => box(0, 800) }
  const main = { children: [chat], getBoundingClientRect: () => box(0, 800), getAnimations: () => [looping, sliding] }
  let painted = 0
  vi.stubGlobal('getComputedStyle', () => ({ display: 'block', visibility: 'visible', position: 'static', minWidth: '0', minHeight: '0' }))
  vi.stubGlobal('requestAnimationFrame', (done: () => void) => {
    painted += 1
    if (--sliding.frames <= 0) sliding.playState = 'finished'
    done()
  })
  try {
    await expectTiled({ locator: () => ({ evaluate: (fn: (el: unknown) => unknown) => fn(main) }) } as never)
  } finally { vi.unstubAllGlobals() }
  expect([sliding.playState, painted]).toEqual(['finished', 2])
})

test('a steady read is two equal reads with a drawn frame between them, so a turn drawn at its real size in the next frame is not missed when nothing animates', async () => {
  const { steadily } = await import('../e2e/navigation.js')
  let painted = 0
  vi.stubGlobal('document', { getAnimations: () => [] })
  vi.stubGlobal('requestAnimationFrame', (done: () => void) => { painted += 1; done() })
  try {
    const page = { evaluate: (fn: () => unknown) => fn() }
    const read = async () => [123, painted > 0 ? 1585 : 1491]
    expect(await steadily(page as never, read)).toEqual([123, 1585])
  } finally { vi.unstubAllGlobals() }
  expect(painted).toBe(4)
})
