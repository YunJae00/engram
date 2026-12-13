import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { engineFailureKind } from '../src/engine/classify.js'
import { AuthError, collectResult, EngineCallError, OutageError, QuotaError, type Engine, type EngineCwd, type EngineErrorKind, type EngineEvent } from '../src/engine/types.js'

const CWD = 'workspace' as EngineCwd

function engineOf(events: EngineEvent[]): Engine {
  return { id: 'mock', detect: async () => ({ installed: true, loggedIn: true }), async *run() { yield* events } }
}

describe('typed engine failures', () => {
  it('never branches on exception message words in the answering path', () => {
    for (const path of ['../src/engine/classify.ts', '../src/engine/types.ts', '../src/engine/pace.ts', '../src/agent-session.ts', '../../../apps/desktop/src/main/engine-claude.ts', '../../../apps/desktop/src/main/engine-codex.ts', '../../../apps/desktop/src/main/run-text.ts', '../../../apps/desktop/src/main/setup-connection.ts', '../../../apps/desktop/src/main/usage-limit.ts', '../../../apps/desktop/src/main/ipc.ts']) {
      const source = readFileSync(new URL(path, import.meta.url), 'utf8')
      expect(source).not.toMatch(/classifyEngineError\(|cloudErrorKind\((?:message|said|result\.error|error\.message)\)/)
      expect(source).not.toMatch(/parseRetryAfterMs|claudeRetryAfterMs/)
      expect(source).not.toMatch(/\b(?:test|includes|startsWith|match)\(\s*(?:error|err|failure|result)\.message\b/)
    }
  })
  it.each([
    [{ status: 401 }, 'auth'], [{ statusCode: 403 }, 'auth'], [{ status: 429 }, 'quota'],
    [{ status: 500 }, 'outage'], [{ status: 502 }, 'outage'], [{ status: 503 }, 'outage'], [{ status: 504 }, 'outage'],
    [{ code: 'ETIMEDOUT' }, 'timeout'], [{ code: 'ENOTFOUND' }, 'network'], [{ code: 'EAI_AGAIN' }, 'network'],
    [{ code: 'ECONNREFUSED' }, 'network'], [{ code: 'ECONNRESET' }, 'network'],
    [{ kind: 'crash' }, 'crash'], [{ status: 418 }, 'unknown'], [{}, 'unknown'],
  ] as const)('classifies structured cause %j as %s', (cause, kind) => {
    expect(engineFailureKind(cause)).toBe(kind)
  })

  it('ignores words in an exception message', () => {
    for (const words of ['401 unauthorized', 'rate limit exceeded', 'timed out', 'network error']) expect(engineFailureKind(new Error(words))).toBe('unknown')
  })

  it.each([
    ['quota', QuotaError], ['auth', AuthError], ['outage', OutageError], ['network', EngineCallError], ['timeout', EngineCallError], ['crash', EngineCallError],
  ] as const)('carries a %s event as a typed error', async (kind, expected) => {
    const engine = engineOf([{ type: 'error', message: 'provider said something', kind: kind as EngineErrorKind }])
    await expect(collectResult(engine, { prompt: '', workdir: CWD })).rejects.toBeInstanceOf(expected)
  })

  it('does not infer authorization from a bare error message', async () => {
    const engine = engineOf([{ type: 'error', message: 'HTTP 401 Unauthorized' }])
    await expect(collectResult(engine, { prompt: '', workdir: CWD })).rejects.toMatchObject({ kind: 'unknown' })
  })

  it('records an empty result as a crash', async () => {
    const engine = engineOf([{ type: 'result', text: '   ' }])
    await expect(collectResult(engine, { prompt: '', workdir: CWD })).rejects.toMatchObject({ kind: 'crash' })
  })
})
