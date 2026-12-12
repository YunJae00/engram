import { expect, it } from 'vitest'
import { runBot } from '../src/agent-session.js'
import type { AgentTool } from '../src/agent-loop.js'
import type { Engine, EngineCwd } from '../src/engine/types.js'

const workdir = '.' as EngineCwd
const tool: AgentTool = { name: 'search_web', description: 'Read a page', argsSchema: { type: 'object' }, run: async () => 'A page was read.' }

it('reports every streamed model token and tool step through one progress callback', async () => {
  let calls = 0
  const engine = { id: 'mock', detect: async () => ({ installed: true, loggedIn: true }), run: async function* () {
    calls++
    if (calls === 1) {
      yield { type: 'token', text: '{"tool":"search_web",' } as const
      yield { type: 'token', text: '"args":{}}' } as const
    } else yield { type: 'result', text: '{"tool":"answer","args":{"text":"Done"}}' } as const
  } } as Engine
  let progress = 0
  const result = await runBot({ engine, workdir, tools: [tool] }, 'Read the page', { guided: false, onProgress: () => { progress++ } })
  expect(result.answer).toBe('Done')
  expect(progress).toBe(4)
})

it.each(['auth', 'quota'] as const)('keeps a %s engine error after a tool step as a typed end reason', async kind => {
  let calls = 0
  const engine = { id: 'mock', detect: async () => ({ installed: true, loggedIn: true }), run: async function* () {
    calls++
    if (calls === 1) yield { type: 'result', text: '{"tool":"search_web","args":{}}' } as const
    else yield { type: 'error', message: kind === 'auth' ? 'login required' : 'usage limit reached', kind } as const
  } } as Engine
  const result = await runBot({ engine, workdir, tools: [tool] }, 'Read the page', { guided: false })
  expect(result.endReason).toBe(kind)
  expect(result.steps).toHaveLength(1)
})

it('keeps progress forwarding and end classification in the shared loop', async () => {
  const { readFileSync } = await import('node:fs')
  const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
  expect(source('../src/engine/types.ts')).toContain('job.onProgress()')
  expect(source('../src/agent-loop.ts').match(/onProgress: \(\) => options\.onProgress\?\.\(\)/g)).toHaveLength(2)
  expect(source('../src/agent-session.ts')).toContain('options.onProgress?.(); if (!text')
  expect(source('../../../apps/desktop/src/main/team-runner.ts').match(/onProgress: \(\) => \{[^\n]*watch\?\.progressed\(\)/g)).toHaveLength(2)
  for (const path of ['team-runner.ts', 'task-runner.ts', 'ipc.ts', 'task-closing.ts']) {
    expect(source(`../../../apps/desktop/src/main/${path}`)).not.toContain('classifyEngineError')
  }
})
