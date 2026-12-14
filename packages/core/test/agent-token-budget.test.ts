import { beforeEach, expect, it } from 'vitest'
import { ANSWER_NOW, runToolSession } from '../src/agent-session.js'
import type { Engine, EngineCwd, ToolSessionJob } from '../src/engine/types.js'
import { TASK_TOKEN_BUDGET } from '../src/delegated-tasks.js'
import { fakeClock } from '../../../apps/desktop/test/helpers/fake-clock.js'

beforeEach(() => { fakeClock() })

it('uses the shared 300,000-token default and describes the exhausted allowance', async () => {
  expect(TASK_TOKEN_BUDGET).toBe(300_000)
  const engine = { runTools: (job: ToolSessionJob) => {
    job.onUsage?.(TASK_TOKEN_BUDGET - 1)
    expect(job.signal?.aborted).toBe(false)
    job.onUsage?.(1)
    return new Promise(() => {})
  } } as unknown as Engine
  const result = await runToolSession({ engine, workdir: 'tmp' as EngineCwd, tools: [] }, 'Work')
  expect(result.budgetExhausted).toBe(true)
  expect(result.tokensUsed).toBe(TASK_TOKEN_BUDGET)
  expect(result.incomplete).toContain('300,000 new tokens available for this turn')
})

it('stops at reported token usage even when the engine ignores cancellation', async () => {
  const engine = { runTools: (job: ToolSessionJob) => {
    job.onUsage?.(40)
    expect(job.signal?.aborted).toBe(false)
    job.onUsage?.(60)
    return new Promise(() => {})
  } } as unknown as Engine
  const result = await runToolSession({ engine, workdir: 'tmp' as EngineCwd, tools: [] }, 'Work', { tokenBudget: 100 })
  expect(result.budgetExhausted).toBe(true)
  expect(result.tokensUsed).toBe(100)
})

it('exposes the engine cut without waiting for an Openus tool call', async () => {
  const delivered: string[] = []
  let receive: ((text: string) => Promise<boolean>) | null = null
  const engine = { runTools: async (job: ToolSessionJob) => {
    job.onSteerable?.(async text => { delivered.push(text); return true })
    expect(await receive?.('Only read')).toBe(true)
    return { answer: 'Read only' }
  } } as unknown as Engine
  const result = await runToolSession({ engine, workdir: 'tmp' as EngineCwd, tools: [] }, 'Inspect', { onSteerable: cut => { receive = cut } })
  expect(result.answer).toBe('Read only')
  expect(delivered).toEqual(['Only read'])
  expect(receive).toBeNull()
})

it('warns once at 80 percent without cutting the model call and keeps the hard stop', async () => {
  const cuts: string[] = []
  const engine = { runTools: async (job: ToolSessionJob) => {
    job.onSteerable?.(async text => { cuts.push(text); return true })
    job.onUsage?.(79)
    job.onUsage?.(1)
    job.onUsage?.(10)
    await Promise.resolve()
    expect(await job.tools[0]!.run({})).toContain('Little is left of this job\'s budget. Stop exploring, finish with what you have, and say what is not verified.')
    expect(cuts).toEqual([])
    job.onUsage?.(10)
    return { answer: '' }
  } } as unknown as Engine
  const result = await runToolSession({ engine, workdir: 'tmp' as EngineCwd, tools: [{ name: 'read_note', effect: 'read', description: '', argsSchema: {}, run: async () => 'Read' }] }, 'Work', { tokenBudget: 100 })
  expect(result.budgetExhausted).toBe(true)
})

it('delivers the warning in the next tool observation and only there', async () => {
  const engine = { runTools: async (job: ToolSessionJob) => {
    job.onUsage?.(80)
    expect(await job.tools[0]!.run({})).toContain('Little is left of this job\'s budget.')
    expect(await job.tools[0]!.run({})).not.toContain('Little is left')
    return { answer: 'Partial result' }
  } } as unknown as Engine
  await runToolSession({ engine, workdir: 'tmp' as EngineCwd, tools: [{ name: 'read_note', effect: 'read', description: '', argsSchema: {}, run: async () => 'Read' }] }, 'Read', { tokenBudget: 100 })
})

it('keeps unavailable collection items on the result even if the model omits them from its answer', async () => {
  const engine = { runTools: async (job: ToolSessionJob) => {
    const ledger = job.tools.find(tool => tool.name === 'collect_results')!
    await job.tools.find(tool => tool.name === 'open_page')!.run({})
    await ledger.run({ items: ['Movie A'], fields: ['showtimes'] })
    await ledger.run({ item: 'Movie A', unverified: 'HTTP 403', evidenceStep: 1 })
    return { answer: 'Here is what I found.' }
  } } as unknown as Engine
  const result = await runToolSession({ engine, workdir: 'tmp' as EngineCwd,
    tools: [{ name: 'open_page', effect: 'read', description: '', argsSchema: {}, run: async () => 'HTTP 403' }] }, 'Read movie showtimes')
  expect(result.incomplete).toContain('Movie A: HTTP 403')
  expect(result.incomplete).toContain('Unverified collection items (1/1)')
  expect(result.answer).toBe('Here is what I found.')
})


it('preserves collected values and unavailable items on a budget stop result', async () => {
  const engine = { runTools: async (job: ToolSessionJob) => {
    await job.tools.find(tool => tool.name === 'open_page')!.run({})
    const ledger = job.tools.find(tool => tool.name === 'collect_results')!
    await ledger.run({ items: ['Movie A', 'Movie B'], fields: ['showtime'] })
    await ledger.run({ item: 'Movie A', values: { showtime: '14:00' }, evidenceStep: 1 })
    await ledger.run({ item: 'Movie B', unverified: 'HTTP 403', evidenceStep: 1 })
    job.onUsage?.(100)
    return { answer: '' }
  } } as unknown as Engine
  const result = await runToolSession({ engine, workdir: 'tmp' as EngineCwd,
    tools: [{ name: 'open_page', effect: 'read', description: '', argsSchema: {}, run: async () => 'Movie A: 14:00; Movie B: HTTP 403' }] }, 'Read showtimes', { tokenBudget: 100 })
  expect(result.budgetExhausted).toBe(true)
  expect(result.incomplete).toContain('Movie A: showtime: 14:00')
  expect(result.incomplete).toContain('Movie B: Not verified — HTTP 403')
})

it('starts no tool after the session deadline and passes the model tier to the engine', async () => {
  const said: string[] = []
  let hint: unknown
  const engine = { runTools: async (job: ToolSessionJob) => {
    hint = job.tier
    said.push(await job.tools[0]!.run({}) as string)
    await new Promise(resolve => setTimeout(resolve, 30))
    said.push(await job.tools[0]!.run({}) as string)
    return { answer: 'Seoul 12C' }
  } } as unknown as Engine
  let ran = 0
  const result = await runToolSession({ engine, workdir: 'tmp' as EngineCwd, tools: [{ name: 'read_note', effect: 'read', description: '', argsSchema: {}, run: async () => { ran++; return 'note' } }] }, 'Seoul weather', { deadlineMs: 10, role: 'build' })
  expect(ran).toBe(1)
  expect(said[1]).toContain(ANSWER_NOW)
  expect(hint).toBe('big')
  expect(result.stopped).toBe('calls')
  expect(result.answer).toContain('Seoul 12C')
})

it('counts the session deadline from when the engine starts working, not from the wait in line', async () => {
  let ran = 0, began = false
  const engine = { runTools: async (job: ToolSessionJob) => {
    await new Promise(resolve => setTimeout(resolve, 40))
    job.onStart?.()
    await job.tools[0]!.run({})
    return { answer: 'Seoul 12C' }
  } } as unknown as Engine
  const result = await runToolSession({ engine, workdir: 'tmp' as EngineCwd, tools: [{ name: 'read_note', effect: 'read', description: '', argsSchema: {}, run: async () => { ran++; return 'note' } }] }, 'Seoul weather', { deadlineMs: 20, onStart: () => { began = true } })
  expect(ran).toBe(1)
  expect(began).toBe(true)
  expect(result.stopped).toBeUndefined()
})
