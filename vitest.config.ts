import { defineConfig } from 'vitest/config'

const TIMING_SENSITIVE = [
  'apps/desktop/test/c12a-runner.test.ts',
  'apps/desktop/test/c13a-runner.test.ts',
  'apps/desktop/test/friend-answer.test.ts',
  'apps/desktop/test/friend-ask.test.ts',
  'apps/desktop/test/process-client.test.ts',
  'apps/desktop/test/runner.test.ts',
  'apps/desktop/test/runtime-boundary.test.ts',
  'apps/desktop/test/stack16-merge.test.ts',
  'apps/desktop/test/team-assign-sources.test.ts',
  'apps/desktop/test/team-runner.test.ts',
  'packages/core/test/engine-timeout.test.ts',
  'packages/core/test/reaper.test.ts',
  'packages/core/test/spawn-argv-guard.test.ts',
  'packages/core/test/spawn-lifecycle.test.ts',
]

const MACHINE = { TZ: 'Asia/Seoul' }

export default defineConfig({
  test: {
    maxWorkers: process.env['CI'] ? 4 : 2,
    minWorkers: 1,
    projects: [
      {
        test: {
          name: 'unit',
          environment: 'node',
          env: MACHINE,
          testTimeout: 120_000,
          hookTimeout: 120_000,
          include: [
            'packages/*/src/**/*.test.ts',
            'packages/*/test/**/*.test.ts',
            'apps/desktop/test/**/*.test.ts',
            'orchestration/**/*.test.mjs',
          ],
          exclude: ['**/node_modules/**', ...TIMING_SENSITIVE],
        },
      },
      {
        test: {
          name: 'timing',
          environment: 'node',
          env: MACHINE,
          testTimeout: 120_000,
          hookTimeout: 120_000,
          include: TIMING_SENSITIVE,
          retry: 2,
        },
      },
    ],
  },
})
