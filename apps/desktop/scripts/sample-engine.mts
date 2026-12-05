import { registerHooks } from 'node:module'
import type { Engine, EngineEvent, EngineJobInput } from 'core'
import { ClaudeEngine, closeVoices } from '../src/main/engine-claude.js'
import { resolveRunnerEngine } from './runner-engine.mts'
import { runnerUserData } from './runner-electron.mts'
import { runtimeInputs } from '../src/main/runner.js'

registerHooks({ resolve(specifier, context, nextResolve) { return specifier === 'electron' ? { url: new URL('./sample-electron.mts', import.meta.url).href, shortCircuit: true } : nextResolve(specifier, context) } })

export interface SampleEngine { engine: Engine; last: () => { raw: string | null; job: EngineJobInput | null }; reset: () => void; close: () => void; name: string }

export async function sampleEngine(): Promise<SampleEngine> {
  const selected = resolveRunnerEngine()
  const home = process.env['ENGRAM_RUNNER_RUNTIME']
  if (selected === 'claude' && !home) { console.error('Set ENGRAM_RUNNER_RUNTIME to a Claude runtime folder.'); process.exit(2) }
  const inputs = selected === 'claude' ? runtimeInputs(home!) : undefined
  const codex = selected === 'codex' ? await import('../src/main/engine-codex.js') : undefined
  if (codex) { const { initializeAccountProfiles } = await import('../src/main/account-profiles.js'); await initializeAccountProfiles(runnerUserData) }
  const inner: Engine = inputs ? new ClaudeEngine(inputs, process.env['ENGRAM_RUNNER_PROFILE'] ?? 'system') : new codex!.CodexEngine(process.env['ENGRAM_RUNNER_PROFILE'] || undefined)
  let raw: string | null = null, job: EngineJobInput | null = null
  const engine = Object.create(inner) as Engine
  engine.run = async function* (input: EngineJobInput): AsyncIterable<EngineEvent> {
    job = input
    let tokens = ''
    for await (const event of inner.run(input)) {
      if (event.type === 'token') tokens += event.text
      if (event.type === 'result') raw = event.text
      yield event
    }
    raw ??= tokens
  }
  return {
    engine, name: selected,
    last: () => ({ raw, job }),
    reset: () => { raw = null; job = null },
    close: () => { if (inputs) { inputs.sessions.closeAll(); closeVoices(inputs) } else codex!.closeCodexSessions() },
  }
}
