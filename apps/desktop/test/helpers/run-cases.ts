import type { Engine } from 'core'
import { runCases as runAll, type EvalCase } from '../../src/main/runner.js'

export const runCases = (cases: EvalCase[], engine: Engine, options: Parameters<typeof runAll>[2]) => runAll(cases, engine, { settleMs: 100, ...options })
