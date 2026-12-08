import type { Tier } from '../prompt.js'
import type { ReasoningEffort } from './types.js'

export type EngineTierMap = Record<Tier, { model: string; effort: ReasoningEffort }>

export function pickEngineTier(map: EngineTierMap, tier: Tier = 'small', override: { model?: string; effort?: ReasoningEffort } = {}): { model: string; effort: ReasoningEffort } {
  return { model: override.model?.trim() || map[tier].model, effort: override.effort ?? map[tier].effort }
}
