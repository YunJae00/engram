import { expect, it, vi } from 'vitest'
import { runToolSession } from '../src/agent-session.js'
import type { Engine, EngineCwd } from '../src/engine/types.js'

it('emits no page-step metric for repeated page steps, whatever the menu holds', async () => {
  for (const names of [['page_steps'], ['page_steps', 'page_do', 'app_do']]) {
    const onMetric = vi.fn()
    const engine: Engine = { runTools: async job => {
      for (let i = 0; i < 4; i++) await job.tools.find(tool => tool.name === 'page_steps')!.run({ steps: [] })
      return { answer: 'Observed' }
    } } as Engine
    await runToolSession({ engine, workdir: 'tmp' as EngineCwd, tools: names.map(name => ({ name, description: name, argsSchema: {}, run: async () => 'Observed' })) }, 'Inspect', { onMetric })
    expect(onMetric.mock.calls.filter(([event]) => event.operation === 'decision-bypass')).toEqual([])
  }
})

it('puts connected decision tools before manual navigation in the session rules', async () => {
  const { sessionShape } = await import('../src/agent-session-shape.js')
  const tools = ['app_do', 'app_read', 'page_do', 'open_page', 'page_steps'].map(name => ({ name, description: name, argsSchema: {}, run: async () => 'Observed' }))
  const shape = sessionShape({ engine: {} as Engine, tools })
  expect(shape.system).toContain('use app_do first')
  expect(shape.system).toContain('Use page_do first')
  expect(shape.system).not.toContain('use app_read, app_set, app_press and app_text first')
})
