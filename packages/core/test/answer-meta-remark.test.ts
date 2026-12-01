import { describe, expect, it } from 'vitest'
import { sessionRules } from './rules.js'
import { promptParts, SPEAK_RULE } from '../src/prompt.js'
import { withoutReplies } from '../src/agent-history.js'

const flagSets = [
  { engineId: 'mock', desktop: false, workflow: false, browser: false, planned: false, pageSteps: false },
  { engineId: 'mock', desktop: true, workflow: true, browser: true, planned: true, pageSteps: true, pageDo: true },
]

describe('answers never remark on their own rules', () => {
  it.each(flagSets)('forbids meta remarks and invented requests (%#)', flags => {
    const rules = sessionRules(flags)
    expect(rules).toContain(SPEAK_RULE)
    expect(rules).not.toMatch(/Never say the person asked for something they did not ask for/)
  })

  it.each(flagSets)('the reply rule asks for one message, and the kept one-bubble, link and register sentences say how, with no address-line or dash-line format left (%#)', flags => {
    const rules = sessionRules(flags)
    expect(rules.split('\n').find(l => l.includes('fenced block whose language is replies'))).toBeUndefined()
    expect(withoutReplies('정리했어요.\n```replies\n더 볼까요?\n```')).toBe('정리했어요.')
    expect(rules).not.toMatch(/reply as one short message in markdown/)
    expect(rules).not.toContain('an empty line cuts the reply into a separate chat bubble')
    expect(rules).toContain(promptParts(flags).speak)
    expect(rules).not.toMatch(/lines of only ---|its address alone on its own line|no emoji, icon or label/)
    expect(rules).not.toMatch(/keep the polite-casual -요 form through the whole reply/)
  })
})
