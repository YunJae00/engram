import { expect, it, vi } from 'vitest'
import type { AgentTool } from '../src/agent-loop.js'
import { runToolSession } from '../src/agent-session.js'
import { pageTools, WALL_UNREAD } from '../src/bot-page-tools.js'
import type { Engine, EngineCwd, ToolSessionJob } from '../src/engine/types.js'

const workdir = 'tmp/harness-wait' as EngineCwd
const tool = (name: string, observation = 'Visible result'): AgentTool => ({ name, effect: 'read', description: name, argsSchema: {}, run: async () => observation })
const engine = (runTools: Engine['runTools']): Engine => ({ id: 'mock', desktopToolIsolation: true, runTools } as Engine)

it.each(['read_open_page', 'read_pages', 'look'])('finishes %s without a receipt or another model turn', async name => {
  const run = vi.fn(async (job: ToolSessionJob) => {
    await job.tools.find(t => t.name === name)!.run({})
    return { answer: 'The value is 42.' }
  })
  const result = await runToolSession({ engine: engine(run), workdir, tools: [tool('open_page'), tool(name, '42')] }, 'What is the value?')
  expect(run).toHaveBeenCalledOnce()
  expect(result.answer).toBe('The value is 42.')
  expect(result.incomplete).toBeUndefined()
})

it('keeps the streamed answer without retrying for a missing receipt', async () => {
  let turns = 0
  const reset = vi.fn(), token = vi.fn()
  const run = vi.fn(async (job: ToolSessionJob) => {
    if (++turns === 1) {
      await job.tools.find(t => t.name === 'page_steps')!.run({ steps: [{ do: 'press', target: 'Save' }] })
      job.onToken?.('The requested result is saved.')
      return { answer: 'The requested result is saved.' }
    }
    await job.tools.find(t => t.name === 'collect_results')!.run({ status: 'complete', summary: 'Saved', evidenceStep: 1 })
    job.onToken?.('Receipt recorded.')
    return { answer: 'Receipt recorded.' }
  })
  const result = await runToolSession({ engine: engine(run), workdir, tools: [tool('open_page'), tool('page_steps')] }, 'Save the result', { onReset: reset, onToken: token })
  expect(run).toHaveBeenCalledTimes(1)
  expect(reset).not.toHaveBeenCalled()
  expect(token.mock.calls).toEqual([['The requested result is saved.']])
  expect(result.answer).toBe('The requested result is saved.')
  expect(result.incomplete).toBeUndefined()
})

it('parks a partial collection at its reported barrier and retains it through output bookkeeping', async () => {
  const run = vi.fn(async (job: ToolSessionJob) => {
    const collect = job.tools.find(t => t.name === 'collect_results')!
    await collect.run({ items: Array.from({ length: 10 }, (_, i) => String(i)), fields: ['value'] })
    for (let i = 0; i < 3; i++) {
      await job.tools.find(t => t.name === 'open_page')!.run({})
      await collect.run({ item: String(i), values: { value: 'Visible result' }, evidenceStep: 2 + i * 2 })
    }
    await job.tools.find(t => t.name === 'read_open_page')!.run({})
    await collect.run({ status: 'blocked', summary: 'Please sign in to read the remaining seven items.', evidenceStep: 8 })
    await job.tools.find(t => t.name === 'file_create_copy')!.run({})
    await job.tools.find(t => t.name === 'report_result_check')!.run({})
    return { answer: 'Sign in once and I will read the other seven.' }
  })
  const result = await runToolSession({ engine: engine(run), workdir, tools: [tool('open_page'), tool('read_open_page', 'HTTP 401: Sign in to read the remaining items.'), tool('file_create_copy', '{}'), tool('report_result_check', '{}')] }, 'Read ten items')
  expect(run).toHaveBeenCalledOnce()
  expect(result).toMatchObject({ asked: true, answer: 'Sign in once and I will read the other seven.' })
  expect(result.incomplete).toBeUndefined()
})

it('a login wall the host cannot ask about is a plain fact, never an instruction to ask in words', async () => {
  const wall = { url: 'https://example.test', title: 'Sign in', text: 'Sign in', wall: 'login' as const }
  const tools = pageTools({}, { fetchPage: async () => wall, readOpen: async () => wall, press: async () => ({ ok: true }) })
  const run = vi.fn(async (job: ToolSessionJob) => {
    const response = await job.tools.find(t => t.name === 'press')!.run({ target: 'Continue' })
    expect(String(response)).toContain(WALL_UNREAD)
    expect(String(response)).not.toContain('ask_person')
    return { answer: 'That report needs a sign-in, so I could not read it.' }
  })
  const result = await runToolSession({ engine: engine(run), workdir, tools }, 'Read the report')
  expect(result.asked).toBeUndefined()
  expect(result.answer).toBe('That report needs a sign-in, so I could not read it.')
  expect(run).toHaveBeenCalledOnce()
})
