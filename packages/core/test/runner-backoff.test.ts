import { beforeEach, describe, expect, it } from 'vitest'
import { EngineBackoff } from '../src/engine/backoff.js'
import type { Engine, EngineEvent } from '../src/engine/types.js'
import { JobRunner, type JobSpec } from '../src/jobs/runner.js'
import { initVault, type VaultPaths } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'

const T = 1_753_900_000_000

let paths: VaultPaths
beforeEach(async () => {
  paths = await initVault(await tmpVaultRoot('backoff'), { git: false })
})

const job = (inputKey: string): JobSpec => ({
  kind: 'J2',
  inputKey,
  instruction: 'x',
  prompt: `JOB: default\n${inputKey}`,
  apply: async () => ['ok'],
})

function quotaEngine(message: string, retryAfterMs?: number): Engine & { calls: number } {
  const engine = {
    id: 'mock' as const,
    calls: 0,
    detect: async () => ({ installed: true, loggedIn: true }),
    async *run(): AsyncIterable<EngineEvent> {
      engine.calls += 1
      yield { type: 'error', message, kind: 'quota', retryAfterMs }
    },
  }
  return engine
}

describe('the shared quota gate', () => {
  it('a quota halt carries the CLI retry-after out on the report', async () => {
    const engine = quotaEngine('429 rate limit — retry after 600 seconds', 600_000)
    const runner = new JobRunner(paths, [engine], { retryDelayMs: 0 })
    const report = await runner.runAll([job('a'), job('b'), job('c')])
    expect(engine.calls).toBe(1)
    expect(report.haltReason).toBe('quota')
    expect(report.quotaRetryAfterMs).toBe(600_000)
  })

  it('the gate opens by clock and closes only on success', () => {
    const backoff = new EngineBackoff(() => 0)
    backoff.noteQuota(undefined, T)
    const first = backoff.blockedMs(T)
    expect(first).toBe(5 * 60_000)
    expect(backoff.blockedMs(T + first + 1)).toBe(0)
    backoff.noteQuota(undefined, T)
    backoff.noteOk()
    expect(backoff.blockedMs(T)).toBe(0)
  })

  it('an outage waits a minute, then longer, and a success clears it', () => {
    const backoff = new EngineBackoff(() => 1)
    backoff.noteOutage(T)
    expect(backoff.blockedMs(T)).toBe(60_000)
    backoff.noteOutage(T)
    expect(backoff.blockedMs(T)).toBe(120_000)
    for (let i = 0; i < 10; i++) backoff.noteOutage(T)
    expect(backoff.blockedMs(T)).toBe(10 * 60_000)
    backoff.noteOk()
    backoff.noteOutage(T)
    expect(backoff.blockedMs(T)).toBe(60_000)
  })

  it('repeat quotas back off exponentially, capped, and extension never shortens', () => {
    const backoff = new EngineBackoff(() => 1)
    backoff.noteQuota(undefined, T)
    const one = backoff.blockedMs(T)
    backoff.noteQuota(undefined, T)
    const two = backoff.blockedMs(T)
    expect(two).toBeGreaterThan(one)
    for (let i = 0; i < 10; i++) backoff.noteQuota(undefined, T)
    expect(backoff.blockedMs(T)).toBeLessThanOrEqual(60 * 60_000)
    const armed = backoff.blockedMs(T)
    backoff.noteQuota(1_000, T)
    expect(backoff.blockedMs(T)).toBe(armed)
  })
})

describe('recorded retry time', () => {
  it('keeps the structured delay independent of the error message', async () => {
    const first = quotaEngine('all good', 600_000)
    const second = quotaEngine('retry after 3600 seconds', 600_000)
    const a = await new JobRunner(paths, [first], { retryDelayMs: 0 }).runAll([job('a')])
    const b = await new JobRunner(paths, [second], { retryDelayMs: 0 }).runAll([job('b')])
    expect(a.quotaRetryAfterMs).toBe(600_000)
    expect(b.quotaRetryAfterMs).toBe(600_000)
  })
})
