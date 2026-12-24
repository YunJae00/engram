import type { AgentTool } from 'core'
import { systemVolumeTool } from './desktop-volume.js'
import type { DeskPort } from './desktop-agent.js'

type AgentToolContext = Parameters<AgentTool['run']>[1]
export interface DesktopActionContext extends AgentToolContext {
  approveComputerControl?(lane: string): Promise<boolean>
  approveAppAction?(app: string, control: string, snapshot: string, scope?: string, shown?: { app?: string; sending?: string }): Promise<boolean>
}

export interface Consent {
  ask?: (what: { words: string; url: string; scope?: string }) => Promise<'approve' | 'always' | 'cancel' | 'later'>
}

export function desktopOptIn(tools: AgentTool[], consent: Consent, desk: Pick<DeskPort, 'volume' | 'permissionState'>): AgentTool[] {
  let declined = false
  const scoped = (context: AgentToolContext): DesktopActionContext => ({
    ...context,
    approveComputerControl: async lane => {
      context.signal?.throwIfAborted()
      if (declined) return false
      const answer = await consent.ask?.({ words: 'Allow foreground computer control for this turn? Esc or Stop ends control.', url: `engram://computer-control/${encodeURIComponent(lane)}` })
      context.signal?.throwIfAborted()
      return answer === 'approve'
    },
    approveAppAction: async (app, control, _snapshot, scope, shown) => {
      context.signal?.throwIfAborted()
      const sending = shown?.sending?.replace(/\s+/g, ' ').trim().slice(0, 40)
      const answer = await consent.ask?.({ words: `Allow "${control.slice(0, 60)}" in "${(shown?.app?.trim() || app).slice(0, 60)}"?${sending ? ` Sending: ${sending}.` : ''} This may send or change data.`, url: `engram://app/${encodeURIComponent(app)}#${encodeURIComponent(control)}`, ...(scope ? { scope } : {}) })
      context.signal?.throwIfAborted()
      if (answer !== 'approve') declined = true
      return answer === 'approve'
    },
  })
  const wrapped: AgentTool[] = tools.map(tool => ({
    ...tool,
    run: async (args, context) => { context.signal?.throwIfAborted(); return tool.run(args, scoped(context)) },
    ...(tool.runRich ? { runRich: async (args, context) => { context.signal?.throwIfAborted(); return tool.runRich!(args, scoped(context)) } } : {}),
  }))
  const volume = systemVolumeTool(desk.volume)
  if (process.platform !== 'darwin' || !tools.some(tool => tool.name === 'list_apps')) return [...wrapped, volume]
  return [...wrapped, volume, {
    name: 'permission_state',
    description: PERMISSION_STATE_DESCRIPTION,
    argsSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: (args, context) => desk.permissionState(args, context),
  }]
}

export const PERMISSION_STATE_DESCRIPTION = 'Read which macOS privacy permissions the app has now and what each is for. Changes nothing and opens nothing.'

