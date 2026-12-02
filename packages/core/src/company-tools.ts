import type { AgentTool } from './agent-loop.js'
import { BOT_LABEL_CHARS } from './bot-fields.js'
import { loadBotMemory, memoryIds, mergeMemory, renderMemory, type BotMemoryFile } from './bot-memory.js'
import { createBot, loadArchivedBots, loadBots, restoreBot, updateBot, type Bot } from './bots.js'
import { SOURCE_TITLES_RULE, type DelegatedTask } from './delegated-tasks.js'
import { recordFacts } from './bot-memory.js'
import { appendBotTurn } from './bots.js'
import { createMember, delivered, releaseMember, handedFrom, hireRefusal, logTask, TEAM_MAX_DEPTH, TEAM_MAX_HIRES, type MemberData, type TaskTeam, type TeamMember } from './delegated-tasks.js'
import { datedQuery, pointQueries, sourceName, TAKEN_OFF, withoutRelativeTime } from './team-hire-tools.js'
import type { VaultPaths } from './vault.js'
export { handedFrom }

export const employees = (bots: readonly Bot[]): Bot[] => bots.filter(bot => bot.primary !== true && !!bot.label?.trim())

const tail = (word: string): number => { const code = word.trim().charCodeAt(word.trim().length - 1) - 0xac00; return code >= 0 && code <= 11171 ? code % 28 : 0 }
const josa = (word: string, closed: string, open: string): string => `${word}${tail(word) ? closed : open}`

const NAME_TAIL = /^이?\s*(님|씨)?(이?(한테|에게|랑|는|가|도|의)|은|는|이|가|과|와|을|를|야|아|하고)?$/u
export function teamName(word: string, known: readonly string[]): string | undefined {
  const said = word.trim()
  return known.map(name => name.trim()).filter(name => name && said.startsWith(name) && NAME_TAIL.test(said.slice(name.length))).sort((a, b) => b.length - a.length)[0]
}
const bareName = (word: string): string => { const name = word.trim().replace(/\s*(님|씨)$/u, ''); return Array.from(name).length >= 3 && name.endsWith('이') && tail(name.slice(0, -1)) ? name.slice(0, -1) : name }

const said = (value: unknown, max: number): string => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
const rows = (value: unknown): Record<string, unknown>[] => Array.isArray(value) ? value.filter((one): one is Record<string, unknown> => typeof one === 'object' && one !== null) : []

const who = { type: 'string' } as const

const VOICES = ['차분하고 또박또박', '밝고 시원시원하게', '담백하고 짧게']
const VOICE_LINE = /\n?^말투: (.+)$/mu
export const voiceOf = (bot: Pick<Bot, 'purpose'>): string | undefined => VOICE_LINE.exec(bot.purpose)?.[1]?.trim() || undefined
export const workOf = (purpose: string): string => purpose.replace(VOICE_LINE, '').trim()
export const withVoice = (work: string, voice: string): string => `${work.trim().slice(0, 1900)}\n말투: ${voice.replace(/\s+/g, ' ').trim().slice(0, 80)}`.trim()
export const nextVoice = (team: readonly Pick<Bot, 'purpose'>[], taken: readonly string[] = []): string => { const used = [...team.map(voiceOf), ...taken]; return VOICES.find(voice => !used.includes(voice)) ?? VOICES[used.length % VOICES.length]! }

const clip = (text: string, max: number): string => { const line = text.replace(/\s+/g, ' ').trim(); return Array.from(line).length > max ? `${Array.from(line).slice(0, max).join('')}…` : line }
const BUSY = ['hired', 'working', 'reviewing']

const VERB_NOUNS: [RegExp, string][] = [[/찾아\s*(봐|보고)?$/u, '찾기'], [/알아\s*(봐|보고)$|알려$/u, '알아보기'], [/(써|쓰고)$/u, '쓰기'], [/(뽑아|뽑고)$/u, '뽑기'], [/(만들어|만들고)$/u, '만들기'], [/(골라|고르고)$/u, '고르기']]
export function jobTitle(brief: string): string {
  let line = (handedFrom(brief)?.brief ?? brief).split('\n')[0]!.replace(/^[#|<`\s-]+/, '').replace(/\s*\([^()]*\)/g, '').replace(/[\s.!?~。]+$/u, '')
  line = line.replace(/(\S+?)게\s*(?:해|시켜)(?:\s*(?:줘요?|주세요))?$/u, '$1기')
  const asked = line.replace(/\s*(?:줘요?|주세요|줄래요?|주라)$/u, '').replace(/해서\s*(?:\S+\s+){0,2}(?:정리|알려|전달|말|보여)(?:해)?$/u, '해')
  if (asked !== line || /(하고|해서|하기)$/u.test(line)) line = asked.replace(/([가-힣])\s*(?:해|하고|해서|하기)$/u, '$1')
  for (const [verb, noun] of VERB_NOUNS) line = line.replace(verb, noun)
  return clip(line.replace(/([가-힣]{2,})[을를]\s+(\S+)$/u, '$1 $2'), 40)
}
export const topicOf = (brief: string): string => clip(withoutRelativeTime(jobTitle(brief).replace(/\s*(?:찾기|알아보기|쓰기|뽑기|만들기|고르기)$/u, '').replace(DOING_NOUN, '')).replace(/(?:이번|다음|지난|저번)\s?(?:주말|주|달)\s*/gu, '').trim(), 20).replace(/…$/u, '')
const OWN_BOX = /날씨|기온|미세먼지|환율|주가|시세/u
const UPDATES = /\s*(?:신기능|새(?:로운)?\s*기능|(?:기능\s*)?업데이트)(?:\s*(?:발표|소식))?/u
const KIND = /앱|어플|서비스|툴|도구|플랫폼|프로그램|소프트웨어|사이트/u
export function searchWords(brief: string, now = new Date(), about = ''): string | undefined {
  const title = jobTitle(brief)
  if (title.endsWith('…') || handedFrom(brief)) return undefined
  let words = title.replace(/\s*(?:조사|정리|찾기|알아보기|확인|검색)$/u, '').trim()
  if (!OWN_BOX.test(words)) words = withoutRelativeTime(words)
  if (UPDATES.test(words)) {
    const what = words.replace(new RegExp(UPDATES.source, 'gu'), ' ').replace(/([가-힣A-Za-z])의(?=\s|$)/gu, '$1').replace(/\s+/g, ' ').trim()
    if (!what) return undefined
    const kind = KIND.test(what) ? '' : KIND.exec(about)?.[0] ?? (/경쟁사/u.test(about) ? '앱' : '')
    words = [what, kind, '새 기능 업데이트'].filter(Boolean).join(' ')
  }
  return Array.from(words).length < 4 ? undefined : datedQuery(words, brief, now)
}
const MAKERS: [RegExp, string, string][] = [[/노션/u, 'Notion', 'Notion releases'], [/슬랙/u, 'Slack', 'Slack release notes'], [/리니어/u, 'Linear', 'Linear changelog'], [/피그마/u, 'Figma', 'Figma release notes'], [/지라/u, 'Jira', 'Jira Cloud release notes'], [/깃허브|깃헙/u, 'GitHub', 'GitHub changelog'], [/디스코드/u, 'Discord', 'Discord patch notes'], [/(?<![가-힣])줌(?![가-힣])/u, 'Zoom', 'Zoom release notes'], [/트렐로/u, 'Trello', 'Trello what\'s new'], [/아사나/u, 'Asana', 'Asana what\'s new'], [/챗지피티|챗GPT/u, 'ChatGPT', 'ChatGPT release notes'], [/클로드/u, 'Claude', 'Claude release notes'], [/커서(?![가-힣])/u, 'Cursor', 'Cursor changelog'], [/팀즈/u, 'Microsoft Teams', 'Microsoft Teams what\'s new'], [/드롭박스/u, 'Dropbox', 'Dropbox release notes'], [/에어테이블/u, 'Airtable', 'Airtable what\'s new']]
const PERIOD_JOB = /(?:이번|지난|저번)\s?(?:주|달)|요즘|최근|오늘|어제/u
const LIST_JOB = /일정|목록|리스트|[가-힣]들(?:\s|$)/u
const OTHER_WORDS: [RegExp, string][] = [[/행사/u, '컨퍼런스 세미나 밋업'], [/맛집/u, '식당 추천'], [/전시회?/u, '박람회 전시'], [/공연/u, '콘서트 뮤지컬'], [/축제/u, '페스티벌'], [/카페/u, '카페 추천 모음']]
export interface FirstSearch { query: string; news?: true; maker?: string }
export function makerOf(words: string, about = '', latin = true): { name: string; query: string } | undefined {
  for (const text of [words, about]) {
    const given = /([가-힣]{2,})\s*\(\s*([A-Za-z][A-Za-z0-9.&' -]{1,30}?)\s*\)/u.exec(text)
    if (given && words.includes(given[1]!)) return { name: given[2]!, query: `${given[2]!} changelog` }
  }
  const known = MAKERS.find(([ko]) => ko.test(words))
  if (known) return { name: known[1], query: known[2] }
  const named = latin ? /(?<![A-Za-z])([A-Z][A-Za-z0-9]{2,})(?![A-Za-z])/.exec(words)?.[1] : undefined
  return named ? { name: named, query: `${named} changelog` } : undefined
}
export function firstSearches(member: Pick<TeamMember, 'brief' | 'query'>, about = ''): FirstSearch[] {
  const query = member.query?.trim(), line = (handedFrom(member.brief)?.brief ?? member.brief).split('\n')[0]!
  if (!query || handedFrom(member.brief)) return []
  const title = jobTitle(member.brief), updates = UPDATES.test(title)
  const maker = makerOf(withoutRelativeTime(updates ? title.replace(new RegExp(UPDATES.source, 'gu'), ' ') : title), about, updates)
  const news: FirstSearch = { query, ...(PERIOD_JOB.test(line) ? { news: true as const } : {}) }
  if (maker && maker.query.toLowerCase() !== query.toLowerCase()) return [news, { query: /[가-힣]/.test(maker.query) ? maker.query : `${maker.query} 업데이트`, maker: maker.name }]
  if (updates) return [news]
  if (!LIST_JOB.test(line)) return pointQueries(query).map(one => ({ query: one }))
  const plain = query.replace(/\s*(?:일정|목록|리스트)(?=\s|$)/u, '').trim(), other = OTHER_WORDS.find(([kind]) => kind.test(plain))
  const second = other ? plain.replace(other[0], other[1]) : `${plain} 모음`
  return second.toLowerCase() === query.toLowerCase() ? [{ query }] : [{ query }, { query: second }]
}
const makersOwn = (row: string, maker: string): boolean => {
  const url = row.slice(2).split(' — ')[1] ?? ''
  try {
    const host = new URL(url).hostname.toLowerCase(), name = maker.toLowerCase().replace(/\s+/g, '')
    return host.split('.').includes(name) || [sourceName(url), sourceName(url, true)].some(said => said.toLowerCase() === maker.toLowerCase())
  } catch { return false }
}
export function makerFirst(found: string, maker: string): { found: string; own: boolean } {
  const lines = found.split('\n'), at = lines.flatMap((line, i) => line.startsWith('- ') ? [i] : []), rows = at.map(i => lines[i]!)
  const own = rows.filter(row => makersOwn(row, maker)), sorted = [...own, ...rows.filter(row => !own.includes(row))]
  at.forEach((i, k) => { lines[i] = sorted[k]! })
  return { found: lines.join('\n'), own: own.length > 0 }
}
export function firstFound(founds: readonly (FirstSearch & { found: string; own?: boolean })[]): string {
  if (founds.length === 1) return `\n\nResults of the search already run for you ("${founds[0]!.query}"). When they hold what your part asks, answer from them now; search once more in other words only when they do not.\n${founds[0]!.found}`
  const maker = founds.find(one => one.own)
  return `\n\nResults of the searches already run for you, side by side. Answer from them; search again only when none holds what your part asks.${maker ? ` The first row under "${maker.query}" is ${maker.maker}'s own updates page. When your part is about what ${maker.maker} has put out or changed, read that one page (read_pages) and answer from its newest dated entry, ${MAKER_NOTE} Otherwise answer from the other results, and from that page only what it says about your part.` : ''}${founds.map(one => `\n\n[${one.query}]\n${one.found}`).join('')}`
}
const MAKER_NOTE = 'in Korean, with its date and that page as your one address. When the entry is inside the time your part asks about, say it as the news. When it is not, say that, then the newest one: "이번 주엔 새로 낸 게 없어요. 최근엔 <date>에 <thing>이 나왔어요." with that page\'s address.'
const jobOf = (member: TeamMember): string => { const title = member.title?.trim() || jobTitle(member.brief); return title.endsWith('…') && member.topic?.trim() ? member.topic.trim() : title }
const DOING_NOUN = /(정리|조사|요약|번역|분석|비교|검토|확인|작성|추천|계산|취합)$/u
const COUNT_WORDS: Record<string, number> = { 두: 2, 세: 3, 네: 4, 다섯: 5 }
export function askedCount(brief: string): number {
  const said = /(\d{1,2}|두|세|네|다섯)\s*(?:개|가지|줄|건|편|문장)(?![가-힣]*월)/u.exec((handedFrom(brief)?.brief ?? brief).split('\n')[0]!)?.[1]
  const n = said ? COUNT_WORDS[said] ?? Number(said) : 0
  return n >= 2 && n <= 10 ? n : 0
}

function liveWork(bot: Bot, tasks: readonly DelegatedTask[]): { name: string; working?: string | undefined; waiting?: string | undefined; last?: { at: string; what: string; unfinished: boolean } | undefined } {
  const own = tasks.filter(task => task.botId === bot.id)
  const parts = tasks.flatMap(task => (task.team?.members ?? []).filter(member => member.botId === bot.id).map(member => ({ member, open: task.state === 'running' || task.state === 'waiting', at: member.finishedAt ?? task.updatedAt })))
  const part = (state: (member: TeamMember) => boolean): string | undefined => { const hit = parts.find(one => one.open && state(one.member)); return hit && jobOf(hit.member) }
  const goal = (...states: string[]): string | undefined => { const hit = own.find(task => states.includes(task.state)); return hit && jobTitle(hit.goal) }
  const working = goal('running', 'queued') ?? part(member => BUSY.includes(member.state))
  const waiting = working ? undefined : goal('waiting') ?? part(member => member.state === 'waiting')
  const last = [...own.filter(task => task.state === 'done').map(task => ({ at: task.updatedAt, what: jobTitle(task.goal), unfinished: false })), ...parts.filter(one => one.member.state === 'done' || one.member.state === 'released').map(one => ({ at: one.at, what: jobOf(one.member), unfinished: !!one.member.unfinished }))].sort((a, b) => b.at.localeCompare(a.at))[0]
  return { name: bot.name.trim(), working, waiting, last }
}

export const TEAM_MEMORY = '_team'
export async function teamRecord(paths: VaultPaths): Promise<BotMemoryFile> {
  const ids = (await memoryIds(paths)).filter(id => id === TEAM_MEMORY || id.startsWith(`${TEAM_MEMORY}-`))
  const all = mergeMemory(...await Promise.all(ids.map(id => loadBotMemory(paths, id))))
  return { facts: all.facts, turns: all.turns }
}

export async function teamContext(paths: VaultPaths, self: string, tasks: readonly DelegatedTask[]): Promise<string> {
  const team = (await loadBots(paths)).filter(bot => !bot.primary && bot.id !== self)
  if (!team.length) return ''
  return [
    'Your team now, from live state:',
    ...team.map(bot => {
      const live = liveWork(bot, tasks), role = bot.label?.trim()
      return `- ${live.name}${role ? ` (${role})` : ''}. Now: ${live.working ? `working on ${live.working}` : live.waiting ? `waiting for an answer on ${live.waiting}` : 'no work in hand'}${live.last ? `. Last ${live.last.unfinished ? 'left unfinished' : 'finished'}: ${live.last.what} (${live.last.at.slice(0, 10)})` : ''}.`
    }),
  ].join('\n')
}

export async function teamDone(paths: VaultPaths, tasks: readonly DelegatedTask[], from: string, to: string): Promise<{ done: string[]; renamed?: { was: string; is: string }[] }> {
  const team = (await loadBots(paths)).filter(bot => !bot.primary)
  const done = (await teamRecord(paths)).facts.filter(fact => { const day = ymd(new Date(fact.at)); return day >= from && day <= to }).sort((a, b) => a.at.localeCompare(b.at)).map(fact => fact.text)
  const renamed = new Map(tasks.flatMap(task => task.team?.members ?? []).flatMap(m => { const is = team.find(bot => bot.id === m.botId)?.name.trim(); return is && is !== m.role && !team.some(bot => bot.name.trim() === m.role) ? [[m.role, is] as const] : [] }))
  return { done, ...(done.length && renamed.size ? { renamed: [...renamed].map(([was, is]) => ({ was, is })) } : {}) }
}

const ymd = (day: Date): string => `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`

export interface AssignHost {
  change<T>(work: (task: DelegatedTask, tasks?: readonly DelegatedTask[]) => T): Promise<T | undefined>
  release(ids: string[]): Promise<void>
  later(ids: string[]): Promise<void>
  running(): Promise<Array<Pick<AssignHost, 'change' | 'later' | 'release'> & { parts: TeamMember[] }>>
  held(botId: string, tasks: readonly DelegatedTask[]): { task: DelegatedTask; member: TeamMember } | undefined
  job(taskId: string): Pick<AssignHost, 'change' | 'later'>
}

const READS_WEB = /조사|검색|찾아|알아\s*[봐보]|최신|뉴스|확인/u
export const writesFromHandover = (brief: string): boolean => !READS_WEB.test(brief)

export const handoffBrief = (brief: string, from: string, result: string, job = ''): string => {
  const what = clip((handedFrom(job)?.brief ?? job).split('\n')[0]!.replace(/[()]/g, ' '), 80)
  return `${brief}\n\nHanded over by ${from}${what ? ` (their job: ${what})` : ''}. Work from this result, and keep the facts you use from it as they are:\n${result.replace(CUT_SHORT, '')}`
}
export function chainPart(task: DelegatedTask, m: TeamMember & { then: NonNullable<TeamMember['then']> }, at: string): string {
  const to = createMember(task, m.parentId, { role: m.then.who, brief: handoffBrief(m.then.brief, m.role, m.handBack ? JSON.stringify(m.handBack) : m.result ?? '', m.brief), botId: m.then.botId, givenBy: { task: task.id, part: m.id }, ...(m.then.voice ? { voice: m.then.voice } : {}), title: jobTitle(m.then.brief), ...(writesFromHandover(m.then.brief) ? { writer: true as const } : { lookup: true }), ...(m.background ? { background: true as const } : {}), ...(m.late ? { late: true as const } : {}) }, at, true).id
  logTask(task, `${m.role} handed over to ${m.then.who}`)
  return to
}

export async function employeeNote(paths: VaultPaths, botId: string, now?: Date, kind?: 'writer'): Promise<string> {
  const bots = await loadBots(paths), bot = bots.find(one => one.id === botId)
  if (!bot) return ''
  let voice = voiceOf(bot)
  if (!voice && bot.label?.trim() && !bot.primary) {
    voice = VOICES[Math.max(0, employees(bots).indexOf(bot)) % VOICES.length]!
    await updateBot(paths, bot.id, { purpose: withVoice(bot.purpose, voice) }).catch(() => undefined)
  }
  const temper = voice && kind !== 'writer' ? ` Your temperament: ${JSON.stringify(voice)}. Let it show in how you put things; never a fixed catchphrase or ending, and never describe it.` : ''
  const memory = renderMemory(await loadBotMemory(paths, botId), now)
  return ` You are ${bot.name}${bot.label?.trim() ? `, ${bot.label.trim()}` : ''}, one of the agents on the person's team; the lead is the one the person talks to and passes your result on. Your role: ${clip(workOf(bot.purpose) || bot.label || bot.name, 600)}${temper}${memory ? `\nWhat you remember from your earlier work:\n${memory}` : ''}`
}

export const WRITER_RULE = 'Everything this part needs is in the brief; you look nothing up. Write only the finished deliverable, in the person\'s language and the register it needs, exactly as many pieces as asked, a paragraph each, with no draft, alternative, remark or numbering. Work made from a teammate\'s find keeps at least one of its facts as it is.'

export async function employeeWriteBack(paths: VaultPaths, job: { botId: string; brief: string; result: string; title?: string; data?: MemberData | undefined }, now = new Date(), busy: () => boolean = () => false): Promise<void> {
  const bots = await loadBots(paths), bot = bots.find(one => one.id === job.botId)
  if (!bot) return
  const at = now.toISOString(), from = handedFrom(job.brief)
  const result = job.result.startsWith('Failed: ') ? '' : job.result.trim()
  const found = result.replace(CUT_SHORT, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(ADDRESS, '').replace(/\s+[—–-]\s*(?=\n|$)/g, '').replace(/\s+/g, ' ').trim()
  const what = `${job.title?.trim() || jobTitle(job.brief)}${from ? ` (${from.from}한테 받아서)` : ''}`, tail = ` (${bot.name}, ${ymd(now)})`
  const line = `${what} → ${job.data ? brought(job.data) : found ? clip(found, Math.max(20, 150 - Array.from(what).length - tail.length)) : UNFINISHED}${tail}`
  await recordFacts(paths, bot.id, [line], now)
  await recordFacts(paths, TEAM_MEMORY, [line], now)
  if (!found) return
  while (busy()) await new Promise(resolve => setTimeout(resolve, WRITE_BACK_POLL_MS))
  await Promise.all([appendBotTurn(paths, bot.id, { role: 'user', text: job.brief, at }), appendBotTurn(paths, bot.id, { role: 'assistant', text: result.replace(CUT_SHORT, ''), at })])
}
const WRITE_BACK_POLL_MS = 500
const UNFINISHED = '다 못 끝냈어요'
const NOTHING_NEW = '새로 나온 게 없었어요'
const brought = (d: MemberData): string => {
  const items = d.facts.filter(f => !f.listing && !f.rest), first = items[0]?.name?.trim()
  if (d.items?.length) return `${d.items.length}개 써 왔어요`
  if (d.nothing || !d.facts.length) return d.nothing ? NOTHING_NEW : '못 찾았어요'
  return items.length > 1 ? `${first ? `${first} 등 ` : ''}${items.length}개 찾았어요` : first ? `${josa(first, '을', '를')} 찾았어요` : '찾았어요'
}

const ADDRESS = /https?:\/\/[^\s)\]>"'|]+/g
export const CUT_SHORT = /\n\((?:[^()\n]*한도에서 멈춤[^()\n]*|stopped at [^()\n]*)\)$/
const atWork = (m: TeamMember): boolean => m.state === 'hired' || m.state === 'working'
const named = (m: TeamMember, name: string): boolean => m.parentId === null && (name === m.id || name === m.topic || name === m.role)
const runningNow = (members: readonly TeamMember[]): string => members.filter(m => m.parentId === null && atWork(m)).map(m => `${m.role}${m.topic ? ` (${m.topic})` : ''}`).join(', ')
export type PartOutcome = 'found' | 'nothing-in-period' | 'working' | 'unfinished'
export const partOutcome = (m: TeamMember): PartOutcome => atWork(m) ? 'working' : m.data?.nothing ? 'nothing-in-period' : m.data?.facts.length || m.data?.items?.length || (!m.unfinished && !m.data && !!delivered(m)) ? 'found' : 'unfinished'

function partsOf(task: DelegatedTask | undefined, background: boolean): TeamMember[] {
  const all = (task?.team?.members ?? []).filter(m => (!background || m.background) && !!m.botId && !(m.state === 'released' && !m.result))
  if (!all.some(m => m.late)) return all
  if (task!.team!.lateTold) return all.filter(m => m.late)
  return all.map(m => { if (!m.late) return m; const still: TeamMember = { ...m, state: 'working' }; delete still.result; return still })
}
const handsIn = (members: readonly TeamMember[]): boolean => members.some(m => m.state === 'waiting' || !!m.files?.length || /\]\(engram-artifact:/.test(m.result ?? ''))
const reportable = (task: DelegatedTask | undefined): TeamMember[] | undefined => {
  const members = partsOf(task, true)
  return !members.length || handsIn(members) ? undefined : members
}
export function lateParts(task: DelegatedTask): string[] {
  const parts = (task.team?.members ?? []).filter(m => m.background && !!m.botId && m.parentId === null)
  const open = parts.filter(atWork)
  return task.team?.lateTold || parts.some(m => m.late) ? [] : open.map(m => m.id)
}
export function markLate(task: DelegatedTask): string[] { const ids = lateParts(task); for (const m of task.team?.members ?? []) if (ids.includes(m.id)) m.late = true; return ids }
export function lateShown(task: DelegatedTask): void {
  const team = task.team
  if (!team?.members.some(m => m.late)) return
  if (!team.lateTold) team.lateTold = true
  else if (!team.members.some(m => m.late && atWork(m))) team.lateDone = true
}
export const lateOwed = (task: DelegatedTask): boolean => !!task.team?.members.some(m => m.late) && !task.team.lateDone

const handBack = (m: TeamMember): Record<string, unknown> => ({ who: m.role, ...(m.topic ? { part: m.topic } : {}), state: atWork(m) ? 'working' : m.review ? (m.review.ok ? 'done' : 'failed') : m.state, result: m.result ?? '', ...(m.sources?.length ? { sources: m.sources } : {}), ...(m.files?.length ? { files: m.files } : {}), ...(m.state === 'waiting' ? { id: m.id, ask: m.result ?? '' } : {}) })
export function handBacks(members: readonly TeamMember[], added: readonly string[] = []): string {
  return JSON.stringify({ ...(added.length ? { added } : {}), reports: members.map(handBack), note: ASSIGN_NOTE })
}
export function employeesAnswer(task: DelegatedTask | undefined): string | undefined {
  const members = reportable(task)
  return members && handBacks(members)
}

export const REPORT_WRITER_MS = 4000

const ASSIGN_MAX = 4
const ASSIGN_NOTE = 'One merged answer: each part under its teammate\'s name with its source link; say which part is missing. ' + SOURCE_TITLES_RULE

const HELPER = 'helper'
const NO_JOB = 'This thread has no running job to add parts to.'
const JOB_ENDED = 'The job ended before these parts could start.'
const newTeam = (): TaskTeam => ({ members: [], hires: 0, maxHires: TEAM_MAX_HIRES, maxDepth: TEAM_MAX_DEPTH, big: false })
const DAY = /^\d{4}-\d{2}-\d{2}$/
const object = (value: unknown): Record<string, unknown> | undefined => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
const periodOf = (value: unknown): { period: { from: string; to: string } } | Record<string, never> => {
  const from = said(object(value)?.['from'], 10), to = said(object(value)?.['to'], 10)
  return DAY.test(from) && DAY.test(to) && from <= to ? { period: { from, to } } : {}
}
const wantOf = (value: unknown): { want: number } | Record<string, never> => Number.isInteger(value) && (value as number) > 0 ? { want: value as number } : {}

type Part = { who: string; brief: string; make: boolean; want?: number; period?: { from: string; to: string } }
type Then = { who: string; brief: string; after: string }
type Running = Awaited<ReturnType<AssignHost['running']>>[number]
const partOf = (row: Record<string, unknown>): Part => ({ who: said(row['who'], 60), brief: String(row['brief'] ?? '').trim().slice(0, 1500), make: row['make'] === true, ...wantOf(row['want']), ...periodOf(row['period']) })
const changes = { type: 'array', items: { type: 'object' } } as const
const partsSchema = { type: 'array', maxItems: ASSIGN_MAX, items: { type: 'object', required: ['brief'], properties: { who, brief: who, want: { type: 'integer', minimum: 1 }, period: { type: 'object', required: ['from', 'to'], properties: { from: who, to: who } }, make: { type: 'boolean' } } } } as const

export function assignTool(paths: VaultPaths, host: AssignHost, changed: () => void): AgentTool {
  return {
    name: 'assign',
    description: `Start a job: hand work to teammates by name, or to an unnamed helper when nobody is named, all side by side. ONE call for the whole ask, no question, no confirmation. ask: the card: what was asked, count, period and every constraint in the person's words. parts, 1 to ${ASSIGN_MAX}: who (a team name, also when 이 or 이는 follows it; a new name adds that teammate), brief (the part, only what was asked, at most 3 lines), want (count when the ask counts), period ({from, to} as YYYY-MM-DD the items must fall in), make true only to make or change a file or act on a page. then {who, brief, after}: when after's part (default the first) hands back, who does brief with its result; if after has no part here, their current or last work goes over. Say in one line who has what before this call and nothing after it unless a part is refused; the job never waits; its one result comes back by itself.`,
    argsSchema: {
      type: 'object', additionalProperties: false, required: ['ask', 'parts'],
      properties: { ask: who, parts: partsSchema, then: { type: 'object', required: ['who', 'brief'], properties: { who, brief: who, after: who } } },
    },
    async run(args, context) {
      const parts = rows(args['parts']).map(partOf)
      const given = object(args['then'])
      const then = given ? { who: said(given['who'], 60), brief: String(given['brief'] ?? '').trim().slice(0, 1500), after: said(given['after'], 60) } : undefined
      if ((!parts.length && !then) || parts.length > ASSIGN_MAX) throw new Error(`parts needs 1 to ${ASSIGN_MAX} parts, each with a brief.`)
      const plan = await assignPlan(paths, host, changed, String(args['ask'] ?? '').trim().slice(0, 1500), context.task, parts, then)
      return typeof plan === 'string' ? plan : assignApply(host, plan)
    },
  }
}

interface AssignPlan {
  off: ((m: TeamMember) => boolean) | undefined; on: Pick<AssignHost, 'change' | 'later' | 'release'>
  then: Then | undefined; from: Bot | undefined; held: { taskId: string; id: string } | undefined; taken: TeamMember[]
  staff: Map<string, Bot>; added: { addedToTeam?: string[] }; wanted: Wanted[]; ids: string[] | undefined
}
type Wanted = { bot?: Bot; brief: string; make: boolean; want?: number; period?: { from: string; to: string }; writer?: true; then?: NonNullable<TeamMember['then']>; givenBy?: TeamMember['givenBy'] }
const NOTHING_TO_HAND = 'Has no finished work yet, so there is nothing to hand over.'
const ENDED = ['done', 'failed', 'stopped']
const lastWork = (tasks: readonly DelegatedTask[], thread: string, botId: string): { task: string; m: TeamMember } | undefined =>
  tasks.filter(task => task.botId === thread).flatMap(task => (task.team?.members ?? []).map(m => ({ task: task.id, m })))
    .filter(({ m }) => m.botId === botId && (m.state === 'done' || m.state === 'released') && m.review?.ok !== false && !!m.result && !m.result.startsWith('Failed: '))
    .sort((x, y) => (y.m.finishedAt ?? '').localeCompare(x.m.finishedAt ?? ''))[0]
const jobRefusal = (job: Running | undefined, count: number, task: DelegatedTask, tasks: readonly DelegatedTask[]): string => task.state !== 'running' && !job ? NO_JOB : hireRefusal({ ...task, team: task.team ?? newTeam() }, null, count, 0, tasks) ?? ''
function attachTo(task: DelegatedTask, id: string, then: NonNullable<TeamMember['then']>, at: string): string | boolean {
  const m = task.team?.members.find(one => one.id === id)
  if (!m?.then || m.then.botId) return false
  if (ENDED.includes(task.state) || m.state === 'failed' || m.state === 'released') { delete m.then; task.team!.hires--; return false }
  m.then = then
  return m.state === 'done' ? chainPart(task, { ...m, then }, at) : true
}

async function assignPlan(paths: VaultPaths, host: AssignHost, changed: () => void, card: string, about: string, parts: Part[], then?: Then, job?: Running, off?: (m: TeamMember) => boolean): Promise<AssignPlan | string> {
  if (job && off && !job.parts.some(m => m.parentId === null && m.state !== 'released' && off(m))) throw new Error(`Nothing in this job matches. Running now: ${runningNow(job.parts)}.`)
  const on = job ?? host
  if (parts.some(part => !part.brief) || (then && (!then.who || !then.brief))) throw new Error('Each part needs a brief; then needs who and brief.')
  if (then && !then.after && !parts.some(part => part.who)) throw new Error('then needs after: the teammate whose result goes over.')
  const active = await loadBots(paths), gone = await loadArchivedBots(paths)
  const staff = new Map(active.filter(bot => !bot.primary).map(bot => [bot.name.trim(), bot]))
  const known = [...staff.keys(), ...active.filter(bot => bot.primary).map(bot => bot.name.trim()), ...gone.map(bot => bot.name.trim())]
  const resolve = (name: string): string => name && (teamName(name, known) ?? bareName(name))
  for (const part of parts) part.who = resolve(part.who)
  if (then) { then.who = resolve(then.who); then.after = resolve(then.after) || parts.find(part => part.who)!.who }
  const source = then && !parts.some(part => part.who === then.after) ? then.after : undefined
  const refusals: { who: string; reason: string }[] = [], hiring = new Map<string, string>()
  for (const one of [...parts.filter(part => part.who), ...(then ? [then] : [])]) {
    if (staff.has(one.who) || hiring.has(one.who)) continue
    if (active.some(bot => bot.primary && bot.name.trim() === one.who)) refusals.push({ who: one.who, reason: 'This is the person\'s own bot, not a teammate.' })
    else hiring.set(one.who, `${topicOf(one.brief) || '팀'} 담당`.slice(0, BOT_LABEL_CHARS))
  }
  if (source && !staff.has(source)) refusals.push({ who: source, reason: 'Not on the team, so there is no work of theirs to hand over.' })
  if (refusals.length) return JSON.stringify({ started: [], refused: refusals })
  const from = source ? staff.get(source) : undefined
  const who = [...new Set([...hiring.keys(), ...parts.map(part => part.who || HELPER), ...(then ? [then.who] : [])])].join(', ')
  const next = (name: string, brief: string): NonNullable<TeamMember['then']> => { const bot = staff.get(name)!, voice = voiceOf(bot); return { botId: bot.id, who: name, brief, ...(voice ? { voice } : {}) } }
  const wish = (last: { task: string; m: TeamMember } | undefined): Wanted[] => {
    const first = then && !from ? parts.findIndex(part => part.who === then.after) : -1
    const wanted: Wanted[] = parts.map((part, i) => ({ ...part, ...(part.who ? { bot: staff.get(part.who)! } : {}), ...(i === first ? { then: next(then!.who, then!.brief) } : {}) }))
    if (then && from && last) wanted.push({ bot: staff.get(then.who)!, brief: handoffBrief(then.brief, from.name.trim(), last.m.result!, last.m.brief), givenBy: { task: last.task, part: last.m.id }, make: false, ...(writesFromHandover(then.brief) ? { writer: true as const } : {}) })
    return wanted
  }
  const create = (task: DelegatedTask, wanted: Wanted[], taken: TeamMember[], at: string): string[] => {
    const team = task.team ??= newTeam()
    if (card) team.ask = card
    const ids = wanted.map(one => {
      const query = !one.writer && !one.make ? searchWords(one.brief, undefined, about) : undefined, topic = topicOf(one.brief), voice = one.bot && voiceOf(one.bot)
      return createMember(task, null, {
        role: one.bot?.name ?? HELPER, brief: one.brief, ...(one.bot ? { botId: one.bot.id } : {}), ...(voice ? { voice } : {}), title: jobTitle(one.brief), ...(topic ? { topic } : {}),
        ...(one.writer ? { writer: true as const } : one.make ? {} : { lookup: true as const, ...(query ? { query } : {}) }),
        ...(one.want ? { want: one.want } : {}), ...(one.period ? { period: one.period } : {}),
        background: true as const, ...(team.lateTold && !team.lateDone ? { late: true as const } : {}), ...(one.then ? { then: one.then } : {}), ...(one.givenBy ? { givenBy: one.givenBy } : {}),
      }, at, true).id
    })
    logTask(task, job ? `Changed while working: added ${wanted.map(one => one.bot?.name ?? HELPER).join(', ') || 'nobody'}, took off ${taken.map(m => m.role).join(', ') || 'nothing'}` : `Assigned ${wanted.map(one => one.bot?.name ?? HELPER).join(', ')}`)
    return ids
  }
  const decide = (book: boolean) => (task: DelegatedTask, tasks: readonly DelegatedTask[] = [task]): { who: string; why: string } | Pick<AssignPlan, 'held' | 'taken' | 'wanted' | 'ids'> => {
    const held = from && host.held(from.id, tasks), last = from && !held ? lastWork(tasks, task.botId, from.id) : undefined
    if (from && !held && !last) return { who: source!, why: NOTHING_TO_HAND }
    const taken = off ? (task.team?.members ?? []).filter(m => m.parentId === null && m.state !== 'released' && off(m)) : []
    for (const m of task.team?.members ?? []) if (m.state !== 'released' && m.givenBy?.task === task.id && !taken.includes(m) && taken.some(one => one.id === m.givenBy!.part)) taken.push(m)
    const freed = taken.filter(m => atWork(m) || m.state === 'waiting').length
    const count = parts.length + (then && !from ? 1 : 0) + (last ? 1 : 0) - freed, same = held?.task.id === task.id, mine = count + (same ? 1 : 0)
    const why = (hiring.size || mine || off ? jobRefusal(job, mine, task, tasks) : '') || (held && !same ? hireRefusal(held.task, held.member.parentId, 1, 0, tasks) ?? '' : '')
    if (why) return { who, why }
    if (!book) return { held: undefined, taken, wanted: [], ids: undefined }
    const ended = ENDED.includes(task.state), wanted = wish(last)
    if (count && !ended) (task.team ??= newTeam()).hires += count
    if (held) { held.task.team!.hires++; held.member.then = { botId: '', who: then!.who, brief: then!.brief } }
    const at = new Date().toISOString()
    for (const m of taken) { releaseMember(m, at); m.review = { ok: false, note: TAKEN_OFF }; delete m.result; delete m.data; delete m.handBack }
    const ids = ended ? undefined : wanted.length || off ? create(task, wanted, taken, at) : []
    return { held: held ? { taskId: held.task.id, id: held.member.id } : undefined, taken: structuredClone(taken), wanted, ids }
  }
  const checked = await on.change(decide(false)) ?? { who, why: NO_JOB }
  if ('why' in checked) return JSON.stringify({ started: [], refused: [{ who: checked.who, reason: checked.why }] })
  const voices: string[] = []
  for (const [name, title] of hiring) {
    const back = gone.filter(bot => bot.name.trim() === name).at(-1)
    if (back) { staff.set(name, await restoreBot(paths, back.id)); continue }
    voices.push(nextVoice(employees(active), voices))
    const bot = await createBot(paths, { name, purpose: withVoice(title, voices.at(-1)!) })
    staff.set(name, await updateBot(paths, bot.id, { label: title }))
  }
  if (hiring.size) changed()
  const added = hiring.size ? { addedToTeam: [...hiring.keys()] } : {}
  const kept = await on.change(decide(true)) ?? { who, why: NO_JOB }
  if ('why' in kept) return JSON.stringify({ started: [], refused: [{ who: kept.who, reason: kept.why }], ...added })
  return { off, on, then, from, staff, added, ...kept }
}

async function assignApply(host: AssignHost, plan: AssignPlan): Promise<string> {
  const { off, on, then, from, held, staff, added, taken, wanted, ids } = plan
  if (taken.length) await on.release(taken.map(m => m.id))
  const handed: string[] = [], missed: { from: string; to: string }[] = []
  if (then && from && held) {
    const bot = staff.get(then.who)!, voice = voiceOf(bot)
    const job = host.job(held.taskId), at = await job.change(task => attachTo(task, held.id, { botId: bot.id, who: then.who, brief: then.brief, ...(voice ? { voice } : {}) }, new Date().toISOString()))
    if (typeof at === 'string') await job.later([at])
    if (at) handed.push(from.name.trim())
    else missed.push({ from: from.name.trim(), to: then.who })
  }
  const handsOver = { ...(handed.length ? { handsOverWhenDone: handed.map(name => ({ from: name, to: then!.who })) } : {}), ...(missed.length ? { handOverNotStarted: missed } : {}) }
  if (!wanted.length && !off) return JSON.stringify({ started: [], ...added, ...handsOver })
  if (!ids) return JSON.stringify({ started: [], ...added, ...handsOver, notStarted: wanted.map(one => one.bot?.name ?? HELPER), reason: JOB_ENDED })
  if (ids.length) await on.later(ids)
  return JSON.stringify({
    started: wanted.map(one => ({ who: one.bot?.name ?? HELPER, part: topicOf(one.brief) || jobTitle(one.brief), ...(one.then ? { thenTo: one.then.who } : {}), ...(handedFrom(one.brief) ? { from: handedFrom(one.brief)!.from } : {}) })),
    ...added,
    ...handsOver,
    ...(taken.length ? { takenOff: taken.map(m => m.topic || m.role) } : {}),
    runs: 'in the background; the one result comes back to this thread by itself',
  })
}

export function steerTool(paths: VaultPaths, host: AssignHost, changed: () => void): AgentTool {
  return {
    name: 'steer',
    description: `Change an open job, still one result. job: a part's topic or teammate (omit if one job runs). ask: the card rewritten. add: parts that join. replace: parts in place of what job names (all if left out), done, asking or not; [] takes off. Parts as in assign.`,
    argsSchema: { type: 'object', required: ['ask'], properties: { job: who, ask: who, add: changes, replace: changes } },
    async run(args, context) {
      const name = said(args['job'], 60), add = rows(args['add']).map(partOf), replacing = Array.isArray(args['replace']), replace = rows(args['replace']).map(partOf)
      if (!add.length && !replacing) throw new Error('steer needs add or replace.')
      if (add.length + replace.length > ASSIGN_MAX) throw new Error(`add and replace hold at most ${ASSIGN_MAX} parts together.`)
      const jobs = await host.running(), matching = name ? jobs.filter(one => one.parts.some(m => named(m, name))) : jobs
      if (matching.length !== 1) throw new Error(!jobs.length ? 'No work handed off earlier is still running in this thread; start it with assign.' : `${matching.length ? `More than one running job ${name ? `has a part named ${name}` : 'is open'}; name the topic of a part in the one to change.` : `No work still running has a part named ${name}.`} Running now: ${runningNow(jobs.flatMap(one => one.parts))}.`)
      const plan = await assignPlan(paths, host, changed, String(args['ask'] ?? '').trim().slice(0, 1500), context.task, [...replace, ...add], undefined, matching[0], replacing ? m => !name || named(m, name) : undefined)
      return typeof plan === 'string' ? plan : assignApply(host, plan)
    },
  }
}

export function stopTool(stopAll: () => Promise<string[]>): AgentTool {
  return {
    name: 'stop',
    description: 'Stop every job here now, teammates included.',
    argsSchema: { type: 'object', properties: {} },
    run: async () => JSON.stringify({ stopped: await stopAll() }),
  }
}
