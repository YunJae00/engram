import { voiceOf, withVoice, workOf, type AgentTool, type VaultPaths } from 'core'
import { loadBots, updateBot } from 'core/src/bots'

export function teammateSettingsTool(paths: VaultPaths, selfId: string, changed: () => void): AgentTool {
  return {
    name: 'teammate_settings', effect: 'act', acts: false,
    facts: true,
    description: 'Change a teammate\'s standing instructions or notifications. instructions replaces the old ones whole; notify is all, attention or off. Leave who out for yourself. Returns what is now set.',
    argsSchema: { type: 'object', additionalProperties: false, properties: { who: { type: 'string' }, instructions: { type: 'string' }, notify: { type: 'string', enum: ['all', 'attention', 'off'] } } },
    async run(args) {
      const who = typeof args['who'] === 'string' ? args['who'].trim() : ''
      const bot = (await loadBots(paths)).find(one => who ? one.name.trim() === who : one.id === selfId)
      if (!bot) throw new Error(`No teammate is called "${who}".`)
      const instructions = typeof args['instructions'] === 'string' ? args['instructions'].trim() : ''
      const notify = args['notify'] as 'all' | 'attention' | 'off' | undefined
      if (!instructions && notify === undefined) throw new Error('Give instructions, notify, or both.')
      const voice = voiceOf(bot)
      const saved = await updateBot(paths, bot.id, { ...(instructions ? { purpose: voice ? withVoice(instructions, voice) : instructions } : {}), ...(notify !== undefined ? { notify } : {}) })
      changed()
      return JSON.stringify({ teammate: saved.name, ...(instructions ? { instructions: workOf(saved.purpose) } : {}), ...(notify !== undefined ? { notify: saved.notify } : {}) })
    },
  }
}
