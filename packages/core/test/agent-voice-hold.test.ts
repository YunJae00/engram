import { describe, expect, it } from 'vitest'
import { promptParts, SPEAK_RULE } from '../src/prompt.js'
import { openRuleLines } from './rules.js'

describe('a comet answers a hold in its own voice', () => {
  const rule = openRuleLines().find((line) => line === SPEAK_RULE)

  it('applies the direct-voice rule to every reply, final answers and hold acknowledgements included', () => {
    expect(rule).toBeDefined()
    expect(rule).toBe(promptParts({ engineId: 'claude', desktop: false, workflow: false, browser: false, planned: false, pageSteps: false }).speak)
    expect(openRuleLines().join('\n')).not.toMatch(/in every reply and progress line/)
    expect(openRuleLines().join('\n')).not.toMatch(/also when they put something off/)
    expect(rule).not.toContain('알겠어요, 지금은 여기까지 할게요.')
  })

  it('asks for first and second person voice and forbids third-person narration about the person', () => {
    expect(openRuleLines().join('\n')).not.toMatch(/first person, never about them/)
    expect(openRuleLines().join('\n')).not.toMatch(/never about them in the third person/)
    expect(rule).not.toContain('사용자가 … 물어봤으니')
    expect(rule).not.toContain('The user said')
  })

  it('keeps one voice rule rather than a second overlapping one', () => {
    expect(openRuleLines().filter((line) => line === SPEAK_RULE)).toHaveLength(1)
  })
})
