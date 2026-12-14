import type { AgentTool, Toast } from 'core'

export function deskActivityTool(summary: (days: number) => Promise<string | null>): AgentTool {
  return {
    name: 'desk_activity', effect: 'read', acts: false,
    description: 'Read what the person had open on this computer over 1 to 7 days: apps and window titles with times and hours per app.',
    argsSchema: { type: 'object', additionalProperties: false, properties: { days: { type: 'integer', minimum: 1, maximum: 7 } } },
    async run(args) {
      const days = typeof args['days'] === 'number' ? Math.min(7, Math.max(1, Math.round(args['days']))) : 1
      return await summary(days) ?? 'Nothing is recorded for that time: app activity is not being kept or nothing was in use. Say so; do not guess what they did.'
    },
  }
}

export function notificationsTool(read: (app: string, days: number) => Promise<Toast[]>): AgentTool {
  return {
    name: 'notifications', effect: 'read', acts: false,
    description: 'List notifications the apps on this computer showed in the last 1 to 7 days, for one app or all: time, app, title and text, newest first.',
    argsSchema: { type: 'object', additionalProperties: false, properties: { app: { type: 'string' }, days: { type: 'integer', minimum: 1, maximum: 7 } } },
    async run(args) {
      const days = typeof args['days'] === 'number' ? Math.min(7, Math.max(1, Math.round(args['days']))) : 1
      const toasts = (await read(typeof args['app'] === 'string' ? args['app'] : '', days)).slice(0, 100)
      if (!toasts.length) return 'No notifications are kept for that. They are kept only while Openus runs and keeps app activity, and only from the apps it may use. Say so; do not guess.'
      const clock = (iso: string): string => { const at = new Date(iso); return `${at.toLocaleDateString('en-CA')} ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}` }
      return toasts.map(toast => `- [${toast.id}] ${clock(toast.at)} ${toast.app}: ${toast.title}${toast.text ? ` - ${toast.text.replace(/\s+/g, ' ')}` : ''}`).join('\n')
    },
  }
}
