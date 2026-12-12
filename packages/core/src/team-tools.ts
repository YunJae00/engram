import type { AgentTool } from './agent-loop.js'
import { BOT_LABEL_CHARS, botNameKey, cleanName, TINTS } from './bot-fields.js'
import { archiveBot, createBot, loadArchivedBots, loadBots, restoreBot, updateBot, type Bot, type BotAvatar } from './bots.js'
import { resolveCharacter } from './bot-character.js'
import { employees, teamDone, voiceOf, withVoice, workOf } from './company-tools.js'
import { changeLinks, linkRoster, readLinks, validRule, type LinkRule } from './staff-link-policy.js'
import type { VaultPaths } from './vault.js'
import { BUILD } from './prompt.js'

const said = (value: unknown, max: number): string => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
const rows = (value: unknown): Record<string, unknown>[] => Array.isArray(value) ? value.filter((one): one is Record<string, unknown> => typeof one === 'object' && one !== null) : []
const names = (value: unknown): string[] => Array.isArray(value) ? value.map(one => said(one, 60)).filter(Boolean) : []
const text = { type: 'string' } as const
const end = { type: 'string', description: 'A teammate name or a role.' } as const

const NO_WORK = 'none handed over yet; a teammate works only on a part handed to them'
const ROLE_WORDS = 4
const LONG_ROLE = `A role is what they do in general, in at most ${ROLE_WORDS} words; a job is handed over as a part.`
const longRole = (role: string): boolean => role.split(' ').length > ROLE_WORDS
const ownWork = (tool: AgentTool): boolean => tool.name === BUILD || (!tool.facts && tool.name !== 'team' && tool.name !== 'assign')

export function handOverFirst(): ((tool: AgentTool) => AgentTool) & { owed(): string | undefined } {
  const idle = new Set<string>()
  const refused = new Set<string>()
  let told = false
  const parsed = (out: string): Record<string, unknown> => { try { return JSON.parse(out) as Record<string, unknown> } catch { return {} } }
  const owed = (): string | undefined => {
    if (!idle.size || told) return undefined
    told = true
    return JSON.stringify({ unfinished: { added: [...idle], work: NO_WORK, reason: 'read the person\'s ask again: if it asks a teammate to do work, hand that part over now, even if you already know or did the work yourself; if it only asks to add them, say they joined' } })
  }
  const track = async (tool: AgentTool, args: Record<string, unknown>, context: Parameters<AgentTool['run']>[1]): Promise<string> => {
    const named = rows(args['parts']).map(part => said(part['who'], 60))
    if (tool.name === 'assign' && named.includes('') && [...idle].some(name => !named.includes(name))) return JSON.stringify({ refused: { added: [...idle], work: NO_WORK, reason: 'a part with no who goes to an unnamed helper, not to them: put their name in who for their part' } })
    const out = await tool.run(args, context), back = parsed(out)
    for (const one of rows(back['added'])) idle.add(said(one['name'], 60))
    for (const one of rows(back['changedTeammates'])) if (idle.delete(said(one['was'], 60))) idle.add(said(one['name'] ?? one['was'], 60))
    for (const one of [...names(back['removed']), ...rows(back['started']).map(row => said(row['who'], 60))]) idle.delete(one)
    return out
  }
  return Object.assign((tool: AgentTool): AgentTool => tool.name !== 'team' && tool.name !== 'assign' && !ownWork(tool) ? tool : ({
    ...tool,
    run(args, context) {
      if (!ownWork(tool)) return track(tool, args, context)
      if (!idle.size || refused.has('own')) return tool.run(args, context)
      refused.add('own')
      return Promise.resolve(JSON.stringify({ refused: { added: [...idle], work: NO_WORK, reason: 'their part of the ask is theirs: hand their part over before reading or making anything yourself' } }))
    },
  }), { owed })
}

export type Picture = (image: string) => Promise<{ image: string } | { refused: string }>

export function teamTool(paths: VaultPaths, changed: (created: string[]) => void, picture?: Picture): AgentTool {
  return {
    name: 'team', acts: false,
    facts: true,
    description: 'Team list and changes; add only without work. To give work to a new teammate, use assign, which adds them. Rename, remove, restore, list done, links.',
    argsSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        add: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['name', 'role'], properties: { name: text, role: text, how: text, voice: text } } },
        rename: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['who'], properties: { who: text, name: text, role: text, how: text, voice: text } } },
        remove: { type: 'array', items: text },
        restore: { type: 'array', items: text },
        done: { type: 'array', items: text },
        link: { type: 'array', description: 'Who may ask whom.', items: { type: 'object', additionalProperties: false, required: ['from', 'to'], properties: { from: end, to: text, days: { type: 'array', items: { type: 'integer' }, description: 'Weekdays, 0 is Sunday.' }, hours: { type: 'object', additionalProperties: false, properties: { from: { type: 'integer' }, to: { type: 'integer' } } }, perHour: { type: 'integer' }, approve: { type: 'boolean', description: 'Ask the person before each message.' } } } },
        unlink: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['from', 'to'], properties: { from: text, to: text } } },
        links: { type: 'boolean' },
        avatar: { type: 'array', items: text, description: `[who, an attached picture's name or ${TINTS.join(', ')}, none]` },
      },
    },
    async run(args) {
      const [from, to] = names(args['done']), record = from ? await teamDone(paths, from, to ?? from) : undefined
      const active = await loadBots(paths), gone = employees(await loadArchivedBots(paths)), team = employees(active)
      const held = new Map<string, Bot | null>(active.map(bot => [bot.name.trim(), bot]))
      const clashes = (name: string, self?: Bot) => [...held].some(([one, bot]) => botNameKey(one) === botNameKey(name) && (!bot || bot !== self))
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
        else if (clashes(name)) taken(name)
        else { returning.push(bot); held.set(name, bot) }
      }
      const renaming: { bot: Bot; name?: string; role?: string; how?: string; voice?: string }[] = []
      for (const row of rows(args['rename'])) {
        const from = said(row['who'], 60), bot = held.get(from)
        const name = cleanName(row['name']), role = said(row['role'], BOT_LABEL_CHARS), how = String(row['how'] ?? '').trim().slice(0, 1900), spoken = said(row['voice'], 80)
        if (!bot) { nobody(from); continue }
        if (!team.includes(bot)) { refused.push({ who: from, reason: 'This is one of the person\'s own chats, not a teammate.' }); continue }
        if (role && longRole(role)) { refused.push({ who: from, reason: LONG_ROLE }); continue }
        if (name && name !== from) {
          if (clashes(name, bot)) { taken(name); continue }
          held.delete(from); held.set(name, bot)
        }
        renaming.push({ bot, ...(name && name !== from ? { name } : {}), ...(role && role !== bot.label ? { role } : {}), ...(how ? { how } : {}), ...(spoken ? { voice: spoken } : {}) })
      }
      const face = Array.isArray(args['avatar']) ? args['avatar'].map(one => said(one, 200)) : undefined, faceWho = face?.[0] ?? '', faceTo = face?.[1] ?? '', faceBot = face && held.get(faceWho)
      const tint = TINTS.indexOf(faceTo as typeof TINTS[number])
      let avatar: BotAvatar | undefined
      if (face && !faceBot) nobody(faceWho)
      else if (faceBot && faceTo === 'none') avatar = { character: resolveCharacter(faceBot.id, faceBot.avatar) }
      else if (faceBot && tint >= 0) avatar = { tint }
      else if (faceBot) {
        const made = picture ? await picture(faceTo) : { refused: 'No picture is attached in this chat.' }
        if ('image' in made) avatar = made
        else refused.push({ who: faceWho, reason: made.refused })
      }
      const adding: { name: string; role: string; how: string; voice?: string; back?: Bot }[] = []
      for (const row of rows(args['add'])) {
        const name = cleanName(row['name']), asked = said(row['role'], BOT_LABEL_CHARS)
        if (!name || !asked) throw new Error('add needs a name and a role for each teammate.')
        const role = longRole(asked) ? name : asked
        if (clashes(name)) { taken(name); continue }
        const back = gone.filter(one => one.name.trim() === name).at(-1)
        const spoken = said(row['voice'], 80)
        adding.push({ name, role, how: String(row['how'] ?? '').trim().slice(0, 1900) || role, ...(spoken ? { voice: spoken } : {}), ...(back ? { back } : {}) })
        held.set(name, back ?? null)
      }
      const roles = new Set([...held].flatMap(([name, bot]) => [renaming.find(one => one.bot === bot)?.role ?? adding.find(one => one.name === name)?.role ?? (bot && (team.includes(bot) || returning.includes(bot)) ? bot.label?.trim() ?? '' : '')]).filter(Boolean))
      const endpoint = (row: Record<string, unknown>, key: 'from' | 'to'): { name: string } | { role: string } | undefined => {
        const name = said(row[key], BOT_LABEL_CHARS), bot = held.get(name)
        if (held.has(name) && (bot === null || team.includes(bot!) || returning.includes(bot!))) return { name }
        return roles.has(name) ? { role: name } : undefined
      }
      const ends = (row: Record<string, unknown>) => { const from = endpoint(row, 'from'), to = endpoint(row, 'to'); if (!from || !to) refused.push({ who: said(row[from ? 'to' : 'from'], 60), reason: 'No teammate or role by that name.' }); return from && to ? { from, to } : undefined }
      const linking = rows(args['link']).flatMap(row => { const both = ends(row); if (!both) return []; const hours = row['hours'] as { from?: unknown; to?: unknown } | undefined; const rule = { from: 'x', to: 'x', ...(Array.isArray(row['days']) ? { days: [...new Set(row['days'] as number[])] } : {}), ...(hours ? { hours: { from: Number(hours.from), to: Number(hours.to) } } : {}), ...(row['perHour'] !== undefined ? { perHour: Number(row['perHour']) } : {}), ...(row['approve'] === true ? { approve: true as const } : {}) }; if (!validRule(rule)) { refused.push({ who: said(row['from'], 60), reason: 'Days are 0 to 6, hours 0 to 24 and not equal, perHour at least 1.' }); return [] } return [{ ...both, rule }] })
      const stored = rows(args['unlink']).length ? (await readLinks(paths)).rules : []
      const key = (one: { name: string } | { role: string }): string | undefined => 'role' in one ? one.role : held.get(one.name)?.id
      const unlinking = rows(args['unlink']).flatMap(row => { const both = ends(row); if (!both) return []; const from = key(both.from), to = key(both.to); if (!stored.some(rule => rule.from === from && rule.to === to)) { refused.push({ who: said(row['from'], 60), reason: 'No such rule.' }); return [] } return [{ ...both, keys: [from!, to!] as const }] })
      const shown = async () => { const names = new Map([...await loadArchivedBots(paths), ...await loadBots(paths)].map(bot => [bot.id, bot.name.trim()])); const named = (id: string) => names.get(id) ?? id; const links = await readLinks(paths); return { links: links.rules.map(rule => ({ ...rule, from: named(rule.from), to: named(rule.to) })), exchanges: links.log.slice(-20).map(one => ({ ...one, from: named(one.from), to: named(one.to) })) } }
      const shape = (one: { name: string } | { role: string }): string => 'role' in one ? one.role : one.name
      if (!removing.length && !returning.length && !renaming.length && !adding.length && !linking.length && !unlinking.length && !avatar && !refused.length) {
        return JSON.stringify({ ...(args['links'] === true ? await shown() : {}), team: team.map(bot => ({ name: bot.name.trim(), role: bot.label?.trim() ?? '', how: workOf(bot.purpose), ...(bot.formerNames?.length ? { was: bot.formerNames } : {}), ...(voiceOf(bot) ? { voice: voiceOf(bot) } : {}) })), ...record })
      }
      if (refused.length) return JSON.stringify({ changed: false, refused, onTeam: team.map(bot => bot.name.trim()), ...record })

      for (const bot of removing) await archiveBot(paths, bot.id)
      for (const bot of returning) await restoreBot(paths, bot.id)
      for (const { bot, name, role, how, voice: spoken } of renaming) {
        const work = how ?? workOf(bot.purpose), kept = spoken ?? voiceOf(bot)
        await updateBot(paths, bot.id, { ...(name ? { name } : {}), ...(role ? { label: role } : {}), ...(how || spoken ? { purpose: kept ? withVoice(work, kept) : work } : {}) })
      }
      if (faceBot && avatar) await updateBot(paths, faceBot.id, { avatar })
      const created: string[] = []
      for (const { name, role, how, voice: spoken, back } of adding) {
        if (back) await restoreBot(paths, back.id)
        const kept = spoken ?? (back && voiceOf(back))
        const id = back?.id ?? (await createBot(paths, { name, purpose: how })).id
        if (!back) created.push(id)
        await updateBot(paths, id, { label: role, purpose: kept ? withVoice(how, kept) : how })
      }
      const gonePeople = new Set(removing.map(bot => bot.id))
      if (gonePeople.size || linking.length || unlinking.length) {
        const ids = new Map((await linkRoster(paths)).map(mate => [mate.name, mate.id]))
        const id = (one: { name: string } | { role: string }): string => 'role' in one ? one.role : ids.get(one.name)!
        const fresh: LinkRule[] = linking.map(({ from, to, rule }) => ({ ...rule, from: id(from), to: id(to) }))
        await changeLinks(paths, links => {
          links.rules = links.rules.filter(rule => !gonePeople.has(rule.from) && !gonePeople.has(rule.to) && !unlinking.some(({ keys }) => keys[0] === rule.from && keys[1] === rule.to) && !fresh.some(one => one.from === rule.from && one.to === rule.to)).concat(fresh)
        })
      }
      changed(created)
      return JSON.stringify({
        changed: true,
        ...(linking.length ? { linked: linking.map(({ from, to, rule }) => ({ ...rule, from: shape(from), to: shape(to) })) } : {}),
        ...(unlinking.length ? { unlinked: unlinking.map(one => ({ from: shape(one.from), to: shape(one.to) })) } : {}),
        ...(adding.length ? { added: adding.map(({ name, role, back }) => ({ name, role, ...(back ? { cameBack: true } : {}), work: NO_WORK })) } : {}),
        ...(renaming.length ? { changedTeammates: renaming.map(({ bot, name, role, how, voice }) => ({ was: bot.name.trim(), ...(name ? { name } : {}), ...(role ? { role } : {}), ...(how ? { how: true } : {}), ...(voice ? { voice: true } : {}) })) } : {}),
        ...(faceBot && avatar ? { avatar: { who: faceWho, now: 'image' in avatar ? 'picture' : 'tint' in avatar ? TINTS[avatar.tint] : 'default' } } : {}),
        ...(removing.length ? { removed: removing.map(bot => bot.name.trim()) } : {}),
        ...(returning.length ? { restored: returning.map(bot => bot.name.trim()) } : {}),
        ...record,
        ...(args['links'] === true ? await shown() : {}),
      })
    },
  }
}
