import type { DevUsage } from '../shared/developers.js'
import { afterFirstClaudeSession, installedClaudeBinary, loadClaudeSdk } from './claude-runtime.js'
import { spawnRuntime, type ProcessClient } from './process-client.js'
import { claudeUsage } from './dev-usage.js'
import type { SdkUserMessage } from './engine-claude-session.js'
import { accountEnvironment, activeAccountProfile } from './account-profiles.js'

type Data = Record<string, unknown>
interface Query extends AsyncIterable<Data> { interrupt(): Promise<unknown>; supportedCommands?(): Promise<{ name: string; description: string }[]>; usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?: (options: { skipBehaviors: boolean }) => Promise<unknown> }
interface Sdk { query(options: { prompt: AsyncIterable<SdkUserMessage>; options: Data }): Query }

export async function claudeProbe<T>(cwd: string, request: (query: Query) => Promise<T>, profile = activeAccountProfile('claude')): Promise<T> {
  const env = accountEnvironment('claude', profile)
  const abort = new AbortController(), processes = new Set<ProcessClient>()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const sdk = await loadClaudeSdk() as Sdk, binary = installedClaudeBinary()
    if (!binary) throw new Error('Connect Claude in AI settings first.')
    await afterFirstClaudeSession()
    timer = setTimeout(() => abort.abort(), 60_000)
    const prompt = (async function* () { await new Promise<void>(resolve => { if (abort.signal.aborted) resolve(); else abort.signal.addEventListener('abort', () => resolve(), { once: true }) }); if (!abort.signal.aborted) yield undefined as never })()
    const query = sdk.query({ prompt, options: { cwd, env, pathToClaudeCodeExecutable: binary, abortController: abort, tools: [], persistSession: false, settingSources: [], strictMcpConfig: true, maxTurns: 1, spawnClaudeCodeProcess: (options: Parameters<typeof spawnRuntime>[0]) => { const child = spawnRuntime({ ...options, killTree: true }); processes.add(child); return child } } })
    return await Promise.race([request(query), new Promise<never>((_, reject) => { if (abort.signal.aborted) reject(new Error('Timed out')); else abort.signal.addEventListener('abort', () => reject(new Error('Timed out')), { once: true }) })])
  }
  finally { clearTimeout(timer); abort.abort(); await Promise.all([...processes].map(child => { child.kill(); return child.waitForClose() })) }
}

export async function claudeAccountUsage(cwd: string, profile = activeAccountProfile('claude')): Promise<DevUsage> {
  try { return await claudeProbe(cwd, async query => {
    await query.supportedCommands?.()
    if (!query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET) return { unavailable: 'This Claude runtime does not report account limits.' }
    return claudeUsage(await query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }))
  }, profile) } catch { return { unavailable: 'Claude account limits could not be refreshed. Check your connection and try again.' } }
}
