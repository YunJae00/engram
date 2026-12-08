import { resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
const send = vi.hoisted(() => vi.fn())
const shutdown = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('../src/main/engine-cloud.js', () => ({ codexBinary: () => 'fixture', withHelpersOnPath: () => ({}) }))
vi.mock('../src/main/account-profiles.js', () => ({ accountEnvironment: () => ({}), activeAccountProfile: () => 'system' }))
vi.mock('../src/main/dev-rpc.js', () => ({ DevRpc: class { initialize = async () => {}; send = send; shutdown = shutdown } }))
import { devAccountUsage } from '../src/main/dev-catalog.js'

it('reads Codex account limits through one read-only request and closes the runtime', async () => {
  send.mockResolvedValueOnce({ rateLimits: { primary: { usedPercent: 40, windowDurationMins: 300 } } })
  const usage = await devAccountUsage(resolve('tmp/project'))
  expect(send).toHaveBeenCalledWith('account/rateLimits/read', {}, 30_000)
  expect(usage.windows?.[0]).toMatchObject({ name: 'Account · 5h', used: 40 })
  expect(shutdown).toHaveBeenCalledTimes(1)
})

it('says the limits could not be refreshed when the runtime fails, and still closes it', async () => {
  send.mockRejectedValueOnce(new Error('offline'))
  expect((await devAccountUsage(resolve('tmp/project'))).unavailable).toMatch(/could not be refreshed/)
  expect(shutdown).toHaveBeenCalledTimes(2)
})
