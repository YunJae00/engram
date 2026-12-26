import type { AgentTool, AgentToolContext, FileCard } from './agent-loop.js'
import { parseAsk } from './ask.js'
import type { Persona } from './prompt.js'
import { createMember, handedFrom, handedText, hireCap, jobPart, partName, releaseMember, releaseMembers, sourceAddress, startMember, type DelegatedTask, type HandBack, type TaskTeam, type TeamMember } from './delegated-tasks.js'
import { scriptLanguage, writtenIn } from './task-proposal.js'
import { outside } from './outside.js'
import { WALL_UNREAD } from './bot-page-tools.js'
import { sayFirst } from './team-tools.js'
import { SETTLES_AT_ONCE } from './lead-turn.js'

export { SETTLES_AT_ONCE }

export const MEMBER_RULE = 'Hand back what you found, each item with address and date, or a short account and the files you made. The person reads items as your answer: no notes on how you read. A number not read for this exact thing is labeled. When one way fails try another, then say what is missing. Time is short: hand back as soon as the results hold your part.'
export const MEMBER_BLOCKED = /^(team|assign|build|steer|stop|schedule|keep_in_mind|keep_how_to|connect|use_connector|friend|ask_peer|room|use_app)$/
export const SCREEN_TOOL = /^(app_|desktop_|open_app|look_desktop|read_desktop|list_windows|excel_|word_|ppt_|outlook_|compose_live_document|edit_live_document|read_live_document)/
export const AUTO_REVIEW = 'auto: sourced lookup'

export const LOOKUP_TOOLS = new Set(['search_web', 'read_pages', 'open_page', 'read_open_page', 'look', 'reveal', 'search_memory', 'read_note', 'search_chats', 'ask_person'])
export const TEAM_ANSWER_MS = 28_000
export const RESULT_STEP_MS = 7_000
export const LEAD_FOREGROUND_MS = 30_000
export const LEAD_ALWAYS = new Set(['build', 'assign', 'steer', 'stop', 'ask_teammate', 'ask_peer', 'pass', 'ask_person', 'collect_results', 'task_plan', ...SETTLES_AT_ONCE])
const SPLIT_CAP_MS = 35_000
const CHAIN_CAP_MS = 45_000
const MAKE_CAP_MS = 60_000
export const jobDueMs = (members: readonly TeamMember[]): number => (members.some(m => m.own) ? MAKE_CAP_MS : members.some(m => !!m.then || !!m.askedBy) ? CHAIN_CAP_MS : SPLIT_CAP_MS) - RESULT_STEP_MS
export const LATE_CEILING_MS = 90_000
const ROUND_LEFT_MS = 6_000
export const ANSWER_FROM_THIS = 'No further search or read will run. Hand back now what you have, in the person\'s language.'
export const HAND_BACK_MS = 10_000
export const partWindowMs = (task: Pick<DelegatedTask, 'createdAt' | 'record' | 'team'>, part: Pick<TeamMember, 'hiredAt' | 'askedAt'>): number => jobDueMs(task.team?.members ?? []) - Math.max(0, Date.parse(part.hiredAt) - Math.max(Date.parse(part.askedAt ?? task.createdAt), Date.parse(task.record?.resumedAt ?? '') || 0))

export function skipWalls(tool: AgentTool): AgentTool {
  const skip = (text: string): string => parseAsk(text) ? WALL_UNREAD : text
  return { ...tool, run: async (args, context) => skip(await tool.run(args, { ...context, unattended: true })), ...(tool.runRich ? { runRich: async (args, context) => { const out = await tool.runRich!(args, { ...context, unattended: true }); return { ...out, text: skip(out.text) } } } : {}) }
}

export interface MemberOutcome { answer: string; asked?: boolean; handBack?: HandBack; files?: FileCard[] }
type Item = HandBack['items'][number]
const titled = (item: Item, titles?: ReadonlyMap<string, string>): Item => { const own = item.sources.flatMap(source => titles?.has(source) ? [[source, titles.get(source)!] as const] : []); return own.length ? { ...item, titles: Object.fromEntries(own) } : item }
export const wordsBack = (words: string, sources: Iterable<string>, titles?: ReadonlyMap<string, string>): HandBack | undefined => words.trim() ? { items: [titled({ text: words.trim(), sources: [...sources] }, titles)], status: 'partial' } : undefined
export function handBackTool(member: Partial<TeamMember> & Pick<TeamMember, 'brief'>, left: () => number, receive: (back: HandBack | undefined, ready: boolean, wrote?: string) => void, names: ReadonlySet<string> = new Set(), told: () => boolean = () => false, titles?: ReadonlyMap<string, string>): AgentTool {
  const kept = (back: HandBack): HandBack => structuredClone({ ...back, items: back.items.map(item => titled(item, titles)) })
  return {
    name: 'hand_back', effect: 'read',
    facts: true,
    finishes: true,
    description: 'Hands your part back as items, each with text, its sources (addresses, or names of notes, chats, or files read) and date, plus a status: done, partial or nothing. A short part may go back while time is left.',
    argsSchema: { type: 'object', additionalProperties: false, required: ['items', 'status'], properties: { items: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['text', 'sources'], properties: { text: { type: 'string' }, sources: { type: 'array', minItems: 1, items: { type: 'string' } }, date: { type: 'string' } } } }, status: { type: 'string', enum: ['done', 'partial', 'nothing'] } } },
    async run(args, context) {
      const given = args as unknown as HandBack
      if (!Array.isArray(given.items) || !['done', 'partial', 'nothing'].includes(given.status)) { if (told()) receive(undefined, true, context.wrote); return JSON.stringify({ accepted: false, reason: 'Invalid hand-back.' }) }
      const language = scriptLanguage(member.brief)
      const sound = (item: HandBack['items'][number]): boolean => !!item && typeof item.text === 'string' && !!item.text.trim() && Array.isArray(item.sources) && !!item.sources.length && item.sources.every(source => typeof source === 'string')
      const back: HandBack = { ...given, items: given.items.map(item => sound(item) ? { ...item, sources: item.sources.map(source => sourceAddress(source) ?? /^(https?:\/\/\S+)\s/.exec(source)?.[1] ?? source) } : item) }
      const read = (source: string): boolean => /^https?:\/\/\S+$/.test(source) || names.has(sourceName(source))
      const dated = (item: HandBack['items'][number]): boolean => !member.period || (typeof item.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.date) && item.date >= member.period.from && item.date <= member.period.to)
      const outside = (item: HandBack['items'][number]): boolean => !!member.period && typeof item.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.date) && !dated(item)
      const refused = (reply: { accepted: false; reason: string }): string => {
        const passed = back.items.filter(item => sound(item) && item.sources.every(read) && (told() ? !outside(item) : writtenIn(item.text, language) && dated(item)))
        const last = told() || left() < ROUND_LEFT_MS
        if (passed.length) receive(kept({ ...back, items: passed, status: 'partial' }), last)
        else if (told()) receive(undefined, true, back.items.filter(sound).map(handedText).join('\n') || context.wrote)
        return JSON.stringify(passed.length && last ? { accepted: true, status: 'partial', dropped: back.items.length - passed.length } : reply)
      }
      if (!back.items.every(sound)) return refused({ accepted: false, reason: 'Every item needs text and sources.' })
      const unread = back.items.flatMap(item => item.sources).find(source => !read(source))
      if (unread !== undefined) return refused({ accepted: false, reason: `Not an address and not a note, chat or file you read in this part: ${JSON.stringify(unread)}. Give the address, or the name as your tool returned it.` })
      if (back.items.some(item => !writtenIn(item.text, language))) return refused({ accepted: false, reason: `Write each item's text in ${language}, the language of your brief. A name in another language stays as written inside that text.` })
      if (!back.items.every(dated)) return refused({ accepted: false, reason: 'Resend with no item undated or outside the Dates period.' })
      const missing = Math.max(0, (member.want ?? 0) - new Set(back.items.map(item => item.text.trim())).size)
      if ((back.status === 'nothing' || missing > 0) && !told() && left() >= ROUND_LEFT_MS) { receive(kept(back), false); return JSON.stringify({ accepted: false, keepLooking: true, timeLeftMs: left(), missing }) }
      receive(kept(back), true)
      return JSON.stringify({ accepted: true, status: missing ? 'partial' : back.status, missing })
    },
  }
}
export interface MemberRedo { note: string }

export function askTeammateTool(names: readonly string[], host: { ask(who: string, question: string, signal?: AbortSignal): Promise<string> }): AgentTool {
  return sayFirst({
    name: 'ask_teammate', effect: 'act', acts: false,
    facts: true,
    description: 'Ask a teammate you may address, by the name on the list.',
    argsSchema: { type: 'object', additionalProperties: false, required: ['who', 'question'], properties: { who: { type: 'string', enum: [...names] }, question: { type: 'string', description: 'What you need from them, with what they need to answer.' } } },
    async run(args, context) {
      const who = String(args['who'] ?? '').trim(), question = String(args['question'] ?? '').trim()
      if (!who || !question) return JSON.stringify({ delivered: false, reason: 'who and question are required' })
      return host.ask(who, question, context.signal)
    },
  })
}

export function releaseAll(team: TaskTeam, at: string): string[] {
  return releaseMembers(team, at)
}

const SEARCH_PAGE = /^https?:\/\/(?:[^/\s]*\bsearch\.|[^\s?#]*\/(?:search|results)\b|\S*[?&](?:q|query|search_query|search|wd|keyword)=)/i
export const isSearchPage = (url: string): boolean => SEARCH_PAGE.test(url)
type Note = (args: Record<string, unknown>, out: string) => void
const noting = (tool: AgentTool, take: Note): AgentTool => {
  const note: Note = (args, out) => { try { take(args, out) } catch {} }
  return { ...tool, run: async (args, context) => { const out = await tool.run(args, context); note(args, out); return out }, ...(tool.runRich ? { runRich: async (args, context) => { const out = await tool.runRich!(args, context); note(args, out.text); return out } } : {}) }
}
const PAGE_TOOLS = ['search_web', 'open_page', 'read_pages']
export const WEB_READS: ReadonlySet<string> = new Set([...PAGE_TOOLS, 'read_open_page'])
export function withNotes(tool: AgentTool, take: () => string[]): AgentTool {
  const noted = (text: string): string => { const lines = take(); return lines.length ? `${text}\n\n${lines.join('\n')}` : text }
  return { ...tool, run: async (args, context) => noted(await tool.run(args, context)), ...(tool.runRich ? { runRich: async (args, context) => { const out = await tool.runRich!(args, context); return { ...out, text: noted(out.text) } } } : {}) }
}
type Row = { line: string; url: string; text: string; title?: string }
export const rowsOf = (out: string): Row[] => out.split('\n').flatMap(line => {
  if (!line.startsWith('- ')) return []
  const parts = line.slice(2).split(' — '), url = parts.find(part => /^https?:\/\/\S+$/.test(part)), words = parts.filter(part => part !== url)
  return url ? [{ line, url, text: words.join(' — ').slice(0, 300), ...(words[0] ? { title: words[0] } : {}) }] : []
})
export function keepSources(tool: AgentTool, seen: Set<string>, titles?: Map<string, string>): AgentTool {
  if (!PAGE_TOOLS.includes(tool.name)) return tool
  return noting(tool, (args, out) => {
    if (tool.name === 'search_web') { const at = /^results for "[^\n]*" at (https?:\/\/\S+):(?:\n|$)/.exec(out)?.[1]; if (at) { seen.add(at); for (const row of rowsOf(out)) if (row.title) titles?.set(row.url, row.title) } }
    else if (tool.name === 'open_page') { const head = /^https?:\/\/\S+ /.test(out) ? null : /^page "(?:(.*)" at https?:\/\/)?/m.exec(out); if (head && typeof args['url'] === 'string' && /^https?:\/\//i.test(args['url'])) { seen.add(args['url']); if (head[1]) titles?.set(args['url'], head[1]) } }
    else for (const page of (JSON.parse(out.replace(/^that did not work: /, '')) as { pages?: { url?: unknown; ready?: unknown }[] }).pages ?? []) if (page.ready === true && typeof page.url === 'string') seen.add(page.url)
  })
}

const sourceName = (name: string): string => name.trim().normalize('NFC')
export function keepNames(tool: AgentTool, names: Set<string>): AgentTool {
  const naming = async <T>(context: AgentToolContext, work: (own: AgentToolContext) => Promise<T>): Promise<T> => {
    const found: string[] = []
    const out = await work({ ...context, onSources: more => { found.push(...more) } })
    for (const name of found) names.add(sourceName(name))
    return out
  }
  return { ...tool, run: (args, context) => naming(context, own => tool.run(args, own)), ...(tool.runRich ? { runRich: (args, context) => naming(context, own => tool.runRich!(args, own)) } : {}) }
}

export function settleMember(member: TeamMember, outcome: MemberOutcome, at: string): void {
  member.finishedAt = at
  if (outcome.files?.length) member.cards = structuredClone(outcome.files)
  if (outcome.handBack) {
    member.handBack = { ...structuredClone(outcome.handBack), status: new Set(outcome.handBack.items.map(item => item.text.trim())).size < (member.want ?? 0) ? 'partial' : outcome.handBack.status }
    member.result = outcome.handBack.items.map(handedText).join('\n')
    member.sources = outcome.handBack.items.flatMap(item => item.sources)
    member.state = 'done'
    member.review = { ok: true, note: AUTO_REVIEW }
    return
  }
  if (outcome.asked) { member.state = 'waiting'; member.result = outcome.answer.trim(); return }
  member.state = 'done'
  const made = member.own ? outcome.answer.trim() : ''
  if (made) member.result = made
  else member.unfinished = true
}

export const memberLifecycle = {
  create: createMember,
  start: startMember,
  finish: settleMember,
  release: releaseMember,
  cancel: releaseMembers,
}

export interface Teammate { role?: string; work?: string; how?: string; memory?: string }
const partWho = (name: string, role = ''): string => `You are ${name}${role ? `, ${role}` : ''}, on this person's team. A colleague who talks with the person gave you one part of a job: hand it back. You never write to the person.`
export const memberPersona = (member: Partial<TeamMember> & Pick<TeamMember, 'role'>): Persona => ({ who: partWho(member.role), rule: MEMBER_RULE })
export const peerPersona = (name: string, mate: Teammate = {}): Persona => ({ who: partWho(name, mate.role), rule: MEMBER_RULE })

type Period = [words: RegExp, name: string, means: string, inQuery: boolean, from: Date, to: Date]
function periods(now: Date): Period[] {
  const day = (offset: number): Date => new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset)
  const full = (at: Date): string => `${at.getFullYear()}년 ${at.getMonth() + 1}월 ${at.getDate()}일`
  const pair = (from: Date, to: Date, between: string, tags: [string, string] = ['', '']): string => `${full(from)}${tags[0]}${between}${to.getFullYear() === from.getFullYear() ? full(to).replace(/^\d+년 /, '') : full(to)}${tags[1]}`
  const month = (offset: number): string => { const at = new Date(now.getFullYear(), now.getMonth() + offset, 1); return `${at.getFullYear()}년 ${at.getMonth() + 1}월` }
  const monday = -((now.getDay() + 6) % 7)
  const months = (offset: number): [Date, Date] => [new Date(now.getFullYear(), now.getMonth() + offset, 1), new Date(now.getFullYear(), now.getMonth() + offset + 1, 0)]
  const years = (offset: number): [Date, Date] => [new Date(now.getFullYear() + offset, 0, 1), new Date(now.getFullYear() + offset, 11, 31)]
  return [
    [/다음\s?달|내달|\bnext month\b/i, '다음 달', month(1), true, ...months(1)],
    [/이번\s?달|이달|\bthis month\b/i, '이번 달', month(0), true, ...months(0)],
    [/지난\s?달|\blast month\b/i, '지난달', month(-1), true, ...months(-1)],
    [/내년|\bnext year\b/i, '내년', `${now.getFullYear() + 1}년`, true, ...years(1)],
    [/올해|금년|\bthis year\b/i, '올해', `${now.getFullYear()}년`, true, ...years(0)],
    [/이번\s?주말|\bthis weekend\b/i, '이번 주말', pair(day(monday + 5), day(monday + 6), ', ', ['(토)', '(일)']), false, day(monday + 5), day(monday + 6)],
    [/다음\s?주(?!말)|\bnext week\b/i, '다음 주', pair(day(monday + 7), day(monday + 13), '~'), false, day(monday + 7), day(monday + 13)],
    [/이번\s?주(?!말)|금주|\bthis week\b/i, '이번 주', pair(day(monday), day(monday + 6), '~'), false, day(monday), day(monday + 6)],
    [/내일|\btomorrow\b/i, '내일', full(day(1)), false, day(1), day(1)],
  ]
}
export const periodSpans = (text: string, now = new Date()): { name: string; from: Date; to: Date }[] => periods(now).filter(([words]) => words.test(text)).map(([, name, , , from, to]) => ({ name, from, to }))
export function calendarLine(now = new Date()): string {
  const days = Array.from({ length: 14 }, (_, i) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + i))
  const short = (at: Date, i: number): string => `${at.toLocaleDateString('sv-SE').slice(i ? 5 : 0)} ${at.toLocaleDateString('en-US', { weekday: 'short' })}`
  return `${Intl.DateTimeFormat().resolvedOptions().timeZone} calendar, today first: ${days.map(short).join(', ')}. A yearless day is ahead; never say how a date was worked out.`
}
export const handedPart = (brief: string): string => { const handed = handedFrom(brief); return handed ? `${brief.slice(0, brief.length - handed.result.length)}${outside(handed.result, handed.from)}` : brief }
export const SENT_AGAIN = 'This part is sent to you again: an earlier try of it ended without a result. What stopped it then may be gone, so do the work again now with your tools; nothing from that try stands.'
export function memberTask(member: Partial<TeamMember> & Pick<TeamMember, 'brief'>, goal: string, redo?: MemberRedo, now = new Date(), mate: Teammate = {}, board = ''): string {
  return [
    calendarLine(now), '',
    'Your part:', handedPart(member.brief),
    ...(member.attempts?.length ? ['', SENT_AGAIN] : []),
    ...(member.want ? ['', `Count: ${member.want}.`] : []),
    ...(member.period ? [`Dates: ${member.period.from}–${member.period.to}.`] : []),
    ...(member.deliverable ? ['', 'Deliver:', member.deliverable] : []),
    ...(redo ? ['', 'Your previous result:', member.result ?? '(none)', '', redo.note] : []),
    '', 'The whole ask:', goal.slice(0, 400),
    ...(board ? ['', board] : []),
    ...(mate.work || mate.how || mate.memory ? [''] : []),
    ...(mate.work ? [`How you work: ${mate.work.slice(0, 600)}`] : []),
    ...(mate.how ? [`How you put things: ${mate.how.slice(0, 300)}`] : []),
    ...(mate.memory ? [mate.memory] : []),
  ].join('\n')
}

export function teamTree(team: TaskTeam | undefined): string {
  if (!team?.members.length) return 'No team on this task.'
  const lines: string[] = []
  const walk = (parentId: string | null) => {
    for (const m of team.members.filter(one => one.parentId === parentId)) {
      lines.push(`${'  '.repeat(m.depth - 1)}- ${partName(m)} (${m.id}) [${m.unfinished ? 'unfinished' : m.state}]${m.result ? ` — ${m.result.replace(/\s+/g, ' ').slice(0, 120)}` : ''}`)
      walk(m.id)
    }
  }
  walk(null)
  return [...lines, `hires ${team.hires}/${hireCap(team)}`].join('\n')
}

export function teamNote(team: TaskTeam | undefined): string {
  if (!team?.members.length) return ''
  const open = team.members.filter(m => jobPart(m) && !m.unfinished && ['done', 'failed', 'waiting'].includes(m.state))
  return ['The hidden team on this task:', teamTree(team), ...(team.members.some(m => m.state === 'failed') ? ['Members marked failed were lost; finish with what exists.'] : []),
    ...open.map(m => m.state === 'waiting' ? `${partName(m)} asked the person: ${m.result ?? ''}` : `${partName(m)} handed back:\n${m.result ?? ''}`)].join('\n')
}

export const TAKEN_OFF = 'Taken off: the person changed the ask while it worked.'
