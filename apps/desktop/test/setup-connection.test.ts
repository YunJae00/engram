import { beforeEach, expect, it, vi } from 'vitest'
import { engineBackoff, engineCwd, type Engine, type EngineJobInput } from 'core'

const fake = vi.hoisted(() => ({ ok: vi.fn(), failure: vi.fn(), forget: vi.fn(), profile: 'system' }))
vi.mock('../src/main/engine-health.js', () => ({ markEngineOk: fake.ok, noteEngineFailure: fake.failure }))
vi.mock('../src/main/engine-cloud.js', () => ({ cloudEngine: () => ({ forgetStatus: fake.forget }) }))
vi.mock('../src/main/account-profiles.js', () => ({ activeAccountProfile: () => fake.profile }))
import { verifySetupConnection } from '../src/main/setup-connection.js'
import { fakeClock } from './helpers/fake-clock.js'

beforeEach(() => { fakeClock() })

const cwd = engineCwd({ workspace: 'tmp/connection-fixture', privateDir: '' })
beforeEach(() => { vi.clearAllMocks(); fake.profile = 'system'; engineBackoff.noteOk() })
function fixture(detection = { installed: true, loggedIn: true, conclusive: true }, outcome = 'ok') {
  const jobs: EngineJobInput[] = []
  const engine: Engine = { id: 'codex', detect: vi.fn(async () => detection), async *run(job) {
    jobs.push(job)
    if (outcome === 'auth' || outcome === 'quota') yield { type: 'error', kind: outcome, message: 'Fixture rejection' }
    else yield { type: 'result', text: outcome === 'empty' ? '' : 'OK' }
  } }
  return { engine, jobs }
}

it('requires a live response without sending user content or enabling tools', async () => {
  const { engine, jobs } = fixture()
  await verifySetupConnection(engine, cwd)
  expect(fake.forget).toHaveBeenCalledOnce()
  expect(jobs).toHaveLength(1)
  expect(jobs[0]).toMatchObject({ workdir: cwd, timeoutMs: 60000 })
  expect(jobs[0]).not.toHaveProperty('maxTokens')
  expect(jobs[0]!.prompt).toBe('Connection check only. Reply with OK. Do not use tools or read files.')
  expect(fake.ok).toHaveBeenCalledWith('codex', 'system')
})

it.each([
  { installed: false, loggedIn: false, conclusive: true },
  { installed: true, loggedIn: false, conclusive: true },
])('never proceeds with absent or explicitly signed-out authentication', async detection => {
  const { engine, jobs } = fixture(detection)
  await expect(verifySetupConnection(engine, cwd)).rejects.toThrow('not verified')
  expect(jobs).toHaveLength(0); expect(fake.ok).not.toHaveBeenCalled()
})

it.each([true, false])('tests the real request when authentication metadata is inconclusive (%s)', async loggedIn => {
  const { engine, jobs } = fixture({ installed: true, loggedIn, conclusive: false })
  await verifySetupConnection(engine, cwd)
  expect(jobs).toHaveLength(1)
  expect(fake.ok).toHaveBeenCalledWith('codex', 'system')
})

it('does not trust an inconclusive login if the real request is rejected', async () => {
  const { engine } = fixture({ installed: true, loggedIn: false, conclusive: false }, 'auth')
  await expect(verifySetupConnection(engine, cwd)).rejects.toThrow('Sign in again')
  expect(fake.ok).not.toHaveBeenCalled()
})

it.each(['auth', 'quota', 'empty'])('rejects unusable live requests rather than trusting local sign-in (%s)', async outcome => {
  const { engine } = fixture(undefined, outcome)
  await expect(verifySetupConnection(engine, cwd)).rejects.toThrow(outcome === 'auth' ? 'Sign in again' : outcome === 'quota' ? 'limited this request' : 'did not answer')
  expect(fake.ok).not.toHaveBeenCalled(); expect(fake.failure).toHaveBeenCalledOnce()
})

it('does not spend usage when canceled before the check', async () => {
  const { engine, jobs } = fixture()
  await expect(verifySetupConnection(engine, cwd, AbortSignal.abort())).rejects.toThrow()
  expect(engine.detect).not.toHaveBeenCalled(); expect(jobs).toHaveLength(0)
})

it('stops waiting even if a broken runtime ignores cancellation', async () => {
  const { engine } = fixture()
  engine.run = vi.fn(async function* () { await new Promise<void>(() => undefined); yield { type: 'result', text: 'late' } })
  const abort = new AbortController()
  const pending = verifySetupConnection(engine, cwd, abort.signal)
  const rejected = expect(pending).rejects.toThrow()
  await vi.waitFor(() => expect(engine.run).toHaveBeenCalledOnce())
  abort.abort(); await rejected
  expect(fake.ok).not.toHaveBeenCalled()
  expect(fake.failure).not.toHaveBeenCalled()
})

it('does not confirm an account that changed while its request was running', async () => {
  const { engine } = fixture()
  engine.run = async function* () { fake.profile = 'other'; yield { type: 'result', text: 'OK' } }
  await expect(verifySetupConnection(engine, cwd)).rejects.toThrow('account changed')
  expect(fake.ok).not.toHaveBeenCalled()
})

it('does not clear a limit when the selected model changes during verification', async () => {
  const { engine } = fixture()
  engineBackoff.noteQuota(60000)
  await expect(verifySetupConnection(engine, cwd, undefined, async () => { throw new Error('Selection changed') })).rejects.toThrow('Selection changed')
  expect(fake.ok).not.toHaveBeenCalled()
  expect(fake.failure).not.toHaveBeenCalled()
  expect(engineBackoff.blockedMs()).toBeGreaterThan(0)
})

it('clears a previous quota gate only after a successful real request', async () => {
  engineBackoff.noteQuota(60000)
  await verifySetupConnection(fixture().engine, cwd)
  expect(engineBackoff.blockedMs()).toBe(0)
  expect(fake.ok).toHaveBeenCalledOnce()
})
