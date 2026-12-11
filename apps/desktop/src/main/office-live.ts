import { officeTools, type AgentTool, type OfficeOp } from 'core'
import type { officeApps } from './office-host.js'

export interface OfficePort {
  apps: typeof officeApps
  run(lane: string, op: OfficeOp, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>
}

let workQueue: Promise<unknown> = Promise.resolve()
export function officeAgentTools(lane: string, builds: AgentTool[], office: OfficePort): AgentTool[] {
  const apps = office.apps()
  if (!apps) return []
  const tools = officeTools({ run: async (op, args, signal) => {
    const run = () => office.run(lane, op, args, signal)
    const next = workQueue.then(run, run)
    workQueue = next.catch(() => undefined)
    return next
  } }).map(tool => ({ ...tool, buildOnly: true as const }))
  return tools.flatMap(tool => tool.name === 'word_write' || tool.name === 'ppt_build' ? builds.filter(build => build.name === tool.name) : [tool]).filter((tool) => {
    if (tool.name.startsWith('excel_')) return apps.excel
    if (tool.name.startsWith('outlook_')) return apps.outlook
    if (tool.name.startsWith('word_')) return apps.word
    if (tool.name.startsWith('ppt_')) return apps.powerpoint
    return false
  })
}
