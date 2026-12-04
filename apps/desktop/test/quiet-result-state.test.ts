import { expect, it } from 'vitest'
import type { TurnStep } from 'core'
import { checkResult } from '../src/main/result-check.js'

const step = (tool: string, observation = 'Current app state'): TurnStep => ({ tool, args: {}, observation })

it('accepts app reads as source evidence and rejects changes after the final check', () => {
  const finding = { status: 'pass', basis: 'The app shows the requested result.' }
  const report = step('report_result_check', JSON.stringify({ resultCheck: { checks: [{ ...finding, requirement: 'Read the app' }], grounding: finding } }))
  expect(checkResult([step('app_text'), report], [], [], true).accepted).toBe(true)
  const changed = checkResult([step('app_text'), report, step('app_press')], [], [], true)
  expect(changed.accepted).toBe(false)
  expect(changed.issues).toContain('The result changed after report_result_check. Reread the affected result and submit a new report.')
})
