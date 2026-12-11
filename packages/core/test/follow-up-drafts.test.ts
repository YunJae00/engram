import { beforeEach, expect, it } from 'vitest'
import type { AgentTool, AgentLoopOptions } from '../src/agent-loop.js'
import { runToolSession } from '../src/agent-session.js'
import type { Engine, EngineCwd, ToolSessionJob, ToolSessionResult } from '../src/engine/types.js'
import { fakeClock } from '../../../apps/desktop/test/helpers/fake-clock.js'

beforeEach(() => { fakeClock() })

const WORKDIR = 'C:/tmp' as EngineCwd
const FIRST = 'Cedar joined to sort the garden seed orders.'

function rounds(second: string, setup: (prompts: string[]) => AgentLoopOptions) {
  const prompts: string[] = []
  const engine = { id: 'mock', detect: async () => ({ installed: true, loggedIn: true }), runTools: async (job: ToolSessionJob): Promise<ToolSessionResult> => {
    prompts.push(job.prompt)
    return { answer: prompts.length === 1 ? FIRST : second }
  } } as unknown as Engine
  const search: AgentTool = { name: 'search_web', description: 'Search', argsSchema: {}, run: async () => 'results' }
  return { prompts, run: () => runToolSession({ engine, workdir: WORKDIR, tools: [search] }, 'add Cedar and sort the seed orders by supplier', setup(prompts)) }
}

const paths: [string, (prompts: string[]) => AgentLoopOptions][] = [
  ['a hand-over follow-up', () => { let told = false; return { owed: () => told ? undefined : (told = true, '{"unfinished":{"added":["Cedar"]}}') } }],
  ['a late steering round', prompts => { let said = false; return { takeSteer: () => prompts.length === 1 && !said ? (said = true, ['also include the bulb orders']) : [] } }],
]

it.each(paths)('after %s that writes a draft, the answer is that draft exactly, never joined with the earlier one', async (_label, setup) => {
  const second = 'Cedar has the seed orders now.'
  const { prompts, run } = rounds(second, setup)
  const result = await run()
  expect(prompts).toHaveLength(2)
  expect(result.answer).toBe(second)
})

it.each(paths)('after %s that writes nothing, the earlier draft stands exactly', async (_label, setup) => {
  const { prompts, run } = rounds('', setup)
  const result = await run()
  expect(prompts).toHaveLength(2)
  expect(result.answer).toBe(FIRST)
})
