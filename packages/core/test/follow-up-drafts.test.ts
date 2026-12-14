import { beforeEach, expect, it } from 'vitest'
import type { AgentTool, AgentLoopOptions } from '../src/agent-loop.js'
import { runToolSession } from '../src/agent-session.js'
import type { Engine, EngineCwd, ToolSessionJob, ToolSessionResult } from '../src/engine/types.js'
import { fakeClock } from '../../../apps/desktop/test/helpers/fake-clock.js'

beforeEach(() => { fakeClock() })

const WORKDIR = 'C:/tmp' as EngineCwd
const FIRST = 'Cedar joined to sort the garden seed orders.'

type Round = { before?: string; words: string }

function rounds(second: string | Round, setup: (prompts: string[]) => AgentLoopOptions) {
  const prompts: string[] = []
  const engine = { id: 'mock', detect: async () => ({ installed: true, loggedIn: true }), runTools: async (job: ToolSessionJob): Promise<ToolSessionResult> => {
    prompts.push(job.prompt)
    const round: Round = prompts.length === 1 ? { words: FIRST } : typeof second === 'string' ? { words: second } : second
    if (round.before) { job.onToken?.(round.before); job.onReset?.('search_web') }
    if (round.words) job.onToken?.(round.words)
    return round.before && !round.words ? { answer: '', note: round.before } : { answer: round.words }
  } } as unknown as Engine
  const search: AgentTool = { name: 'search_web', effect: 'read', description: 'Search', argsSchema: {}, run: async () => 'results' }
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

it.each(paths)('after %s whose only words come before a tool call, the earlier draft stands exactly', async (_label, setup) => {
  const { prompts, run } = rounds({ before: 'Checking the bulb orders first.', words: '' }, setup)
  const result = await run()
  expect(prompts).toHaveLength(2)
  expect(result.answer).toBe(FIRST)
})

it.each(paths)('after %s that streams its own draft, that draft is the answer whatever it says', async (_label, setup) => {
  const { prompts, run } = rounds({ words: ' ' }, setup)
  const result = await run()
  expect(prompts).toHaveLength(2)
  expect(result.answer).toBe('')
})
