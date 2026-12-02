import type { AgentTool } from './agent-loop.js'
import { BOT_LABEL_CHARS } from './bot-fields.js'
import { archiveBot, createBot, loadArchivedBots, loadBots, restoreBot, updateBot, type Bot } from './bots.js'
import { employees, nextVoice, teamDone, voiceOf, withVoice, workOf } from './company-tools.js'
import { listTasks } from './delegated-tasks.js'
import type { VaultPaths } from './vault.js'

const said = (value: unknown, max: number): string => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
const rows = (value: unknown): Record<string, unknown>[] => Array.isArray(value) ? value.filter((one): one is Record<string, unknown> => typeof one === 'object' && one !== null) : []
const names = (value: unknown): string[] => Array.isArray(value) ? value.map(one => said(one, 60)).filter(Boolean) : []
const text = { type: 'string' } as const
const voice = { type: 'string', description: 'How they speak, if said.' } as const

export function teamTool(paths: VaultPaths, changed: () => void): AgentTool {
  return {
    name: 'team',
    description: 'The person\'s team: no args reads it; add, rename, set role or how they work, remove (can return), restore; done [from, to] YYYY-MM-DD lists jobs done.',
    argsSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        add: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['name', 'role'], properties: { name: text, role: text, how: text, voice } } },
        rename: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['who'], properties: { who: text, name: text, role: text, how: text, voice } } },
        remove: { type: 'array', items: text },
        restore: { type: 'array', items: text },
        done: { type: 'array', items: text },
      },
    },
    async run(args) {
      const [from, to] = names(args['done']), record = from ? await teamDone(paths, await listTasks(paths), from, to ?? from) : undefined
      const active = await loadBots(paths), gone = employees(await loadArchivedBots(paths)), team = employees(active)
      const held = new Map<string, Bot | null>(active.map(bot => [bot.name.trim(), bot]))
      const refused: { who: string; reason: string }[] = []
      const nobody = (who: string) => refused.push({ who, reason: 'No teammate by that name.' })
      const taken = (who: string) => refused.push({ who, reason: 'That name is already on the team.' })

      const removing: Bot[] = []
      for (const name of names(args['remove'])) {
        const bot = held.get(name)
        if (!bot) nobody(name)
        else if (!team.includes(bot)) refused.push({ who: name, reason: 'This is one of the person\'s own chats, not a teammate.' })
        else { removing.push(bot); held.delete(name) }
      }
      const returning: Bot[] = []
      for (const name of names(args['restore'])) {
        const bot = gone.filter(one => one.name.trim() === name).at(-1)
        if (!bot) refused.push({ who: name, reason: 'Nobody by that name was removed.' })
        else if (held.has(name)) taken(name)
        else { returning.push(bot); held.set(name, bot) }
      }
      const renaming: { bot: Bot; name?: string; role?: string; how?: string; voice?: string }[] = []
      for (const row of rows(args['rename'])) {
        const from = said(row['who'], 60), bot = held.get(from)
        const name = said(row['name'], 60), role = said(row['role'], BOT_LABEL_CHARS), how = String(row['how'] ?? '').trim().slice(0, 1900), spoken = said(row['voice'], 80)
        if (!bot) { nobody(from); continue }
        if (!team.includes(bot)) { refused.push({ who: from, reason: 'This is one of the person\'s own chats, not a teammate.' }); continue }
        if (name && name !== from) {
          if (held.has(name)) { taken(name); continue }
          held.delete(from); held.set(name, bot)
        }
        renaming.push({ bot, ...(name && name !== from ? { name } : {}), ...(role && role !== bot.label ? { role } : {}), ...(how ? { how } : {}), ...(spoken ? { voice: spoken } : {}) })
      }
      const adding: { name: string; role: string; how: string; voice?: string; back?: Bot }[] = []
      for (const row of rows(args['add'])) {
        const name = said(row['name'], 60), role = said(row['role'], BOT_LABEL_CHARS)
        if (!name || !role) throw new Error('add needs a name and a role for each teammate.')
        if (held.has(name)) { taken(name); continue }
        const back = gone.filter(one => one.name.trim() === name).at(-1)
        const spoken = said(row['voice'], 80)
        adding.push({ name, role, how: String(row['how'] ?? '').trim().slice(0, 1900) || role, ...(spoken ? { voice: spoken } : {}), ...(back ? { back } : {}) })
        held.set(name, back ?? null)
      }
      if (!removing.length && !returning.length && !renaming.length && !adding.length && !refused.length) {
        return JSON.stringify({ team: team.map(bot => ({ name: bot.name.trim(), role: bot.label?.trim() ?? '', how: workOf(bot.purpose), ...(voiceOf(bot) ? { voice: voiceOf(bot) } : {}) })), ...record })
      }
      if (refused.length) return JSON.stringify({ changed: false, refused, ...record })

      for (const bot of removing) await archiveBot(paths, bot.id)
      for (const bot of returning) await restoreBot(paths, bot.id)
      for (const { bot, name, role, how, voice: spoken } of renaming) {
        const work = how ?? workOf(bot.purpose), kept = spoken ?? voiceOf(bot)
        await updateBot(paths, bot.id, { ...(name ? { name } : {}), ...(role ? { label: role } : {}), ...(how || spoken ? { purpose: kept ? withVoice(work, kept) : work } : {}) })
      }
      const given: string[] = []
      for (const { name, role, how, voice: spoken, back } of adding) {
        if (back) await restoreBot(paths, back.id)
        const kept = spoken ?? (back && voiceOf(back)) ?? nextVoice(team.filter(bot => !removing.includes(bot)), given)
        given.push(kept)
        await updateBot(paths, (back ?? await createBot(paths, { name, purpose: how })).id, { label: role, purpose: withVoice(how, kept) })
      }
      changed()
      return JSON.stringify({
        changed: true,
        ...(adding.length ? { added: adding.map(({ name, role, back }) => ({ name, role, ...(back ? { cameBack: true } : {}) })) } : {}),
        ...(renaming.length ? { changedTeammates: renaming.map(({ bot, name, role, how, voice }) => ({ was: bot.name.trim(), ...(name ? { name } : {}), ...(role ? { role } : {}), ...(how ? { how: true } : {}), ...(voice ? { voice: true } : {}) })) } : {}),
        ...(removing.length ? { removed: removing.map(bot => bot.name.trim()) } : {}),
        ...(returning.length ? { restored: returning.map(bot => bot.name.trim()) } : {}),
        ...record,
      })
    },
  }
}
