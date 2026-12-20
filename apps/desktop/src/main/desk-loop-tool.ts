import { collectResult, DESK_LOOK_RULES, DESK_PLAN_SCHEMA, extractJson, MODEL_TIER, type AgentTool, type DeskObservation, type DeskSkills, type Engine, type EngineCwd, type ToolSessionCall } from 'core'
import { DESK_LOOK_CALLS, deskLoop, type DeskResult } from './desk-loop.js'

export const USE_APP = 'use_app'

export interface UseAppInputs {
  tools: readonly AgentTool[]
  engine: Engine
  workdir: EngineCwd
  observation(snapshot: string): DeskObservation | undefined
  windows(): Promise<string[]>
  said(signal: AbortSignal): Promise<void>
  skills: DeskSkills
  ended(result: DeskResult): void
}

export function useAppTool(inputs: UseAppInputs): AgentTool {
  return {
    name: USE_APP, acts: false, effect: 'act',
    description: 'Do a task in an app on this computer. Returns what was done, what the app shows now and what is left.',
    argsSchema: { type: 'object', additionalProperties: false, required: ['goal'], properties: { app: { type: 'string', maxLength: 80 }, goal: { type: 'string', maxLength: 600 } } },
    async run(args, context) {
      context.signal?.throwIfAborted()
      const goal = typeof args['goal'] === 'string' ? args['goal'].trim() : ''
      const app = typeof args['app'] === 'string' && args['app'].trim() ? args['app'].trim().slice(0, 80) : undefined
      if (!goal || goal.length > 600 || Object.keys(args).some(key => key !== 'goal' && key !== 'app')) return 'use_app takes goal and an optional app name.'
      const result = await deskLoop({
        goal, ...app ? { app } : {}, tools: inputs.tools, context,
        plan: async (prompt, signal) => extractJson(await collectResult(inputs.engine, { prompt, tier: MODEL_TIER.hands, jsonSchema: DESK_PLAN_SCHEMA, workdir: inputs.workdir, signal })),
        ...inputs.engine.vision && inputs.engine.runTools ? { look: async (prompt: string, calls: ToolSessionCall[], signal: AbortSignal) => {
          const session = await inputs.engine.runTools!({ system: DESK_LOOK_RULES, prompt, tools: calls, maxCalls: DESK_LOOK_CALLS, tier: MODEL_TIER.build, workdir: inputs.workdir, signal })
          if (session.error) throw new Error(session.error)
          return extractJson(session.answer)
        } } : {},
        observation: inputs.observation, windows: inputs.windows, said: inputs.said, skills: inputs.skills,
      })
      inputs.ended(result)
      return JSON.stringify(result)
    },
  }
}
