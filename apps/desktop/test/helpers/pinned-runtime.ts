import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { it } from 'vitest'
import { allowance } from './fake-clock.js'
import { REPO } from './repo.js'

export const CLAUDE_RUNTIME = process.env['ENGRAM_CLAUDE_RUNTIME_HOME'] ?? resolve(REPO, '../../../local-testers/seed/runtimes/claude/0.3.272')
const present = existsSync(join(CLAUDE_RUNTIME, 'sdk', 'sdk.mjs'))
if (!present) console.warn(`skipped: the pinned Claude runtime is not at ${CLAUDE_RUNTIME}`)
export const withClaudeRuntime = it.skipIf(!present)
export const withPosixProcessGroups = it.skipIf(process.platform === 'win32')
export const runtimeMs = (ms: number): number => { allowance(); return process.env['CI'] ? ms * 4 : ms }
