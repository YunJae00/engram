import type { AgentTool } from './agent-loop.js'
import { BOT_LABEL_CHARS, botNameKey, cleanName, TINTS } from './bot-fields.js'
import { archiveBot, createBot, loadArchivedBots, loadBots, markMadeFor, restoreBot, updateBot, type Bot, type BotAvatar } from './bots.js'
import { resolveCharacter } from './bot-character.js'
import { teamDone, teammates, voiceOf, withVoice, workOf } from './company-tools.js'
import { changeLinks, linkRoster, readLinks, validRule, type LinkRule } from './staff-link-policy.js'
import type { VaultPaths } from './vault.js'
import { changeRooms, newRoom, readRooms, roomEvent, type GroupRoom } from './group-rooms.js'
import { isGroupRoom } from './group-shape.js'
import { BUILD } from './prompt.js'

const said = (value: unknown, max: number): string => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
const rows = (value: unknown): Record<string, unknown>[] => Array.isArray(value) ? value.filter((one): one is Record<string, unknown> => typeof one === 'object' && one !== null) : []
const names = (value: unknown): string[] => Array.isArray(value) ? value.map(one => said(one, 60)).filter(Boolean) : []
const text = { type: 'string' } as const
const end = { type: 'string', description: 'A teammate or a role.' } as const
const list = { type: 'array', items: text } as const

const NO_WORK = 'none handed over yet; a teammate works only on a part handed to them'
const ROLE_WORDS = 4
const LONG_ROLE = `A role is what they do in general, in at most ${ROLE_WORDS} words; a job is handed over as a part.`
const longRole = (role: string): boolean => role.split(' ').length > ROLE_WORDS
const OWN_WORK = new Set([BUILD, 'search_web', 'read_pages', 'open_page', 'read_open_page', 'look', 'reveal', 'press_point', 'page_steps', 'page_each'])

export const ENDS_WORDS: ReadonlySet<string> = new Set(['assign', 'steer', BUILD, 'ask_teammate'])
export const HAND_OFFS: ReadonlySet<string> = new Set([...ENDS_WORDS, 'ask_peer'])
export const SAYS: ReadonlySet<string> = new Set(['assign', BUILD, 'ask_teammate', 'ask_peer', 'use_app'])
const SAY_CHARS = 400
export function saidFirst(written: string): string | undefined {
  const whole = /^\s*\{\s*"say"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(written.slice(0, SAY_CHARS))
  try { return whole ? String(JSON.parse(whole[1]!)) : undefined } catch { return undefined }
}
export function sayFirst(tool: AgentTool): AgentTool {
  if (!SAYS.has(tool.name)) return tool
  const schema = tool.argsSchema as { properties?: Record<string, unknown>; required?: readonly string[] }
  const plain = (args: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'say'))
  return {
    ...tool,
    argsSchema: { ...schema, required: ['say', ...schema.required ?? []], properties: { say: { type: 'string' }, ...schema.properties } },
    run: (args, context) => tool.run(plain(args), context),
    ...(tool.runRich ? { runRich: (args, context) => tool.runRich!(plain(args), context) } : {}),
  }
}
const parsed = (out: string): Record<string, unknown> => { try { const fact: unknown = JSON.parse(out); return typeof fact === 'object' && fact !== null ? fact as Record<string, unknown> : {} } catch { return {} } }
const CHANGES = ['changedInPlace', 'takenOff', 'told', 'handsOverWhenDone', 'noteLeftFor']
export function whatStarted(fact: string): { started: boolean; changed: boolean } {
  const said = parsed(fact), some = (key: string): boolean => Array.isArray(said[key]) && said[key].length > 0
  const started = some('started') || said['delivered'] === true || typeof said['asked'] === 'string'
  return { started, changed: started || CHANGES.some(some) }
}
export const endsWords = (tool: string, fact: string): boolean => whatStarted(fact)[tool === 'steer' ? 'changed' : 'started']
export const startedLines = (steps: readonly { tool: string; observation: string }[]): string[] => steps.filter(step => HAND_OFFS.has(step.tool)).map(step => { const { started, changed } = whatStarted(step.observation); return `${step.tool}: ${started ? 'started work' : changed ? 'changed work already handed out' : 'started nothing'}` })

export function handOverFirst(claims = true): ((tool: AgentTool) => AgentTool) & { owed(): string | undefined; owes(): boolean; unhanded(): boolean; voided(): boolean } {
  const idle = new Set<string>()
  const refused = new Set<string>()
  let told = false, handed: boolean | undefined, voided = false
  const owes = (): boolean => !told && claims && !idle.size && handed === false
  const owed = (): string | undefined => {
    if (told) return undefined
    if (owes()) {
      told = voided = true
      return JSON.stringify({ unfinished: { started: [], reason: 'no hand-off call of this turn started or changed any work, so nothing is handed out and no result will come by itself. Write your reply to the person again from that fact, in one or two short sentences; it takes the place of what you wrote' } })
    }
    if (!idle.size) return undefined
    told = true
    return JSON.stringify({ unfinished: { added: [...idle], reason: 'they hold no part. A role is not work: only when the person asked for work to be done now, hand each their part over and say so in one line. Otherwise write nothing; your answer stands' } })
  }
  return Object.assign((tool: AgentTool): AgentTool => tool.name !== 'team' && !HAND_OFFS.has(tool.name) && !OWN_WORK.has(tool.name) ? tool : {
    ...tool,
    async run(args, context) {
      if (HAND_OFFS.has(tool.name)) handed ||= false
      if (OWN_WORK.has(tool.name) && idle.size && !refused.has('own')) {
        refused.add('own')
        return JSON.stringify({ refused: { added: [...idle], work: NO_WORK, reason: 'their part of the ask is theirs: hand their part over before reading or making anything yourself' } })
      }
      const named = rows(args['parts']).map(part => said(part['who'], 60))
      if (tool.name === 'assign' && named.includes('') && [...idle].some(name => !named.includes(name))) return JSON.stringify({ refused: { added: [...idle], work: NO_WORK, reason: 'a part with no who goes to an unnamed helper, not to them: put their name in who for their part' } })
      const out = await tool.run(args, context), back = parsed(out)
      if (HAND_OFFS.has(tool.name) && whatStarted(out).changed) handed = true
      for (const one of rows(back['added'])) idle.add(said(one['name'], 60))
      for (const one of rows(back['changedTeammates'])) if (idle.delete(said(one['was'], 60))) idle.add(said(one['name'] ?? one['was'], 60))
      for (const one of [...names(back['removed']), ...rows(back['started']).map(row => said(row['who'], 60))]) idle.delete(one)
      return out
    },
  }, { owed, owes, unhanded: () => idle.size > 0, voided: () => { const now = voided; voided = false; return now } })
}

const NOT_WORK = 'Not for work asked now: assign adds a new teammate.'
const NOW_WORK = 'add.now: their part of work asked now, started at once.'
export function addsWithWork(tools: AgentTool[], ask: () => string): AgentTool[] {
  const assign = tools.find(tool => tool.name === 'assign')
  if (!assign) return tools
  return tools.map(tool => {
    if (tool.name !== 'team') return tool
    const schema = tool.argsSchema as { properties: { add: { items: { properties: Record<string, unknown> } } } }, add = schema.properties.add
    return {
      ...tool,
      description: tool.description.replace(NOT_WORK, NOW_WORK),
      argsSchema: { ...schema, properties: { ...schema.properties, add: { ...add, items: { ...add.items, properties: { ...add.items.properties, now: text } } } } },
      async run(args, context) {
        const asked = rows(args['add']), working = asked.filter(row => said(row['now'], BOT_LABEL_CHARS))
        if (!working.length) return tool.run(args, context)
        const others = Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'add')), rest = asked.filter(row => !working.includes(row))
        const changed = rest.length || Object.keys(others).length ? parsed(await tool.run({ ...others, ...(rest.length ? { add: rest } : {}) }, context)) : {}
        const fact = parsed(await assign.run({ ask: ask(), parts: working.map(row => ({ who: cleanName(row['name']), covers: said(row['now'], BOT_LABEL_CHARS) })) }, context))
        return JSON.stringify({ ...changed, ...fact, ...(Array.isArray(changed['added']) && Array.isArray(fact['added']) ? { added: [...changed['added'] as unknown[], ...fact['added'] as unknown[]] } : {}) })
      },
    }
  })
}

export type Picture = (image: string) => Promise<{ image: string } | { refused: string }>

export function teamTool(paths: VaultPaths, changed: (created: string[], removed: string[]) => void, picture?: Picture): AgentTool {
  return {
    name: 'team', effect: 'act', acts: false,
    facts: true,
    description: `Their team: add, rename, set role or how they work, remove (can return), restore; done [from, to] YYYY-MM-DD: jobs; link rules. ${NOT_WORK}`,
    argsSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        add: { type: 'array', items: { type: 'object', required: ['name', 'role'], properties: { name: text, role: text, how: text, voice: text } } },
        rename: { type: 'array', items: { type: 'object', required: ['who'], properties: { who: text, name: text, role: text, how: text, voice: text } } },
        remove: { type: 'array', items: text },
        restore: { type: 'array', items: text },
        done: { type: 'array', items: text },
        link: { type: 'array', items: { type: 'object', required: ['from', 'to'], properties: { from: end, to: text, days: { type: 'array', items: { type: 'integer' }, description: 'Weekdays, 0 Sunday.' }, hours: { type: 'object', properties: { from: { type: 'integer' }, to: { type: 'integer' } } }, perHour: { type: 'integer' }, approve: { type: 'boolean', description: 'Ask the person each time.' } } } },
        unlink: { type: 'array', items: { type: 'object', required: ['from', 'to'], properties: { from: text, to: text } } },
        links: { type: 'boolean' },
        avatar: { type: 'array', items: text, description: `[who, attached picture name or ${TINTS.join(', ')}, none]` },
      },
    },
    async run(args) {
      const [from, to] = names(args['done']), record = from ? await teamDone(paths, from, to ?? from) : undefined
      const active = await loadBots(paths), primary = active.find(bot => bot.primary)?.id ?? '', gone = teammates(await loadArchivedBots(paths), primary), team = teammates(active, primary)
      const held = new Map<string, Bot | null>(active.map(bot => [bot.name.trim(), bot]))
      const clashes = (name: string, self?: Bot) => [...held].some(([one, bot]) => botNameKey(one) === botNameKey(name) && (!bot || bot !== self))
      const refused: { who: string; reason: string }[] = []
      const nobody = (who: string) => refused.push({ who, reason: 'No teammate by that name.' })
      const taken = (who: string) => refused.push({ who, reason: 'That name is already on the team.' })

      const removing: Bot[] = []
      for (const name of names(args['remove'])) {
        const bot = held.get(name)
        if (!bot) nobody(name)
        else if (!team.includes(bot)) refused.push({ who: name, reason: 'The primary bot stays as it is.' })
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
        if (!team.includes(bot)) { refused.push({ who: from, reason: 'The primary bot stays as it is.' }); continue }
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
        if (role && bot.madeFor) await markMadeFor(paths, bot.id)
      }
      if (faceBot && avatar) await updateBot(paths, faceBot.id, { avatar })
      const created: string[] = []
      for (const { name, role, how, voice: spoken, back } of adding) {
        if (back) await restoreBot(paths, back.id)
        const kept = spoken ?? (back && voiceOf(back))
        const id = back?.id ?? (await createBot(paths, { name, purpose: how })).id
        if (!back) created.push(id)
        await updateBot(paths, id, { label: role, purpose: kept ? withVoice(how, kept) : how })
        if (back?.madeFor) await markMadeFor(paths, id)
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
      changed(created, removing.map(bot => bot.id))
      return JSON.stringify({
        changed: true,
        ...(linking.length ? { linked: linking.map(({ from, to, rule }) => ({ ...rule, from: shape(from), to: shape(to) })) } : {}),
        ...(unlinking.length ? { unlinked: unlinking.map(one => ({ from: shape(one.from), to: shape(one.to) })) } : {}),
        ...(adding.length ? { added: adding.map(({ name, role, back }) => ({ name, role, ...(back ? { cameBack: true } : {}) })) } : {}),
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

export function roomTool(paths: VaultPaths, here: () => string, changed: (room: string) => void): AgentTool {
  return {
    name: 'room', effect: 'act', acts: false,
    facts: true,
    description: 'Group rooms of 2 to 6 bots: none lists; create; add, remove, rename, removeRoom here; restore a name.',
    argsSchema: { type: 'object', properties: { create: list, add: list, remove: list, rename: text, removeRoom: { type: 'boolean' }, restore: text } },
    async run(args) {
      const bots = (await loadBots(paths)).filter(bot => !bot.hidden), rooms = await readRooms(paths)
      const nameOf = (id: string): string => bots.find(bot => bot.id === id)?.name.trim() ?? ''
      const shown = (room: GroupRoom) => ({ name: room.name, members: room.members.map(nameOf) })
      const refused: { who: string; reason: string }[] = []
      const ids = (value: unknown): string[] => names(value).flatMap(name => { const bot = bots.find(one => botNameKey(one.name) === botNameKey(name)); if (!bot) refused.push({ who: name, reason: 'No bot of the person by that name.' }); return bot ? [bot.id] : [] })
      const create = Array.isArray(args['create']), made = create ? ids(args['create']) : []
      const restore = said(args['restore'], 60)
      const target = create ? undefined : restore ? rooms.filter(room => room.archived && room.name === restore).at(-1) : rooms.find(room => !room.archived && room.id === here())
      const add = ids(args['add']), remove = ids(args['remove']), rename = said(args['rename'], 60), removeRoom = args['removeRoom'] === true
      const asked = !!(restore || add.length || remove.length || rename || removeRoom)
      if (!create && !asked && !refused.length) return JSON.stringify({ rooms: rooms.filter(room => !room.archived).map(shown) })
      if (!create && !target) refused.push({ who: restore || here(), reason: isGroupRoom(here()) || restore ? 'No such room.' : 'This is a chat with one bot, not a group room.' })
      if (refused.length) return JSON.stringify({ changed: false, refused })
      const done = await changeRooms(paths, (all, every) => {
        if (create) { const room = newRoom(made, every); if (rename) Object.assign(room, { name: rename, named: true }); all.push(room); return room }
        const room = all.find(one => one.id === target!.id)!
        room.members = [...room.members.filter(id => !remove.includes(id)), ...add.filter(id => !room.members.includes(id))]
        if (rename) Object.assign(room, { name: rename, named: true })
        if (removeRoom) room.archived = true
        if (restore) delete room.archived
        return room
      })
      if (!done.ok) return JSON.stringify({ changed: false, refused: [{ who: create ? rename || 'new room' : target!.name, reason: done.reason }] })
      const room = done.value
      for (const id of create ? [] : add.filter(one => !target!.members.includes(one))) await roomEvent(paths, room.id, { kind: 'joined', who: { id, name: nameOf(id) } })
      for (const id of create ? [] : remove.filter(one => target!.members.includes(one))) await roomEvent(paths, room.id, { kind: 'left', who: { id, name: nameOf(id) } })
      if (rename && !create) await roomEvent(paths, room.id, { kind: 'renamed', name: rename })
      changed(room.id)
      return JSON.stringify({ changed: true, ...(create ? { created: shown(room) } : { room: shown(room) }), ...(removeRoom ? { removed: true, canReturn: true } : {}), ...(restore ? { restored: true } : {}) })
    },
  }
}
