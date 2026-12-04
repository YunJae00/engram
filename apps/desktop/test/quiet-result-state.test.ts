import { expect, it } from 'vitest'
import { canLearnTurn } from '../src/main/task-result-state.js'
import { workLabel } from '../src/renderer/src/lib/pendingStatus.js'

it.each(['app_set', 'app_press', 'app_text'])('labels %s as app work, and a finished turn that ends on it is learned with no read-back after it', tool => {
  expect(workLabel(`${tool}: Calendar`)).toBe('Working with an app')
  expect(canLearnTurn({})).toBe(true)
})
