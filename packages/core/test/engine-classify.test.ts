import { describe, expect, it } from 'vitest'
import { classifyEngineError } from '../src/engine/classify.js'
import {
  AuthError,
  collectResult,
  EngineCallError,
  OutageError,
  QuotaError,
  type Engine,
  type EngineCwd,
  type EngineEvent,
} from '../src/engine/types.js'

const CWD = 'workspace' as EngineCwd

function engineOf(events: EngineEvent[]): Engine {
  return {
    id: 'mock',
    detect: async () => ({ installed: true, loggedIn: true }),
    async *run() {
      yield* events
    },
  }
}

describe('classifyEngineError', () => {
  it('tells a plan or period that is used up apart from a request to slow down, for both vendors\' wording', () => {
    for (const said of [
      'Claude AI usage limit reached|1767225600',
      "You've hit your limit · resets 5pm (Asia/Seoul)",
      '5-hour limit reached ∙ resets 3am',
      "You've hit your usage limit. Upgrade to Pro or try again at 3:45 PM.",
      'You exceeded your current quota, please check your plan and billing details. (insufficient_quota, 429)',
      'Your credit balance is too low to access the Anthropic API.',
      'quota exceeded',
    ]) expect(classifyEngineError(said), said).toBe('quota')
    for (const said of [
      'Error: 429 Too Many Requests',
      'rate_limit_error: please slow down',
      'API Error: 429 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed the rate limit for your organization of 40,000 input tokens per minute."}}',
      'exceeded retry limit, last status: 429 Too Many Requests',
      'Rate limit reached for gpt-5 in organization org-x on tokens per min (TPM): Limit 30000, Used 29000. Please try again in 2s.',
    ]) expect(classifyEngineError(said), said).toBe('rate')
  })

  it('reads a dead or missing login as auth', () => {
    expect(classifyEngineError('Invalid API key · Please run /login')).toBe('auth')
    expect(classifyEngineError('claude exited 1: Not logged in', 1)).toBe('auth')
    expect(classifyEngineError('HTTP 401 Unauthorized')).toBe('auth')
    expect(classifyEngineError('OAuth token expired — session expired')).toBe('auth')
  })

  it('reads DNS/TCP/proxy/TLS trouble as network', () => {
    expect(classifyEngineError('getaddrinfo ENOTFOUND api.anthropic.com')).toBe('network')
    expect(classifyEngineError('connect ECONNREFUSED 127.0.0.1:8080')).toBe('network')
    expect(classifyEngineError('unable to verify the first certificate')).toBe('network')
    expect(classifyEngineError('fetch failed')).toBe('network')
  })

  it('reads a call WE ended for slowness as timeout, not crash (RELY-3)', () => {
    expect(classifyEngineError('claude exited null: [engram] timed out after 300000ms', null)).toBe('timeout')
    expect(classifyEngineError('[engram] stalled: no output for 120000ms')).toBe('timeout')
    expect(classifyEngineError('job timeout after 300000ms')).toBe('timeout')
  })

  it('reads a dead or empty process as crash', () => {
    expect(classifyEngineError('[claude] empty engine result')).toBe('crash')
    expect(classifyEngineError("'claude' is not recognized as an internal or external command")).toBe('crash')
    expect(classifyEngineError('claude exited 1: something opaque', 1)).toBe('crash')
  })

  it('falls back to the exit code before giving up', () => {
    expect(classifyEngineError('', 1)).toBe('crash')
    expect(classifyEngineError('something odd happened')).toBe('unknown')
    expect(classifyEngineError('something odd happened', 0)).toBe('unknown')
  })

  it('prefers a limit over auth and auth over network when both appear', () => {
    expect(classifyEngineError('401 unauthorized: rate limit exceeded')).toBe('rate')
    expect(classifyEngineError('fetch failed: 403 unauthorized')).toBe('auth')
  })
})

describe('collectResult carries the kind through as a typed error', () => {
  it('turns a quota event into QuotaError', async () => {
    const engine = engineOf([{ type: 'error', message: 'usage limit reached', kind: 'quota' }])
    await expect(collectResult(engine, { prompt: '', workdir: CWD })).rejects.toBeInstanceOf(QuotaError)
  })

  it('turns an auth event into AuthError — which the runner must not retry', async () => {
    const engine = engineOf([{ type: 'error', message: 'Please run /login', kind: 'auth' }])
    await expect(collectResult(engine, { prompt: '', workdir: CWD })).rejects.toBeInstanceOf(AuthError)
  })

  it('classifies the message when an engine emits a bare error event', async () => {
    const engine = engineOf([{ type: 'error', message: 'HTTP 401 Unauthorized' }])
    await expect(collectResult(engine, { prompt: '', workdir: CWD })).rejects.toBeInstanceOf(AuthError)
  })

  it('keeps network and crash distinguishable instead of flattening them', async () => {
    const net = engineOf([{ type: 'error', message: 'getaddrinfo EAI_AGAIN', kind: 'network' }])
    await expect(collectResult(net, { prompt: '', workdir: CWD })).rejects.toMatchObject({ kind: 'network' })
    const empty = engineOf([{ type: 'result', text: '   ' }])
    await expect(collectResult(empty, { prompt: '', workdir: CWD })).rejects.toMatchObject({ kind: 'crash' })
  })

  it('reads a provider failing on its side as an outage, not a network fault', async () => {
    const cut = engineOf([{ type: 'error', message: 'stream disconnected before completion: stream closed before response.completed' }])
    await expect(collectResult(cut, { prompt: '', workdir: CWD })).rejects.toBeInstanceOf(OutageError)
    expect(classifyEngineError('502 Bad Gateway')).toBe('outage')
    expect(classifyEngineError('The server is overloaded')).toBe('outage')
    expect(classifyEngineError('getaddrinfo ENOTFOUND api.openai.com')).toBe('network')
  })

  it('still throws an EngineCallError for an unrecognisable failure', async () => {
    const engine = engineOf([{ type: 'error', message: 'weird' }])
    await expect(collectResult(engine, { prompt: '', workdir: CWD })).rejects.toBeInstanceOf(EngineCallError)
  })
})
