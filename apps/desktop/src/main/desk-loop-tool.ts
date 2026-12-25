import { collectResult, DESK_LOOK_RULES, DESK_PLAN_SCHEMA, extractJson, MODEL_TIER, type AgentTool, type DeskObservation, type DeskSkills, type Engine, type EngineCwd, type ToolSessionCall } from 'core'
import { DESK_LOOK_CALLS, deskLoop, type DeskLoopInputs, type DeskResult } from './desk-loop.js'
import { currentModelCallContext, withModelCallContext } from './model-call-metrics.js'

export const USE_APP = 'use_app'
export type DeskPlanner = (prompt: string, signal: AbortSignal, heard?: (soFar: string) => void) => Promise<string>
export const vendorPlan = (engine: Engine, workdir: EngineCwd): DeskPlanner => (prompt, signal, heard) => collectResult(engine, { prompt, tier: MODEL_TIER.hands, jsonSchema: DESK_PLAN_SCHEMA, workdir, signal }, heard)
export const startedNothing = (result: string): boolean => { try { const said = JSON.parse(result) as Partial<DeskResult>; return said.status === 'blocked' && !said.steps?.length } catch { return true } }
const HELPER_MISSING = JSON.stringify({ status: 'blocked', reason: 'helper_missing', delivery: 'not_delivered' })

export interface UseAppInputs {
  channel: string
  tools: readonly AgentTool[]
  engine: Engine
  available(): boolean
  plan: DeskPlanner
  workdir: EngineCwd
  observation(snapshot: string): DeskObservation | undefined
  windows: DeskLoopInputs['windows']
  readable?(): Promise<boolean>
  said(signal: AbortSignal): Promise<void>
  sound(signal: AbortSignal): Promise<void>
  step(line: string): void
  skills: DeskSkills
  ended(result: DeskResult): void
  language?: string
}

export function useAppTool(inputs: UseAppInputs): AgentTool {
  return {
    name: USE_APP, acts: false, effect: 'act',
    description: 'Do a task in a non-Office app on this computer. Returns what it did, what it shows and what is left.',
    argsSchema: { type: 'object', additionalProperties: false, required: ['goal'], properties: { app: { type: 'string', maxLength: 80 }, goal: { type: 'string', maxLength: 600 } } },
    async run(args, context) {
      context.signal?.throwIfAborted()
      const goal = typeof args['goal'] === 'string' ? args['goal'].trim() : ''
      const app = typeof args['app'] === 'string' && args['app'].trim() ? args['app'].trim().slice(0, 80) : undefined
      if (!goal || goal.length > 600 || Object.keys(args).some(key => key !== 'goal' && key !== 'app')) return 'use_app takes goal and an optional app name.'
      if (!inputs.available()) return HELPER_MISSING
      const result = await withModelCallContext(currentModelCallContext() ?? { channel: inputs.channel, purpose: 'task' }, () => deskLoop({
        goal, ...app ? { app } : {}, tools: inputs.tools, context,
        plan: async (prompt, signal, heard) => extractJson(await inputs.plan(prompt, signal, heard)),
        ...inputs.engine.vision && inputs.engine.runTools ? { look: async (prompt: string, calls: ToolSessionCall[], signal: AbortSignal) => {
          const session = await inputs.engine.runTools!({ system: DESK_LOOK_RULES, prompt, tools: calls, maxCalls: DESK_LOOK_CALLS, tier: MODEL_TIER.build, workdir: inputs.workdir, signal })
          if (session.error) throw new Error(session.error)
          return extractJson(session.answer)
        } } : {},
        observation: inputs.observation, windows: async () => { const listed = await inputs.windows(); return !inputs.readable || await inputs.readable() ? listed : listed.map(one => ({ name: one.name })) }, said: inputs.said, sound: inputs.sound, step: (kind, app) => inputs.step(`desk_${kind}: ${app}`), skills: inputs.skills,
      }))
      inputs.ended(result)
      return JSON.stringify(inputs.language ? { ...result, personWritesIn: inputs.language } : result)
    },
  }
}
