import type { DevUsage } from '../shared/developers.js'
import { codexBinary, withHelpersOnPath } from './engine-cloud.js'
import { DevRpc } from './dev-rpc.js'
import { codexUsage } from './dev-usage.js'
import { accountEnvironment, activeAccountProfile } from './account-profiles.js'

async function devProbe(cwd: string, method: string, params: Record<string, unknown>, profile = activeAccountProfile('codex')): Promise<Record<string, unknown>> {
  return withCodex(cwd, profile, rpc => rpc.send(method, params, 30_000))
}

async function withCodex<T>(cwd: string, profile: string, read: (rpc: DevRpc) => Promise<T>): Promise<T> {
  const binary = codexBinary()
  if (!binary) throw new Error('The coding runtime is not available.')
  const rpc = new DevRpc(binary, { cwd, env: withHelpersOnPath(binary, accountEnvironment('codex', profile)) }, () => {}, async () => { throw new Error('Read-only account request.') }, () => {})
  try { await rpc.initialize(); return await read(rpc) }
  finally { await rpc.shutdown() }
}

export async function devAccountUsage(cwd: string, profile = activeAccountProfile('codex')): Promise<DevUsage> {
  try { return codexUsage(await devProbe(cwd, 'account/rateLimits/read', {}, profile)) }
  catch { return { unavailable: 'Account limits could not be refreshed. Check your AI connection and try again.' } }
}
