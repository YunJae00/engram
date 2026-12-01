import { describe, expect, it } from 'vitest'
import { sessionRules } from './rules.js'
import { stepPrompt, wrapUpPrompt } from '../src/agent-prompt.js'
import { promptParts, SPEAK_RULE, skillIndexLines } from '../src/prompt.js'
import { openRuleLines } from './rules.js'

describe('a comet claims the person did something before only after reading it this turn', () => {
  it('the open rules tie any claim about earlier requests, records or work to a search or read this turn', () => {
    expect(openRuleLines()).toContain(SPEAK_RULE)
    expect(promptParts({ engineId: 'claude', desktop: false, workflow: false, browser: false, planned: false, pageSteps: false }).speak).toBe(SPEAK_RULE)
    expect(openRuleLines().join('\n')).not.toMatch(/asked, did or saved something before/)
    expect(openRuleLines().join('\n')).not.toMatch(/a search or read this turn returned it/)
    expect(openRuleLines().join('\n')).not.toContain('메모와 대화 기록을 확인해볼게요.')
    expect(openRuleLines().join('\n')).not.toMatch(/nothing earlier was found, say so/)
  })

  it('an empty skill index does not call the task recurring', () => {
    const lines = skillIndexLines([]).join('\n')
    expect(lines).toContain('find_skills')
    expect(lines).not.toMatch(/recurring/)
  })

  it('reaches guided first-turn, guided wrap-up, open and tool-session prompts alike', () => {
    const prompts = [
      stepPrompt('회의록 정리해줘', [], []),
      wrapUpPrompt('회의록 정리해줘', []),
      stepPrompt('organise meeting notes', [], [], undefined, undefined, undefined, false),
      wrapUpPrompt('organise meeting notes', [], undefined, undefined, undefined, false),
    ]
    prompts.push(sessionRules({ engineId: 'claude', desktop: false, workflow: false, browser: false, planned: false, pageSteps: false }))
    for (const prompt of prompts) expect(prompt).toContain(SPEAK_RULE)
  })
})
