import { describe, expect, it } from 'vitest'
import type { AgentTool } from '../src/agent-loop.js'
import { wrapUpPrompt } from '../src/agent-prompt.js'
import { DESKTOP_OUTCOME_RULE, DESKTOP_TASK_RULE } from '../src/prompt.js'

const tool = (name: string): AgentTool => ({ name, description: 'd', argsSchema: { type: 'object' }, run: async () => '' }) as unknown as AgentTool

describe('desktop wrap-up guidance', () => {
  it('asks for 했어/못 했어 and never success while moving', () => {
    for (const part of ['했어', '못 했어', 'outcome.stillMoving', 'the field text differs', 'unless the person asked to send']) expect(DESKTOP_TASK_RULE).toContain(part)
    expect(DESKTOP_TASK_RULE).toContain(DESKTOP_OUTCOME_RULE)
  })

  it('a wrap-up after an unfinished app step still forbids claiming it done', () => {
    const steps = [{ tool: 'desktop_action', args: { kind: 'type', text: 'draft' }, observation: '{"outcome":{"done":false,"stillMoving":true,"reason":"field not updated"}}' }]
    const text = wrapUpPrompt('put the draft into the notes app', [tool('read_desktop'), tool('desktop_action')], steps as never)
    expect(text).toContain('outcome.done is true')
    expect(text).toContain('outcome.stillMoving is true')
    expect(text).toContain('say plainly what is missing')
  })

  it('a wrap-up with no app tools stays without the app outcome rule', () => {
    expect(wrapUpPrompt('summarize the page', [tool('open_page')], [])).not.toContain('outcome.done')
  })
})
