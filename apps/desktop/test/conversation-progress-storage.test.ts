import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { appendBotTurn, initVault, readBotTranscript } from 'core'
const bus = vi.hoisted(() => ({ receive: (() => {}) as (event: unknown) => void, sent: [] as unknown[] }))
vi.mock('../src/main/engine-health.js', () => ({ broadcast: (event: unknown) => { bus.sent.push(event); bus.receive(event) } }))
vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))
import { asides, turnGoals } from '../src/main/turn-state.js'
import { conversationProgress, finishProgress, progressWork, saidSoFar, shownAt } from '../src/main/conversation-progress.js'
const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })
const vault = async () => { const root = await mkdtemp(join(process.cwd(), 'tmp/progress-')); roots.push(root); return initVault(root, { git: false }) }

it('keeps interim words out of the transcript through steering and the final result', async () => {
  const paths = await vault()
  const progress = conversationProgress()
  const channel = 'bot-progress'
  await appendBotTurn(paths, 'progress', { role: 'user', text: 'Count the boxes in both rooms', at: 'start' })
  progress.observe({ type: 'chat:token', channel, text: 'The hall has nine.' })
  progress.observe({ type: 'chat:token', channel, text: '', reset: true })
  progress.observe({ type: 'chat:token', channel, text: 'Now the attic.' })
  progress.observe({ type: 'chat:token', channel, text: '', reset: true })
  await appendBotTurn(paths, 'progress', { role: 'user', text: 'Split them by size', at: 'steer' })
  progress.observe({ type: 'chat:token', channel, text: 'Fourteen boxes, five large.' })
  await appendBotTurn(paths, 'progress', { role: 'assistant', text: 'Fourteen boxes, five large.', at: 'end' })
  progress.observe({ type: 'chat:done', channel, text: 'Fourteen boxes, five large.' })
  const turns = await readBotTranscript(paths, 'progress')
  expect(turns.map(turn => turn.text)).toEqual(['Count the boxes in both rooms', 'Split them by size', 'Fourteen boxes, five large.'])
  expect(turns.filter(turn => turn.progress)).toEqual([])
})

it('normalizes a final answer before persistence after an in-flight user message', async () => {
  const paths = await vault()
  const progress = conversationProgress()
  progress.observe({ type: 'chat:token', channel: 'bot-fragment', text: 'Two checked. ' })
  await appendBotTurn(paths, 'fragment', { role: 'user', text: 'Include dates', at: 'steer' })
  const answer = finishProgress('bot-fragment', 'Two checked. The dates are confirmed.')
  await appendBotTurn(paths, 'fragment', { role: 'assistant', text: answer, at: 'end' })
  expect((await readBotTranscript(paths, 'fragment')).map(turn => turn.text)).toEqual(['Include dates', 'Two checked. The dates are confirmed.'])
  expect(finishProgress('bot-fragment', 'Two checked. A new answer.')).toBe('Two checked. A new answer.')
})

it('sends nothing that changes drawn words when a step follows them, and the answer keeps every step of its turn', async () => {
  const paths = await vault()
  const progress = conversationProgress()
  bus.sent.length = 0
  progress.observe({ type: 'bot:step', channel: 'bot-order', line: 'app_read: Fixture' })
  expect(bus.sent).toEqual([])
  progress.observe({ type: 'chat:token', channel: 'bot-order', text: 'The first item is confirmed.' })
  progress.observe({ type: 'bot:step', channel: 'bot-order', line: 'app_read: Next region' })
  expect(bus.sent).toEqual([])
  expect(progressWork('bot-order')).toEqual(['app_read: Fixture', 'app_read: Next region'])
  expect(await readBotTranscript(paths, 'order')).toEqual([])
})

it('masks secrets introduced by steering in the stored steps and final output', async () => {
  const progress = conversationProgress()
  const channel = 'bot-private'
  asides.set(channel, [{ role: 'user', text: 'My password is hunter2' }])
  try {
    progress.observe({ type: 'bot:step', channel, line: 'Checked hunter2' })
    progress.observe({ type: 'chat:token', channel, text: 'I saw hunter2.' })
    expect(JSON.stringify(progressWork(channel))).not.toContain('hunter2')
    expect(finishProgress(channel, 'I saw hunter2. Finished checking hunter2.')).not.toContain('hunter2')
  } finally { asides.delete(channel) }
})

it('keeps an in-flight capture intact for the inbox writer after steering', () => {
  const progress = conversationProgress()
  progress.observe({ type: 'chat:token', channel: 'bot-capture', text: 'I will remember it.\n<engram:capture>Keep' })
  progress.observe({ type: 'chat:token', channel: 'bot-capture', text: '', reset: true })
  expect(finishProgress('bot-capture', 'I will remember it.\n<engram:capture>Keep this note</engram:capture>'))
    .toBe('I will remember it.\n<engram:capture>Keep this note</engram:capture>')
})

it('stamps a reply with the moment its words first showed, so a message sent while it streamed sorts after it', () => {
  vi.useFakeTimers({ now: new Date('2026-05-04T09:00:00.000Z'), toFake: ['Date'] })
  try {
    const progress = conversationProgress()
    progress.observe({ type: 'chat:token', channel: 'bot-garden', text: 'The roses need water ' })
    vi.setSystemTime(new Date('2026-05-04T09:00:05.000Z'))
    progress.observe({ type: 'chat:token', channel: 'bot-garden', text: 'twice a week.' })
    expect(shownAt('bot-garden')).toBe('2026-05-04T09:00:00.000Z')
    expect(shownAt('bot-silent')).toBe('2026-05-04T09:00:05.000Z')
    progress.observe({ type: 'chat:done', channel: 'bot-garden', text: 'The roses need water twice a week.' })
    expect(shownAt('bot-garden')).toBe('2026-05-04T09:00:05.000Z')
  } finally {
    vi.useRealTimers()
  }
})

it('a group reply whose words showed before the person wrote again is stored above that message, and its delivery or a first line kept resets the shown time', async () => {
  vi.useFakeTimers({ now: new Date('2026-05-04T09:00:00.000Z'), toFake: ['Date'] })
  try {
    const paths = await vault()
    const progress = conversationProgress()
    await appendBotTurn(paths, 'room-1', { role: 'user', text: 'What should we cook tonight?', at: new Date().toISOString() })
    vi.setSystemTime(new Date('2026-05-04T09:00:01.000Z'))
    progress.observe({ type: 'chat:token', channel: 'bot-room-1-a', text: 'Pasta with tomatoes.' })
    vi.setSystemTime(new Date('2026-05-04T09:00:02.000Z'))
    await appendBotTurn(paths, 'room-1', { role: 'user', text: '@b any dessert?', at: new Date().toISOString() })
    vi.setSystemTime(new Date('2026-05-04T09:00:03.000Z'))
    await appendBotTurn(paths, 'room-1', { role: 'assistant', text: 'Pasta with tomatoes.', at: shownAt('bot-room-1-a') })
    expect((await readBotTranscript(paths, 'room-1')).map(row => row.text)).toEqual(['What should we cook tonight?', 'Pasta with tomatoes.', '@b any dessert?'])
    progress.observe({ type: 'chat:done', channel: 'bot-room-1-a', text: 'Pasta with tomatoes.', by: { id: 'a', name: 'A' } })
    expect(shownAt('bot-room-1-a')).toBe('2026-05-04T09:00:03.000Z')
    progress.observe({ type: 'chat:token', channel: 'bot-room-1-b', text: 'Checking the fridge.' })
    progress.observe({ type: 'chat:first', channel: 'bot-room-1-b', id: 'f1', key: 'first:f1', text: 'Checking the fridge.' })
    vi.setSystemTime(new Date('2026-05-04T09:00:04.000Z'))
    expect(shownAt('bot-room-1-b')).toBe('2026-05-04T09:00:04.000Z')
  } finally {
    vi.useRealTimers()
  }
})

it('keeps recorded steps masked after the turn that named the secret has ended', () => {
  const progress = conversationProgress()
  const channel = 'bot-vault'
  turnGoals.set(channel, 'The passcode is marble-552, open the locker list')
  progress.observe({ type: 'bot:step', channel, line: 'Typed marble-552' })
  turnGoals.delete(channel)
  expect(JSON.stringify(progressWork(channel))).not.toContain('marble-552')
  expect(saidSoFar(channel)).toBe('')
})
