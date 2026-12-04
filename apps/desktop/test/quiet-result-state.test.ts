import { expect, it } from 'vitest'
import type { TurnStep } from 'core'
import { checkResult } from '../src/main/result-check.js'
import { freshResultReadback } from '../src/main/task-result-state.js'
import { workLabel } from '../src/renderer/src/lib/pendingStatus.js'

const step = (tool: string, observation = 'Current app state'): TurnStep => ({ tool, args: {}, observation })

it('accepts app reads as source evidence and rejects changes after the final check', () => {
  const finding = { status: 'pass', basis: 'The app shows the requested result.' }
  const report = step('report_result_check', JSON.stringify({ resultCheck: { checks: [{ ...finding, requirement: 'Read the app' }], grounding: finding } }))
  expect(checkResult([step('app_text'), report], [], [], true).accepted).toBe(true)
  const changed = checkResult([step('app_text'), report, step('app_press')], [], [], true)
  expect(changed.accepted).toBe(false)
  expect(changed.issues).toContain('The result changed after report_result_check. Reread the affected result and submit a new report.')
})

it.each(['app_do', 'app_set', 'app_press'])('needs an app read after %s, not before it, to count as a fresh readback', tool => {
  expect(freshResultReadback([step('app_read'), step(tool)])).toBe(false)
  expect(freshResultReadback([step(tool), step('app_read')])).toBe(true)
  expect(freshResultReadback([step(tool), step('app_text')])).toBe(true)
  expect(workLabel(`${tool}: Calendar`)).toBe('Working with an app')
})
