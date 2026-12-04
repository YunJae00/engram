import type { ToolSessionJob } from 'core'
import { flog } from './flog.js'

export function logSessionTools(engine: string, job: ToolSessionJob): void {
  const tools = job.tools.map(tool => tool.name)
  flog('session-tools', JSON.stringify({ engine, session: job.sessionKey, tools, toolCount: tools.length, promptChars: job.prompt.length + job.system.length }))
}
