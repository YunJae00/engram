import type { AgentTool } from 'core'
import { systemVolumeTool } from './desktop-volume.js'
import type { DeskPort } from './desktop-agent.js'

type AgentToolContext = Parameters<AgentTool['run']>[1]
export interface DesktopActionContext extends AgentToolContext {
  approveComputerControl?(lane: string): Promise<boolean>
  approveAppAction?(app: string, control: string, snapshot: string, scope?: string, shown?: { app?: string; sending?: string }): Promise<boolean>
}

export interface Consent {
  enabled(): Promise<boolean>
  enable(): Promise<void>
  ask?: (what: { words: string; url: string; scope?: string }) => Promise<'approve' | 'always' | 'cancel' | 'later'>
}

export function desktopOptIn(tools: AgentTool[], consent: Consent, desk: Pick<DeskPort, 'volume' | 'permissionState'>): AgentTool[] {
  let refused = false
  let declined = false
  const allow = async (signal?: AbortSignal) => {
    signal?.throwIfAborted()
    if (await consent.enabled()) return
    if (refused || !consent.ask) throw new Error('App control is off. Enable Control apps in Settings. Do not replace a requested desktop app with its website.')
    const answer = await consent.ask({ words: 'Enable app control until turned off in Settings? App text and screenshots go to your AI. Esc stops; sign-in stays manual.', url: 'engram://settings/computer-use' })
    signal?.throwIfAborted()
    if (answer !== 'approve') { refused = true; throw new Error('App control was not approved. No app was opened or read. Ask the person before using a website instead.') }
    await consent.enable()
    signal?.throwIfAborted()
  }
  const scoped = (context: AgentToolContext): DesktopActionContext => ({
    ...context,
    approveComputerControl: async lane => {
      context.signal?.throwIfAborted()
      if (declined) return false
      const answer = await consent.ask?.({ words: 'Allow foreground computer control for this turn? Esc or Stop ends control.', url: `engram://computer-control/${encodeURIComponent(lane)}` })
      context.signal?.throwIfAborted()
      return answer === 'approve' && await consent.enabled()
    },
    approveAppAction: async (app, control, _snapshot, scope, shown) => {
      context.signal?.throwIfAborted()
      const sending = shown?.sending?.replace(/\s+/g, ' ').trim().slice(0, 40)
      const answer = await consent.ask?.({ words: `Allow "${control.slice(0, 60)}" in "${(shown?.app?.trim() || app).slice(0, 60)}"?${sending ? ` Sending: ${sending}.` : ''} This may send or change data.`, url: `engram://app/${encodeURIComponent(app)}#${encodeURIComponent(control)}`, ...(scope ? { scope } : {}) })
      context.signal?.throwIfAborted()
      if (answer !== 'approve') declined = true
      return answer === 'approve' && await consent.enabled()
    },
  })
  const wrapped: AgentTool[] = tools.map(tool => ({
    ...tool,
    run: async (args, context) => { await allow(context.signal); return tool.run(args, scoped(context)) },
    ...(tool.runRich ? { runRich: async (args, context) => { await allow(context.signal); return tool.runRich!(args, scoped(context)) } } : {}),
  }))
  const volume = systemVolumeTool(desk.volume)
  if (!readsMacPermissions() || !tools.some(tool => tool.name === 'list_apps')) return [...wrapped, volume]
  return [...wrapped, volume, {
    name: 'permission_state',
    description: PERMISSION_STATE_DESCRIPTION,
    argsSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: (args, context) => desk.permissionState(args, context),
  }]
}

export const readsMacPermissions = (): boolean => process.platform === 'darwin'

export const PERMISSION_STATE_DESCRIPTION = 'Read which macOS privacy permissions the app has now and what each is for. Changes nothing and opens nothing.'

