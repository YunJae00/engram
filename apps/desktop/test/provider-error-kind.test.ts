import { expect, it } from 'vitest'
import { EngineCallError, runToolSession, type Engine, type EngineCwd } from 'core'
import { providerErrorKind } from '../src/main/usage-limit.js'
import { fakeClock } from './helpers/fake-clock.js'

it.each([
  [{ status: 401 }, 'auth'], [{ status: 403 }, 'auth'], [{ status: 429 }, 'rate'], [{ status: 402 }, 'quota'], [{ status: 503 }, 'outage'],
  [{ code: 'authentication_failed' }, 'auth'], [{ code: 'unauthorized' }, 'auth'],
  [{ code: 'billing_error' }, 'quota'], [{ code: 'rate_limit' }, 'rate'], [{ code: 'usageLimitExceeded' }, 'quota'], [{ code: 'server_error' }, 'outage'],
  [{ code: { httpConnectionFailed: { httpStatusCode: 429 } } }, 'rate'],
  [{ said: 'Invalid API key · Please run /login' }, 'auth'], [{ said: "You've hit your usage limit" }, 'quota'],
  [{ status: 429, said: 'please log in' }, 'rate'], [{ code: 'rate_limit', said: 'not logged in' }, 'rate'],
  [{ code: 'rate_limit', said: 'Claude AI usage limit reached|1767225600' }, 'quota'], [{ status: 429, said: 'You exceeded your current quota (insufficient_quota)' }, 'quota'],
] as const)('classifies a trusted provider status, code or its own error line: %j is %s', (error, kind) => {
  expect(providerErrorKind(error)).toBe(kind)
})

it('never lets words that are not the provider\'s own error line pick a class', () => {
  expect(providerErrorKind({})).toBe('unknown')
  expect(providerErrorKind({ status: null, code: undefined })).toBe('unknown')
  expect(providerErrorKind({ code: 'the quota of visitors per day is 429, log in to book' })).toBe('unknown')
})

it('carries the adapter\'s class to the caller as a typed error, whatever the message says', async () => {
  fakeClock()
  const engine = (errorKind: 'auth' | 'quota' | 'unknown', error: string) => ({ runTools: async () => ({ answer: '', error, errorKind }) }) as unknown as Engine
  const run = (errorKind: 'auth' | 'quota' | 'unknown', error: string) => runToolSession({ engine: engine(errorKind, error), workdir: 'C:/tmp' as EngineCwd, tools: [] }, '박물관 휴관일 알려줘', { session: 'bot-1', history: [] }).catch((caught: unknown) => caught)
  expect(await run('auth', 'session ended')).toMatchObject({ kind: 'auth' })
  expect(await run('quota', 'try later')).toMatchObject({ kind: 'quota' })
  const plain = await run('unknown', 'The visitor quota is full; please log in again tomorrow')
  expect(plain).toBeInstanceOf(EngineCallError)
  expect(plain).toMatchObject({ kind: 'unknown' })
  const untyped = await runToolSession({ engine: { runTools: async () => ({ answer: '', error: 'API Error: 429 rate_limit_error' }) } as unknown as Engine, workdir: 'C:/tmp' as EngineCwd, tools: [] }, '박물관 휴관일 알려줘', { session: 'bot-1', history: [] }).catch((caught: unknown) => caught)
  expect(untyped).toMatchObject({ kind: 'rate' })
})
