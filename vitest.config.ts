import { defineConfig } from 'vitest/config'
import { realProcessTests, TEST_TIMEOUT_MS } from './scripts/clocked-tests.mjs'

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
          testTimeout: TEST_TIMEOUT_MS,
          hookTimeout: TEST_TIMEOUT_MS,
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
          env: { ...MACHINE, ENGRAM_REAL_PROCESS_TESTS: '1' },
          testTimeout: TEST_TIMEOUT_MS,
          hookTimeout: TEST_TIMEOUT_MS,
          setupFiles: SETUP,
          include: REAL_PROCESS,
        },
      },
    ],
  },
})
