import { expect, it } from 'vitest'
import { promptParts, SPEAK_RULE } from '../src/prompt.js'
import { openRuleLines } from './rules.js'

it('instructs the engine to finish from evidence and verify unsettled claims', () => {
  const rules = openRuleLines().join('\n')
  expect(rules).toContain(SPEAK_RULE)
  expect(rules).toContain(promptParts({ engineId: 'claude', desktop: false, workflow: false, browser: false, planned: false, pageSteps: false }).gates)
  expect(rules).not.toMatch(/Finish this turn and answer from observed evidence/)
  expect(rules).not.toMatch(/Never end on a plan/)
})
