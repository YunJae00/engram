import { defineConfig } from 'vitest/config'
import { realProcessTests } from './scripts/clocked-tests.mjs'

const REAL_PROCESS = realProcessTests()

const SETUP = ['apps/desktop/test/helpers/fake-clock.ts']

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
          setupFiles: SETUP,
          exclude: ['**/node_modules/**', ...REAL_PROCESS],
        },
      },
      {
        test: {
          name: 'timing',
          environment: 'node',
          env: MACHINE,
          testTimeout: 120_000,
          hookTimeout: 120_000,
          setupFiles: SETUP,
          include: REAL_PROCESS,
        },
      },
    ],
  },
})
