import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('takes delegated work context only from stored job facts', () => {
  const answer = readFileSync(new URL('../src/main/answer.ts', import.meta.url), 'utf8')
  const ipc = readFileSync(new URL('../src/main/ipc.ts', import.meta.url), 'utf8')
  const team = readFileSync(new URL('../src/main/team-runner.ts', import.meta.url), 'utf8')
  expect(answer).toContain('jobFacts(jobs, botId)')
  expect(ipc).not.toMatch(/team:\s*team\.note/)
  expect(team).not.toMatch(/notes\.set|notes\.get|note:\s*\(/)
  expect(answer).not.toMatch(/pendingReports|teamNote\(/)
})
