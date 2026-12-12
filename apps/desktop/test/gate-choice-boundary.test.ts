import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('approval and permission gates have no choice presentation path', () => {
  for (const name of ['TaskApprovals', 'PermissionCard', 'PressGate', 'SubmitGate']) {
    const source = readFileSync(new URL(`../src/renderer/src/components/${name}.tsx`, import.meta.url), 'utf8')
    expect(source, name).not.toMatch(/\b(?:Choices|openChoices|presentAsk|slotted|ChoiceAsk)\b/)
  }
})
