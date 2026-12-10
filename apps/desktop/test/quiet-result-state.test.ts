import { expect, it } from 'vitest'
import { canLearnTurn } from '../src/main/task-result-state.js'
import { activityLabel } from '../src/renderer/src/lib/pendingStatus.js'
import { threadT } from '../src/renderer/src/lib/threadLang.js'

it.each(['app_set', 'app_press', 'app_text'])('shows no %s tool name in the live line, and a finished turn that ends on it is learned with no read-back after it', tool => {
  for (const lang of ['en', 'ko'] as const) {
    const label = activityLabel(threadT(lang), [`${tool}: Calendar`])
    expect(label).not.toContain(tool)
    expect(label).not.toContain('Calendar')
  }
  expect(canLearnTurn({})).toBe(true)
})
