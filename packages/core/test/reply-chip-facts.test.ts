import { describe, expect, it } from 'vitest'
import { promptParts, SPEAK_RULE } from '../src/prompt.js'
import { conversation, withoutReplies } from '../src/agent-history.js'
import { sessionRules } from './rules.js'

const flagSets = [
  { engineId: 'mock', desktop: false, workflow: false, browser: false, planned: false, pageSteps: false },
  { engineId: 'mock', desktop: true, workflow: true, browser: true, planned: true, pageSteps: true, pageDo: true },
]
const OLD_LINE = 'fenced block whose language is replies'
const chips = (...lines: string[]): string => `박민수 기한은 아직 미정이에요.\n\n\`\`\`replies\n${lines.join('\n')}\n\`\`\``
const NO_NEW_FACT = 'A reply states nothing that is not already in the conversation or a tool result'
const NOT_FILLED = 'What your answer asks for, and what they left open, put off, gave in part or do not know, is never filled in'
const HELD = 'An action they put on hold, typed or picked, is not offered now in any form'
const EARLIER = 'Your earlier replies they did not pick are your words, never their decision or their answer'

describe('replies block facts rule', () => {
  it.each(flagSets)('forbids unsupported facts and asks for unknown values (%#)', flags => {
    const rules = sessionRules(flags)
    expect(rules).not.toContain(OLD_LINE)
    expect(rules).not.toContain(NO_NEW_FACT)
    expect(rules).toContain(SPEAK_RULE)
    expect(rules).toContain(promptParts(flags).speak)
    expect(withoutReplies(chips('박민수 기한은 11월 14일로 넣어줘'))).not.toContain('11월 14일')
    expect(rules).not.toContain('박민수 기한은 11월 14일로 넣어줘')
  })

  it.each(flagSets)('keeps chips from answering the question the answer asks (%#)', flags => {
    expect(sessionRules(flags)).not.toContain(NOT_FILLED)
  })

  it.each(flagSets)('keeps chips from filling in a partly known or unknown time (%#)', flags => {
    const rules = sessionRules(flags)
    expect(rules).not.toContain('gave in part or do not know')
    expect(withoutReplies(chips('시간은 오후 2시로 해줘'))).toBe('박민수 기한은 아직 미정이에요.')
  })

  it.each(flagSets)('keeps chips from inventing a reason or a link between items (%#)', flags => {
    expect(sessionRules(flags)).not.toContain('no reason or link between items')
  })

  it.each(flagSets)('keeps chips from supplying a reason the answer asks for (%#)', flags => {
    const rules = sessionRules(flags)
    expect(rules).not.toContain('no reason or link between items')
    expect(rules.split(SPEAK_RULE)).toHaveLength(2)
  })

  it.each(flagSets)('keeps unclicked earlier chips from becoming the person\'s decision (%#)', flags => {
    expect(sessionRules(flags)).not.toContain(EARLIER)
  })

  it('states each of the four rules once, after the first sentence', () => {
    for (const rule of [NO_NEW_FACT, NOT_FILLED, HELD, EARLIER]) {
      expect(SPEAK_RULE, rule).not.toContain(rule)
      for (const flags of flagSets) expect(sessionRules(flags), rule).not.toContain(rule)
    }
  })

  it('states what an unclicked earlier chip may and may not decide', () => {
    const told = conversation([{ role: 'user', text: '회의 잡아줘' }, { role: 'assistant', text: chips('11월 14일로 해줘', '박민수가 맡아') }, { role: 'user', text: '정리해줘' }]).join('\n')
    expect(told).not.toContain('11월 14일로 해줘')
    expect(told).not.toContain('박민수가 맡아')
    expect(told).toContain('박민수 기한은 아직 미정이에요.')
  })

  it('covers any detail from an unclicked chip in replies and recaps, not only dates and owners', () => {
    const told = conversation([{ role: 'user', text: '정리해줘' }, { role: 'assistant', text: chips('장소는 3층 회의실로', '예산 50만원으로') }, { role: 'user', text: '요약해줘' }]).join('\n')
    expect(told).not.toContain('3층 회의실')
    expect(told).not.toContain('50만원')
  })

  it('keeps chips from re-offering a deferred or undecided value, earlier candidates included', () => {
    expect(withoutReplies(chips('후보 A로 정해줘', '나중에 정할게'))).not.toContain('후보 A')
    for (const flags of flagSets) expect(sessionRules(flags)).not.toContain('not even with a candidate you listed')
  })

  it('keeps chips from offering an action the person put on hold, such as sending the mail', () => {
    expect(withoutReplies(chips('이대로 보내줘'))).not.toContain('이대로 보내줘')
    for (const flags of flagSets) expect(sessionRules(flags)).not.toContain(HELD)
  })

  it('keeps chips from retrying a held or failed step and from echoing the deferral back', () => {
    expect(withoutReplies(chips('다시 보내봐', '보낼 때 말할게'))).not.toMatch(/다시 보내봐|보낼 때 말할게/)
    for (const flags of flagSets) expect(sessionRules(flags)).not.toContain('their deferral is not repeated back')
  })
})
