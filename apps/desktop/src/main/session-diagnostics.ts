import type { ToolSessionJob } from 'core'
import { flog } from './flog.js'

export function logSessionTools(engine: string, job: ToolSessionJob): void {
  const tools = job.tools.map(tool => tool.name)
  flog('session-tools', JSON.stringify({ engine, session: job.sessionKey, tools, toolCount: tools.length, promptChars: job.prompt.length + job.system.length, ...(job.firstCallCount ? { firstCallCount: job.firstCallCount } : {}) }))
}

const callInputs: { maxCallInput: number; ceiling: number }[] = []
export function logCallInputs(engine: string, job: ToolSessionJob, maxCallInput: number): void {
  if (!maxCallInput) return
  flog('session-tools', JSON.stringify({ engine, session: job.sessionKey, firstCallCount: job.firstCallCount, maxCallInput }))
  callInputs.push({ maxCallInput, ceiling: job.inputCeiling ?? Infinity })
}
export function takeCallInputs(): { maxCallInput: number; ceiling: number }[] { return callInputs.splice(0) }
