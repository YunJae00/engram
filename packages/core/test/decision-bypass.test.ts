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
    await runToolSession({ engine, workdir: 'tmp' as EngineCwd, tools: names.map(name => ({ name, effect: 'read', description: name, argsSchema: {}, run: async () => 'Observed' })) }, 'Inspect', { onMetric })
    expect(onMetric.mock.calls.filter(([event]) => event.operation === 'decision-bypass')).toEqual([])
  }
})

it('session rules name no removed tool and no second deciding model, whatever names the menu holds', async () => {
  const { sessionShape } = await import('../src/agent-session-shape.js')
  for (const names of [['app_read', 'app_set', 'open_app', 'open_page', 'page_steps'], ['app_do', 'page_do', 'app_read', 'open_app', 'open_page', 'page_steps']]) {
    const system = sessionShape({ engine: {} as Engine, tools: names.map(name => ({ name, effect: 'read', description: name, argsSchema: {}, run: async () => 'Observed' })) }).system
    expect(system).toContain('fill in and press through web pages')
    expect(system).not.toContain('page_steps')
    expect(system).not.toMatch(/\b(?:app_do|page_do)\b|decision tool|when offered/)
  }
})
