import { defineConfig } from 'vitest/config'
import { clockedTests } from './scripts/clocked-tests.mjs'

const CLOCKED = clockedTests()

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
          exclude: ['**/node_modules/**', ...CLOCKED],
        },
      },
      {
        test: {
          name: 'timing',
          environment: 'node',
          env: MACHINE,
          testTimeout: 120_000,
          hookTimeout: 120_000,
          include: CLOCKED,
          retry: 2,
        },
      },
    ],
  },
})
