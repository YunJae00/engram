import { describe, expect, it } from 'vitest'
import { promptParts, SPEAK_RULE, type SessionFlags } from '../src/prompt.js'
import { openRuleLines } from './rules.js'
import { sessionRules } from './rules.js'
import { runToolSession } from '../src/agent-session.js'
import type { Engine, EngineCwd, ToolSessionJob } from '../src/engine/types.js'

const KINDS: NonNullable<SessionFlags['kind']>[] = ['lookup', 'work']
const OLD_ONE_BUBBLE = 'an empty line cuts the reply into a separate chat bubble'
const FLAGS = { engineId: 'mock', desktop: false, workflow: false, browser: false, planned: false, pageSteps: false }

describe('the model is told that a blank line is a bubble break, in every kind of turn', () => {
  it.each(KINDS)('a %s turn asks for one bubble with the body right under the lead', kind => {
    const rules = openRuleLines({ kind }).join('\n')
    expect(rules).not.toContain(OLD_ONE_BUBBLE)
    expect(rules).toContain(promptParts({ ...FLAGS, kind }).speak)
  })

  it('no rule asks for several messages or for a blank line as a separator', () => {
    const told = [...KINDS.map(kind => openRuleLines({ kind }).join('\n')), ...KINDS.map(kind => sessionRules({ ...FLAGS, kind }))].join('\n')
    expect(told).not.toMatch(/two to four short messages|use one between the result line and its details|at most three bubbles/)
    expect(sessionRules({ ...FLAGS, kind: 'work' })).toContain(SPEAK_RULE)
  })
})

describe('the one-bubble rule reaches the model once, in its system text', () => {
  it.each(['장마철 빨래 잘 마르는 법 알려줘', 'compare oat milk and soy milk in a table'])('the turn for "%s" carries the rule once and ends with the task and its language', async ask => {
    const jobs: ToolSessionJob[] = []
    const engine = { id: 'mock', detect: async () => ({ installed: true, loggedIn: true }), run: async function* () { yield { type: 'result', text: '' } }, runTools: async (job: ToolSessionJob) => { jobs.push(job); return { answer: 'ok' } } } as unknown as Engine
    await runToolSession({ engine, workdir: 'C:/tmp' as EngineCwd, tools: [] }, ask, { guided: false })
    expect(`${jobs[0]!.system}\n${jobs[0]!.prompt}`.split(SPEAK_RULE)).toHaveLength(2)
    expect(`${jobs[0]!.system}\n${jobs[0]!.prompt}`).not.toContain(OLD_ONE_BUBBLE)
    expect(jobs[0]!.prompt.split('\n').at(-2)).toBe(`Task: ${ask}`)
  })
})
