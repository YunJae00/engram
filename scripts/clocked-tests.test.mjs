import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clocked } from './clocked-tests.mjs'

test('a test that sleeps, races or reads the clock, or drives a fake one, is clocked, whatever words it uses', () => {
  const files = {
    '/r/test/nap.test.ts': "import { setTimeout as nap } from 'node:timers/promises'\nawait nap(40)",
    '/r/test/race.test.ts': 'const t0 = performance.now()\nexpect(performance.now() - t0).toBeLessThan(900)',
    '/r/test/drive.test.ts': 'while (!done) await vi.advanceTimersToNextTimerAsync()',
    '/r/test/poll.test.ts': 'const id = setInterval(check, 5)',
    '/r/test/settle.test.ts': 'await runCases(cases, { settleMs: 50 })',
    '/r/test/bound.test.ts': 'await engine.run(job, { timeoutMs: 250 })',
    '/r/test/through.test.ts': "import { later } from './helpers/later.js'",
    '/r/test/helpers/later.ts': 'export const later = () => new Promise(go => setImmediate(go))',
    '/r/test/pinned.test.ts': "vi.useFakeTimers()\nvi.setSystemTime(new Date('2026-01-01'))\nexpect(day()).toBe('목')",
    '/r/test/plain.test.ts': "import { REPO } from './helpers/repo.js'\nexpect(sum(1, 2)).toBe(3)",
    '/r/test/helpers/repo.ts': "export const REPO = '/r'",
  }
  const read = file => files[file.replaceAll('\\', '/')]
  assert.deepEqual(Object.keys(files).filter(file => file.endsWith('.test.ts') && clocked(file, read)).sort(), ['bound', 'drive', 'nap', 'poll', 'race', 'settle', 'through'].map(name => `/r/test/${name}.test.ts`))
})
