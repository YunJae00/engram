import { expect, it } from 'vitest'
import { claudeUsage, codexUsage } from '../src/main/dev-usage.js'

it('does not turn unavailable limits into zero usage', () => {
  expect(codexUsage({ rateLimits: null }).unavailable).toBeTruthy()
  expect(claudeUsage({ rate_limits: null }).unavailable).toBeTruthy()
  expect(codexUsage({ rateLimits: { primary: { usedPercent: null } } }).windows?.[0]?.used).toBeUndefined()
  expect(claudeUsage({ rate_limits: { five_hour: { utilization: null, resets_at: null } } }).windows?.[0]).toMatchObject({ used: undefined, resetsAt: undefined })
})

it('uses provider-supplied window units', () => {
  expect(codexUsage({ rateLimitsByLimitId: { main: { primary: { usedPercent: 35, windowDurationMins: 300, resetsAt: 123 } } } }).windows).toEqual([{ name: 'main · 5h', used: 35, resetsAt: 123000 }])
  expect(claudeUsage({ rate_limits: { five_hour: { utilization: 35, resets_at: '2026-09-20T12:00:00Z' } } }).windows?.[0]?.used).toBe(35)
})

it('omits structural Claude usage fields while preserving unknown real windows', () => {
  expect(claudeUsage({ rate_limits: { limits: {}, spend: { amount: 5 }, seven_day_breakdown: [], five_hour: { utilization: null }, seven_day: { utilization: 100 } } }).windows).toEqual([
    { name: '5-hour limit', used: undefined, resetsAt: undefined },
    { name: 'Weekly limit', used: 100, resetsAt: undefined },
  ])
})
