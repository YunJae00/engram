import { DESK_PLAN_SCHEMA, EngineCallError, MODEL_TIER, pickEngineTier, type Engine, type EngineCwd } from 'core'
import { vendorPlan, type DeskPlanner } from './desk-loop-tool.js'
import { connectionFetch, handsConnection } from './brain-connections.js'
import { claudeTiers } from './engine-claude.js'
import { CODEX_TIER, restoredText, strictSchema } from './engine-codex.js'
import { directRun } from './engine-direct.js'

export function handsPlan(engine: Engine, workdir: EngineCwd, own: typeof handsConnection = handsConnection, fetchImpl: typeof fetch = connectionFetch): DeskPlanner {
  const vendor = vendorPlan(engine, workdir)
  return async (prompt, signal, heard) => {
    const direct = own()
    if (!direct) return vendor(prompt, signal, heard)
    const codex = direct.wire === 'codex'
    const { effort } = pickEngineTier(codex ? CODEX_TIER : claudeTiers(), MODEL_TIER.hands)
    for await (const event of directRun({ provider: direct.wire, connection: direct, model: direct.model, effort, prompt, schema: codex ? strictSchema(DESK_PLAN_SCHEMA) as object : DESK_PLAN_SCHEMA, signal }, fetchImpl)) {
      if (event.type === 'result') return codex ? restoredText(event.text, DESK_PLAN_SCHEMA) : event.text
      if (event.type === 'error') throw new EngineCallError(event.message, event.kind ?? 'unknown')
    }
    throw new EngineCallError('The planning model returned nothing.', 'crash')
  }
}
