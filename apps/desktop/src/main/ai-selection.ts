import { holdModelTaskEngine } from './model-call-gate.js'
import { createEngine, type CloudEngineId, type Engine, type ReasoningEffort } from 'core'
import { loadSettings, updateSettings } from './settings.js'
import type { AppSettingsDto } from '../shared/types.js'

export function aiSelection(settings: AppSettingsDto, scope: string) {
  return settings.aiSelections?.[scope] ?? {
    engine: settings.defaultEngine,
    model: modelOf(settings, settings.defaultEngine),
    effort: settings.defaultEngine === 'claude' ? settings.claudeEffort : settings.codexEffort,
  }
}

export const modelOf = (settings: Pick<AppSettingsDto, 'claudeModel' | 'codexModel'>, id: CloudEngineId): string => (id === 'claude' ? settings.claudeModel : settings.codexModel) ?? ''

export const engineOrder = (settings: Pick<AppSettingsDto, 'defaultEngine'>): [CloudEngineId, CloudEngineId] =>
  [settings.defaultEngine, settings.defaultEngine === 'claude' ? 'codex' : 'claude']

export function withModel(engine: Engine, model: string, effort?: ReasoningEffort): Engine {
  holdModelTaskEngine(engine.id)
  const selected: Engine = Object.create(engine) as Engine
  selected.detect = () => engine.detect()
  selected.run = job => engine.run({ ...job, model, effort })
  if (engine.runTools) selected.runTools = job => engine.runTools!({ ...job, model, effort: job.effort ?? effort })
  return selected
}

export async function rememberSelections(scopes: string[]): Promise<void> {
  const settings = await loadSettings()
  if (scopes.every(scope => settings.aiSelections[scope])) return
  await updateSettings(held => ({ ...held, aiSelections: {
    ...held.aiSelections,
    ...Object.fromEntries(scopes.map(scope => [scope, aiSelection(held, scope)])),
  } }))
}

const limitedUntil = new Map<string, number>()
export function noteLimited(id: string, scope: string, retryAfterMs?: number, now = Date.now()): void {
  if (retryAfterMs && retryAfterMs > 0) limitedUntil.set(`${scope}:${id}`, now + retryAfterMs)
}
export const limitedAt = (id: string, scope: string): number | undefined => limitedUntil.get(`${scope}:${id}`)
export const isLimited = (id: string, scope: string, now = Date.now()): boolean => (limitedUntil.get(`${scope}:${id}`) ?? 0) > now
export const brainName = (id: string): string => id === 'claude' ? 'Claude' : id === 'codex' ? 'ChatGPT' : id

export async function chatEngine(engines: Engine[]): Promise<Engine | undefined> {
  if (process.env['ENGRAM_ENGINE'] === 'none') return undefined
  if (process.env['ENGRAM_ENGINE'] === 'mock') return engines.find(engine => engine.id === 'mock')
  for (const id of engineOrder(await loadSettings())) {
    const engine = createEngine(id)
    const status = await engine.detect()
    if (status.loggedIn || status.conclusive === false) { holdModelTaskEngine(id); return engine }
  }
  return undefined
}
