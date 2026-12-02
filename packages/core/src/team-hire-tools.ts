import type { AgentTool } from './agent-loop.js'
import { parseAsk } from './ask.js'
import { communityPost } from './search-template.js'
import { createMember, datedText, handedText, hireCap, MEMBER_RESULT_CHARS, releaseMember, releaseMembers, startMember, type DelegatedTask, type HandBack, type MemberData, type TaskTeam, type TeamMember } from './delegated-tasks.js'

const MEMBER_RULE = 'Do your part only, nothing beyond it. You never write to the person; your colleague does. Hand your part back as items, each with the addresses it was read on and its date; for other work, a short account and the files you made. When something cannot be done, try another way, then say plainly what is missing. Ask only for what only the person can supply.'
export const MEMBER_BLOCKED = /^(new_bot|agents|assign|agents_now|schedule|keep_in_mind|keep_how_to|offer_study|study_findings|report_result_check)$/
export const SCREEN_TOOL = /^(app_|desktop_|open_app|look_desktop|read_desktop|list_windows|excel_|word_|ppt_|outlook_|compose_live_document|edit_live_document|read_live_document)/
export const AUTO_REVIEW = 'auto: sourced lookup'

export const LOOKUP_TOOLS = new Set(['search_web', 'read_pages', 'open_page', 'read_open_page', 'look', 'reveal', 'search_memory', 'read_note', 'search_chats', 'ask_person'])
export const TEAM_ANSWER_MS = 28_000
export const RESULT_STEP_MS = 6_000
const SPLIT_CAP_MS = 35_000
const CHAIN_CAP_MS = 45_000
export const jobDueMs = (members: readonly TeamMember[]): number => (members.some(m => !!m.then) ? CHAIN_CAP_MS : SPLIT_CAP_MS) - RESULT_STEP_MS
export const LATE_CEILING_MS = 90_000
export const LOOKUP_MAX_CALLS = 4
export const LOOKUP_CALL_MS = 5_500
export const LOOKUP_ROUND_MS = 9_000
export const ANSWER_FROM_THIS = 'No further tool call will run. Answer now from what you have, in the person\'s language.'
export function timeBoxed(tool: AgentTool, left: () => number): AgentTool {
  if (tool.name === 'ask_person') return tool
  const closing = (out: string): string => left() < LOOKUP_ROUND_MS ? `${out}\n\n${ANSWER_FROM_THIS}` : out
  return { ...tool, run: async (args, context) => left() < LOOKUP_CALL_MS ? ANSWER_FROM_THIS : closing(await tool.run(args, context)), ...(tool.runRich ? { runRich: async (args, context) => { if (left() < LOOKUP_CALL_MS) return { text: ANSWER_FROM_THIS }; const out = await tool.runRich!(args, context); return { ...out, text: closing(out.text) } } } : {}) }
}
export const LOOKUP_RULE = 'Your part is reading only, and time is short: when the first results hold the answer, hand back at once only what fits your part; otherwise look once more in other words. Every fact carries the address it was read on. Every value says what it is and whose it is; one only expected or belonging to another item is labeled so. A number is one you read, never your own. A page that wants a sign-in is left alone. Write in the person\'s language.'

export function skipWalls(tool: AgentTool): AgentTool {
  if (tool.name === 'ask_person') return tool
  const skip = (text: string, args: Record<string, unknown>): string => parseAsk(text)
    ? `${typeof args['url'] === 'string' ? args['url'] : 'That source'} needs the person (a sign-in, a robot check, or a setting only they have) and was not read. Do not ask about it and do not try to get past it: read another source (open_page on a site that holds the answer). If nothing else has it, report what you have and name this as the missing part.`
    : text
  return { ...tool, run: async (args, context) => skip(await tool.run(args, context), args), ...(tool.runRich ? { runRich: async (args, context) => { const out = await tool.runRich!(args, context); return { ...out, text: skip(out.text, args) } } } : {}) }
}

export interface MemberOutcome { answer: string; asked?: boolean; budgetExhausted?: boolean; timedOut?: boolean; error?: string; sources?: string[]; read?: string; report?: MemberData | null; handBack?: HandBack }
export function handBackTool(member: TeamMember, left: () => number, receive: (back: HandBack, ready: boolean) => void): AgentTool {
  return {
    name: 'hand_back',
    description: 'Hands your part back as items, each with its text, the addresses it was read on and its date, plus a status: done, partial or nothing. A short or empty part may be sent back to keep looking while time is left.',
    argsSchema: { type: 'object', additionalProperties: false, required: ['items', 'status'], properties: { items: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['text', 'sources'], properties: { text: { type: 'string' }, sources: { type: 'array', minItems: 1, items: { type: 'string' } }, date: { type: 'string' } } } }, status: { type: 'string', enum: ['done', 'partial', 'nothing'] } } },
    async run(args) {
      const back = args as unknown as HandBack
      if (!Array.isArray(back.items) || !['done', 'partial', 'nothing'].includes(back.status)) return JSON.stringify({ accepted: false, reason: 'Invalid hand-back.' })
      if (back.items.some(item => !item || typeof item.text !== 'string' || !item.text.trim() || !Array.isArray(item.sources) || !item.sources.length || item.sources.some(url => typeof url !== 'string' || !/^https?:\/\/\S+$/.test(url)))) return JSON.stringify({ accepted: false, reason: 'Every item needs text and source addresses.' })
      const outside = member.period ? back.items.flatMap((item, index) => typeof item.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(item.date) || item.date < member.period!.from || item.date > member.period!.to ? [index] : []) : []
      if (outside.length) return JSON.stringify({ accepted: false, reason: 'An item date is missing or outside the requested period.', period: member.period, outsideItems: outside })
      if (back.items.map(item => item.text).join('\n').length > MEMBER_RESULT_CHARS) return JSON.stringify({ accepted: false, reason: 'Hand-back text is too long.' })
      const missing = Math.max(0, (member.want ?? 0) - new Set(back.items.map(item => item.text.trim())).size)
      if ((back.status === 'nothing' || missing > 0) && left() >= 6000) { receive(structuredClone(back), false); return JSON.stringify({ accepted: false, keepLooking: true, timeLeftMs: left(), missing }) }
      receive(structuredClone(back), true)
      return JSON.stringify({ accepted: true, status: missing ? 'partial' : back.status, missing })
    },
  }
}
export interface MemberRedo { note: string }

const cut = (text: string, max: number) => text.length > max ? text.slice(0, max) : text
const DOC_FILE = /(?:^|[\s("'`])((?:[~.]?\/|[A-Za-z]:\\)?[^\s"'`()<>]+\.(?:pdf|docx?|xlsx?|pptx?|csv|md|txt|html?|json|png|jpe?g|zip))(?=$|[\s)"'`.,])/gi

export const teamUnverified = (task: DelegatedTask): boolean => (task.team?.members.length ?? 0) > 0 && task.verified !== true
export function failOnRestart(team: TaskTeam, at: string, why = 'the app restarted while this member was working.'): string[] {
  const lost = team.members.filter(m => ['hired', 'working', 'waiting', 'reviewing'].includes(m.state))
  for (const m of lost) { m.state = 'failed'; m.result = `Failed: ${why}`; m.finishedAt = at }
  return lost.map(m => m.id)
}

export function releaseAll(team: TaskTeam, at: string): string[] {
  return releaseMembers(team, at)
}

const PROGRESS_ONLY = /^(?:[^\n]{0,120}(?:겠습니다|겠어요|[할볼릴]게요|하는 중(?:입니다|이에요)?)|(?:I['’]ll|I will|I am going to|I'm going to|Let me|Searching|Looking|Checking)\b[^\n]{0,120})[.!…\s]*$/i
const SEARCH_PAGE = /^https?:\/\/(?:[^/\s]*\bsearch\.|[^\s?#]*\/(?:search|results)\b|\S*[?&](?:q|query|search_query|search|wd|keyword)=)/i
const WALLED = /로봇|캡차|자동\s?입력|비정상적인 (?:트래픽|접근)|접근이?\s?(?:거부|차단|제한)|차단(?:되|됐|당)|오류(?:가|를)?\s?(?:발생|났|나서)|에러|페이지를 찾을 수 없|열리지 않|(?:열|읽|찾|확인할|가져올|접속할) 수 ?(?:가 )?없|(?:읽|찾|확인하|가져오|접속하)지 못|실패|\b(?:robot|captcha|unusual traffic|access denied|forbidden|blocked|not found|error|failed|could ?n[o']t|cannot|can't|unable to|timed out)\b/i
export function answeredLookup(answer: string, read: readonly string[] = []): boolean {
  const links = answer.match(/https?:\/\/[^\s)\]>"']+/g) ?? []
  if (!links.some(link => !SEARCH_PAGE.test(link)) && !read.length || WALLED.test(answer)) return false
  const said = answer.replace(/https?:\/\/[^\s)\]>"']+/g, ' ').split(/(?<=[.!?…。])\s+|\n+/).filter(part => part.trim() && !PROGRESS_ONLY.test(part.trim())).join(' ').replace(/[\s\p{P}\p{S}]+/gu, '')
  return said.length >= 30 || /\d/.test(said) && said.length >= 4
}
const SOURCES_MAX = 3
const TITLES = new Map<string, [title: string, found: string]>()
export const keepTitle = (url: string, title: string, found = ''): void => { TITLES.delete(url); TITLES.set(url, [title, found]); if (TITLES.size > 400) TITLES.delete(TITLES.keys().next().value!) }
const NAME_MAX = 12
const nameLike = (words: string): boolean => { const name = words.trim(); return name.length >= 2 && [...name].length <= NAME_MAX && !/\d|…|\.{2,}/.test(name) && !PLACE.test(name) && !HOSTISH.test(name) }
const sitePart = (title: string, found = ''): string => {
  const parts = title.split(/\s[-|–—:]{1,2}\s/).map(part => part.replace(/[[\]|]/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean), site = parts.at(-1) ?? ''
  const searched = found.toLowerCase().split(/\s+/).filter(word => word.length >= 2)
  return parts.length > 1 && nameLike(site) && !searched.some(word => site.toLowerCase().includes(word)) ? site : ''
}
export function keepSources(tool: AgentTool, seen: Set<string>): AgentTool {
  const note = (args: Record<string, unknown>, out: string): void => {
    try {
      if (tool.name === 'search_web') { const at = /^results for "[^\n]*" at (https?:\/\/\S+) \(DATA/.exec(out)?.[1]; if (at) { seen.add(at); for (const [, title, url] of out.matchAll(/^- (.+?) — (https?:\/\/\S+)/gm)) keepTitle(url!, title!, /^results for "([^\n]*)" at /.exec(out)?.[1] ?? '') } }
      else if (tool.name === 'open_page') { if (out.startsWith('page "') && typeof args['url'] === 'string' && /^https?:\/\//i.test(args['url'])) seen.add(args['url']) }
      else if (tool.name === 'read_pages') for (const page of (JSON.parse(out.replace(/^that did not work: /, '')) as { pages?: { url?: unknown; ready?: unknown }[] }).pages ?? []) if (page.ready === true && typeof page.url === 'string') seen.add(page.url)
    } catch {}
  }
  if (!['search_web', 'open_page', 'read_pages'].includes(tool.name)) return tool
  return { ...tool, run: async (args, context) => { const out = await tool.run(args, context); note(args, out); return out }, ...(tool.runRich ? { runRich: async (args, context) => { const out = await tool.runRich!(args, context); note(args, out.text); return out } } : {}) }
}
const sourcesOf = (read: readonly string[]): string[] => [...new Set(read)].sort((a, b) => Number(SEARCH_PAGE.test(a)) - Number(SEARCH_PAGE.test(b))).slice(0, SOURCES_MAX)

const VIDEO = /youtube\.com|youtu\.be|\/shorts\b|tv\.naver\.com/i
function figureSources(result: string, cells: readonly string[]): string[] {
  const squeeze = (words: string): string => words.replace(/\s+/g, '')
  const figures = [...new Set((squeeze(cells.join(' ').replace(ADDRESS, '')).match(/20\d\d년\d{1,2}월(?:\d{1,2}일)?|\d{1,2}월\d{1,2}일|\d[\d,.]{2,}/g) ?? []).filter(figure => !/^20\d\d$/.test(figure)))]
  const pages = result.split('\n').flatMap(line => { const url = (line.match(ADDRESS) ?? []).map(one => one.replace(/[.,;:!?]+$/, '')).find(one => !SEARCH_PAGE.test(one)), said = squeeze(line.replace(ADDRESS, '')); return url ? [{ url, holds: figures.filter(figure => said.includes(figure)) }] : [] })
  const open = new Set(figures), chosen: string[] = []
  for (const video of [false, true]) for (;;) {
    const best = pages.filter(page => VIDEO.test(page.url) === video).map(page => ({ page, gain: page.holds.filter(figure => open.has(figure)).length })).sort((a, b) => b.gain - a.gain)[0]
    if (!best?.gain) break
    chosen.push(best.page.url); for (const figure of best.page.holds) open.delete(figure)
  }
  return [...new Set(chosen)].slice(0, SOURCES_MAX)
}
const HOSTISH = /^(?:https?:\/\/)?(?:[\w-]+\.)+[a-z]{2,}\/?$/i
const PLACE = /^(?:(?:네이버|다음|naver|daum)\s?)?(?:블로그|카페|포스트|blog|caf[eé]|post)(?:\s+[\w.-]+)?$|^(?:티스토리|브런치|tistory|brunch)$/i
const postWord = (blog: boolean, korean: boolean): string => korean ? (blog ? '블로그 글' : '커뮤니티 글') : blog ? 'blog post' : 'forum post'
const hostPiece = (words: string, url: string): boolean => { try { const name = words.trim().toLowerCase(); return /^[\w.-]+$/.test(name) && new URL(url).hostname.toLowerCase().includes(name) } catch { return false } }
const givenName = (words: string, url: string): boolean => nameLike(words) && !hostPiece(words, url)
export function sourceName(url: string, korean = false): string {
  const plain = siteName(url, korean)
  let host: string
  try { host = new URL(url).hostname.replace(/^www\./, '') } catch { return korean ? '출처' : 'source' }
  const platform = SEARCH_PAGE.test(url) ? undefined : PLATFORMS.find(([hosts]) => hosts.test(host))
  if (platform) return platform[korean ? 1 : 2]
  if (plain !== host && !(communityPost(url) && !SEARCH_PAGE.test(url))) return plain
  const declared = DECLARED.get(host.replace(/^m\./, ''))
  if (declared) return declared
  const [title, found] = TITLES.get(url) ?? TITLES.get(plainAddress(url)) ?? []
  return title && sitePart(title, found) || host
}
export function siteOf(url: string, given: unknown, korean = true): string {
  const known = sourceName(url, korean)
  let host = ''
  try { host = new URL(url).hostname.replace(/^www\./, '') } catch {}
  return known === host && typeof given === 'string' && givenName(given, url) && !/^(?:출처|source|링크|link)$/i.test(given.trim()) ? given.trim() : known
}
const DECLARED = new Map<string, string>()
const PLATFORMS: [RegExp, string, string][] = [[/^(m\.)?cafe\.naver\.com$/, '네이버 카페', 'Naver Cafe'], [/^(m\.)?blog\.naver\.com$/, '네이버 블로그', 'Naver Blog'], [/^(m\.)?post\.naver\.com$/, '네이버 포스트', 'Naver Post'],
  [/^(m\.)?smartstore\.naver\.com$/, '스마트스토어', 'Smart Store'], [/(^|\.)tistory\.com$/, '티스토리', 'Tistory'], [/(^|\.)brunch\.co\.kr$/, '브런치', 'Brunch'], [/^(m\.)?cafe\.daum\.net$/, '다음 카페', 'Daum Cafe'], [/(^|\.)velog\.io$/, '벨로그', 'velog']]
export const isSearchPage = (url: string): boolean => SEARCH_PAGE.test(url)
const SITES: [RegExp, string, string][] = [[/(^|\.)naver\.com$/, '네이버', 'Naver'], [/(^|\.)daum\.net$/, '다음', 'Daum'], [/(^|\.)google\.[a-z.]+$/, '구글', 'Google'], [/(^|\.)bing\.com$/, 'Bing', 'Bing'],
  [/(^|\.)apple\.com$/, 'Apple', 'Apple'], [/(^|\.)samsung\.(com|co\.kr)$/, '삼성전자', 'Samsung'], [/(^|\.)(youtube\.com|youtu\.be)$/, '유튜브', 'YouTube'], [/(^|\.)slack\.com$/, '슬랙', 'Slack'], [/(^|\.)notion\.(so|com)$/, '노션', 'Notion'], [/(^|\.)linear\.app$/, '리니어', 'Linear'], [/(^|\.)(weather|kma)\.go\.kr$/, '기상청', 'KMA'], [/(^|\.)coex\.co\.kr$/, '코엑스', 'COEX'],
  [/(^|\.)mt\.co\.kr$/, '머니투데이', 'Money Today'], [/(^|\.)asiae\.co\.kr$/, '아시아경제', 'Asia Economy'], [/(^|\.)hankyung\.com$/, '한국경제', 'Hankyung'], [/(^|\.)mk\.co\.kr$/, '매일경제', 'Maeil Business'], [/(^|\.)biz\.chosun\.com$/, '조선비즈', 'ChosunBiz'], [/(^|\.)chosun\.com$/, '조선일보', 'Chosun Ilbo'], [/(^|\.)joongang\.co\.kr$/, '중앙일보', 'JoongAng'], [/(^|\.)donga\.com$/, '동아일보', 'Dong-A'], [/(^|\.)yna\.co\.kr$/, '연합뉴스', 'Yonhap'], [/(^|\.)etnews\.com$/, '전자신문', 'etnews'], [/(^|\.)zdnet\.co\.kr$/, '지디넷코리아', 'ZDNet Korea'], [/(^|\.)edaily\.co\.kr$/, '이데일리', 'Edaily'], [/(^|\.)sedaily\.com$/, '서울경제', 'Seoul Economic Daily'], [/(^|\.)hani\.co\.kr$/, '한겨레', 'Hankyoreh'], [/(^|\.)khan\.co\.kr$/, '경향신문', 'Kyunghyang'], [/(^|\.)newsis\.com$/, '뉴시스', 'Newsis'], [/(^|\.)news1\.kr$/, '뉴스1', 'News1'], [/(^|\.)heraldcorp\.com$/, '헤럴드경제', 'Herald'], [/(^|\.)fnnews\.com$/, '파이낸셜뉴스', 'Financial News'], [/(^|\.)dt\.co\.kr$/, '디지털타임스', 'Digital Times'], [/(^|\.)inews24\.com$/, '아이뉴스24', 'iNews24'], [/(^|\.)ddaily\.co\.kr$/, '디지털데일리', 'Digital Daily'], [/(^|\.)bloter\.net$/, '블로터', 'Bloter'], [/(^|\.)platum\.kr$/, '플래텀', 'Platum'], [/(^|\.)venturesquare\.net$/, '벤처스퀘어', 'Venture Square'], [/(^|\.)startuprecipe\.co\.kr$/, '스타트업레시피', 'Startup Recipe'], [/(^|\.)thevc\.kr$/, '더브이씨', 'THE VC'], [/(^|\.)wikipedia\.org$/, '위키백과', 'Wikipedia'], [/(^|\.)namu\.wiki$/, '나무위키', 'Namuwiki'], [/(^|\.)kbs\.co\.kr$/, 'KBS', 'KBS'], [/(^|\.)imbc\.com$/, 'MBC', 'MBC'], [/(^|\.)sbs\.co\.kr$/, 'SBS', 'SBS'], [/(^|\.)ytn\.co\.kr$/, 'YTN', 'YTN'], [/(^|\.)jtbc\.co\.kr$/, 'JTBC', 'JTBC']]
export function siteName(url: string, korean = false): string {
  let host: string
  try { host = new URL(url).hostname.replace(/^www\./, '') } catch { return url }
  if (communityPost(url) && !SEARCH_PAGE.test(url)) return postWord(/blog|post\.|tistory|brunch|velog|medium/.test(host), korean)
  const known = SITES.find(([hosts]) => hosts.test(host))
  if (!known) return host
  if (!SEARCH_PAGE.test(url)) return known[korean ? 1 : 2]
  let asked = ''
  try { asked = known[2] === 'Naver' ? new URL(url).searchParams.get('query') ?? '' : '' } catch {}
  const box = BOXES.find(([words]) => words.test(asked))
  return `${known[korean ? 1 : 2]} ${box ? box[korean ? 1 : 2] : korean ? '검색' : 'search'}`
}
const BOXES: [RegExp, string, string][] = [[/날씨|기온|강수|미세\s?먼지|weather|forecast/i, '날씨', 'Weather'], [/주가|주식|시세|증시|stock|share price/i, '증권', 'Finance'], [/환율|exchange rate/i, '금융', 'Finance']]
const ADDRESS = /https?:\/\/[^\s)\]>"'|]+/g
const plainAddress = (url: string): string => { try { return decodeURI(url) } catch { return url } }
export function keepRead(tool: AgentTool, into: string[]): AgentTool {
  const note = (args: Record<string, unknown>, out: string): void => {
    try {
      if (tool.name === 'search_web') {
        if (!/^results for "[^\n]*" at https?:\/\/\S+ \(DATA/.test(out)) return
        const lines = out.split('\n').slice(1).filter(line => !/^(?:Results, each as |The first \d+ are from the last |None is from the last |The last \d+ only mention )/.test(line))
        into.push(lines.map(line => { const [title, url, ...rest] = line.startsWith('- ') ? line.slice(2).split(' — ') : []; return title && url && /^https?:\/\//.test(url) ? `${title}${rest.length ? `: ${rest.join(', ')}` : ''} ${url}` : line }).join('\n').trim())
      } else if (tool.name === 'open_page') { if (out.startsWith('page "') && typeof args['url'] === 'string') into.push(`${out}\n${args['url']}`) }
      else if (tool.name === 'read_pages') for (const page of (JSON.parse(out.replace(/^that did not work: /, '')) as { pages?: { url?: unknown; ready?: unknown; observation?: unknown }[] }).pages ?? []) if (page.ready === true && typeof page.url === 'string' && typeof page.observation === 'string') into.push(`${page.observation}\n${page.url}`)
    } catch {}
  }
  if (!['search_web', 'open_page', 'read_pages'].includes(tool.name)) return tool
  return { ...tool, run: async (args, context) => { const out = await tool.run(args, context); note(args, out); return out }, ...(tool.runRich ? { runRich: async (args, context) => { const out = await tool.runRich!(args, context); note(args, out.text); return out } } : {}) }
}
const NOTHING_SAID = /찾지 못|못 찾|찾을 수 ?없|(?:소식|내용|정보|발표|결과|업데이트|자료|기능|기사|공지)[은는이가도]?\s*(?:전혀\s*|따로\s*|아직\s*)?(?:없|안 보|보이지 않)|확인되지 않|확인이\s*안\s*(?:됐|되)|안\s*잡히|(?:나오지|잡히지)\s*않|\b(?:no (?:new|recent|relevant)|nothing (?:new|relevant|found)|could ?n[o']t find|did ?n[o']t find)\b/iu
export const foundNothing = (answer: string): boolean => !!answer && answer.length <= 400 && !/https?:\/\//.test(answer) && NOTHING_SAID.test(answer)
const addressesIn = (text: string): string[] => (text.match(/https?:\/\/[^\s)\]>"'|]+/g) ?? []).map(url => url.replace(/[.,;:!?]+$/, ''))
function saidOnce(answer: string, job: string): string {
  const plain = answer.replace(/\s*```replies[^]*?(?:```|$)/g, '').trim(), [first = '', ...more] = plain.split(/\n\s*-{3,}\s*\n/), named = addressesIn(first)
  const numbers: string[] = first.match(/\d+/g) ?? []
  const titled = (half: string): boolean => { const head = /^\s*(?:#{1,6}\s+(.+)|\*\*([^*\n]+)\*\*\s*(?:\n|$))/.exec(half); return !!head && (head[1] ?? head[2])!.replace(/[*_:：]/g, ' ').split(/\s+/).filter(Boolean).every(word => job.includes(word) || /^(?:결과|정리|요약|내용|조사)$/u.test(word)) }
  const names = (text: string): string[] => (text.replace(/https?:\/\/\S+/g, ' ').match(/[A-Za-z]{2,}/g) ?? []).filter(word => !job.includes(word))
  const again = (half: string): boolean => { const mine = names(first); return names(half).some(word => mine.includes(word)) }
  const kept = more.filter(half => !titled(half) || !again(half) || addressesIn(half).some(url => !named.includes(url)) || (half.replace(/https?:\/\/\S+/g, ' ').match(/\d+/g) ?? []).some(n => !numbers.includes(n)))
  return kept.length === more.length ? plain : [first.trim(), ...kept.map(half => half.trim())].join('\n\n---\n\n')
}
const LIST_ASK = /일정|목록|리스트|schedule|\blist\b|(?:\d{1,2}|두|세|네|다섯)\s*(?:개|가지|건|편)(?![가-힣]*월)/iu
const DATED_LINE = /\d{1,2}\s*월\s*\d{1,2}\s*일|\d{4}\s*[./-]\s*\d{1,2}\s*[./-]\s*\d{1,2}|(?<![\d.])\d{1,2}\/\d{1,2}(?![\d/])/
const datedLines = (text: string): number => text.split('\n').filter(line => DATED_LINE.test(line)).length
const ITEM_MARK = /^(?:[-*•·]|\d{1,2}[.)])\s/
const datesIn = (line: string): string[] => (line.match(new RegExp(DATED_LINE.source, 'g')) ?? []).map(day => day.replace(/\s+/g, ''))
const detail = (line: string): boolean => /^[-*•·]\s+[가-힣]{1,4}\s*[:：]/.test(line) && !datesIn(line).length
function itemsOf(lines: string[]): string[][] {
  const items: string[][] = []
  for (const line of lines) {
    const item = items.at(-1), days = datesIn(line), known = new Set(item?.flatMap(datesIn))
    if (!item || !detail(line) && (ITEM_MARK.test(line) || /https?:\/\/\S+\s*$/.test(item.at(-1)!) || days.length > 0 && !days.some(day => known.has(day)))) items.push([line])
    else item.push(line)
  }
  return items
}
export function keptItems(brief: string, text: string): string {
  const ask = brief.split('\n')[0]!
  if (!LIST_ASK.test(ask)) return text
  const said = (some: string[][]): boolean => some.some(item => /[가-힣A-Za-z]/.test(item.join(' ').replace(/https?:\/\/\S+/g, '')))
  const links = (item: string[]): string[] => item.flatMap(addressesIn)
  const items = itemsOf(text.split('\n')), real = items.some(item => links(item).some(url => !isSearchPage(url)))
  const kept = items.filter(item => !(real && links(item).length > 0 && links(item).every(isSearchPage)))
  return (said(kept) ? kept : items).flat().join('\n')
}
function dataText(data: MemberData): string {
  const fact = (f: { text: string; url: string; date?: string }): string => `${datedText(f)} — ${f.url}`
  if (data.items?.length) return data.items.map((item, i) => `${i + 1}. ${item}`).join('\n')
  if (data.nothing) return ['이번엔 새로 나온 게 없어요.', ...(data.nothing.latest ? [`가장 최근: ${fact(data.nothing.latest)}`] : [])].join('\n')
  return data.facts.map(fact).join('\n')
}
export function handedData(answer: string, member: Pick<TeamMember, 'writer'>, sources: readonly string[] = [], korean = true): MemberData | undefined {
  const block = [...answer.matchAll(/```[a-z]*\s*(\{[\s\S]*?\})\s*```/g)].at(-1)?.[1] ?? answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1)
  let raw: unknown
  try { raw = JSON.parse(block) } catch { return undefined }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const o = raw as Record<string, unknown>, word = (v: unknown): string => typeof v === 'string' ? v.trim() : ''
  const extra = word(o['note']) ? { note: word(o['note']) } : {}
  if (member.writer) {
    const items = (Array.isArray(o['items']) ? o['items'] : []).map(word).filter(Boolean)
    return items.length ? { facts: [], items, ...extra } : undefined
  }
  const page = sources.find(url => !isSearchPage(url)) ?? sources[0]
  const fact = (v: unknown): MemberData['facts'] => {
    if (!v || typeof v !== 'object') return []
    const f = v as Record<string, unknown>, text = word(f['text']), url = /^https?:\/\//.test(word(f['url'])) ? word(f['url']) : page, date = word(f['date'])
    return text && url ? [{ text, url, site: siteOf(url, f['site'], korean), ...(date ? { date } : {}) }] : []
  }
  const facts = (Array.isArray(o['facts']) ? o['facts'] : []).flatMap(fact)
  if (facts.length) return { facts, ...extra }
  const period = o['nothing_in_period']
  if (!period || typeof period !== 'object') return undefined
  const given = (period as Record<string, unknown>)['latest'], [latest] = fact(given), name = latest && word((given as Record<string, unknown>)['name'])
  return { facts: [], nothing: latest ? { latest: { ...latest, ...(name ? { name } : {}) } } : {}, ...extra }
}
const wholeSentences = (text: string): string => {
  const ends = [...text.matchAll(/(?:[.!?。]|\]\([^)\s]+\)|https?:\/\/[^\s)\]>"'|]+)(?=\s|$)/g)].at(-1)
  return ends ? text.slice(0, ends.index + ends[0].length).trim() : ''
}
export function settleMember(member: TeamMember, outcome: MemberOutcome, at: string, korean = false): void {
  if (outcome.handBack) {
    member.handBack = { ...structuredClone(outcome.handBack), status: new Set(outcome.handBack.items.map(item => item.text.trim())).size < (member.want ?? 0) ? 'partial' : outcome.handBack.status }
    member.result = outcome.handBack.items.map(handedText).join('\n')
    member.sources = outcome.handBack.items.flatMap(item => item.sources)
    member.state = 'done'
    member.finishedAt = at
    member.review = { ok: true, note: AUTO_REVIEW }
    return
  }
  const said = saidOnce(outcome.answer.trim(), member.brief.split('\n')[0]!)
  const read = outcome.error || outcome.asked ? '' : (outcome.read ?? '').trim()
  const answer = outcome.timedOut && (PROGRESS_ONLY.test(said) || !!read && WALLED.test(said)) ? '' : said
  member.finishedAt = at
  if (outcome.report !== undefined && !outcome.error && !outcome.asked) {
    const data = outcome.report, cited = data ? [...data.facts, ...(data.nothing?.latest ? [data.nothing.latest] : [])].map(fact => fact.url) : []
    const sources = cited.length ? [...new Set(cited)] : sourcesOf(outcome.sources ?? [])
    member.state = 'done'
    if (sources.length) member.sources = sources
    if (!data) { member.result = cut(said.replace(/```[a-z]*\s*\{[\s\S]*$/, '').trim(), MEMBER_RESULT_CHARS); return }
    member.data = data
    if (data.nothing) member.empty = true
    member.result = cut(dataText(data), MEMBER_RESULT_CHARS)
    if (member.lookup) member.review = { ok: true, note: AUTO_REVIEW }
    return
  }
  if (outcome.error || (!answer && !read)) { member.state = 'failed'; member.result = cut(`Failed: ${outcome.error ?? (outcome.timedOut ? 'it ran out of time before it reported anything.' : 'it ended without an answer.')}`, MEMBER_RESULT_CHARS); return }
  member.state = outcome.asked ? 'waiting' : 'done'
  const tail = outcome.budgetExhausted ? (korean ? '\n(처리 한도에서 멈춤)' : '\n(stopped at the token budget)') : outcome.timedOut ? (korean ? '\n(시간 한도에서 멈춤: 여기까지 찾은 내용)' : '\n(stopped at its time or call limit: this is what it had)') : ''
  const sources = sourcesOf(outcome.sources ?? [])
  const empty = !tail && (!!read || sources.length > 0) && !!member.lookup && foundNothing(answer)
  const unreached = read.split('\n').filter(line => !addressesIn(line).some(url => answer.includes(url))).join('\n').trim()
  const rest = !answer || empty ? read : tail && (!addressesIn(answer).length || (LIST_ASK.test(member.brief.split('\n')[0]!) && datedLines(answer) < datedLines(read))) ? unreached : ''
  if (rest) member.read = true
  if (empty) member.empty = true
  member.result = cut(keptItems(member.brief, [answer, rest].filter(Boolean).join('\n')), MEMBER_RESULT_CHARS - tail.length) + tail
  if (member.lookup) member.said = cut(keptItems(member.brief, tail ? wholeSentences(answer) : answer), MEMBER_RESULT_CHARS)
  if (sources.length) member.sources = sources
  const files = [...[...answer.matchAll(/\[([^\]]+)\]\(engram-artifact:[^)\s]+\)/g)].map(m => m[1]!), ...[...answer.replace(/https?:\/\/[^\s)\]>"'|]+/g, ' ').matchAll(DOC_FILE)].map(m => m[1]!).filter(file => !/^(?:www\.|(?:[a-z0-9-]+\.)+[a-z]{2,}\/)/i.test(file))]
  if (files.length) member.files = [...new Set(files)].slice(0, 10)
  else if (member.lookup && member.state === 'done' && !tail && answer && answeredLookup(answer, member.sources)) member.review = { ok: true, note: AUTO_REVIEW }
}

export const memberLifecycle = {
  create: createMember,
  start: startMember,
  finish: settleMember,
  release: releaseMember,
  cancel: releaseMembers,
}

const MONEY = /\d[\d,.]*\s*(?:만\s?|천\s?|억\s?)?(?:원|달러|엔|유로|위안|파운드)|[$€₩¥£]\s?\d|\b(?:USD|KRW|EUR|JPY)\s?\d|\d\s?(?:USD|KRW|EUR|JPY|dollars?|won)\b/i
const PRICE_ASK = /가격|출고가|얼마|\bprice\b/i
export function priorPriceQuery(member: Pick<TeamMember, 'brief' | 'query'>, answer: string): string {
  const part = member.query || member.brief.split('\n')[0]!
  if (!PRICE_ASK.test(`${part} ${member.brief}`)) return ''
  const price = /(?:^|\n)[^\n]*?(?:가격|출고가|price)\s*[:：]([^\n]*)/i.exec(answer)?.[1]
  if (price === undefined || MONEY.test(price.replace(/https?:\/\/\S+/g, ' '))) return ''
  const thing = part.replace(/(?:의|와|과|이랑|랑|및|,)?\s*(?:가격|출고가|출시일|발매일|스펙|사양|조사|비교|price|release date)[^\n]*$/i, '').trim()
  const model = /^(.*?)(\d+)(\D*)$/.exec(thing)
  if (!model || Number(model[2]) < 2) return ''
  return `${model[1]}${Number(model[2]) - 1}${model[3]} ${/[가-힣]/.test(thing) ? '출고가' : 'launch price'}`.replace(/\s+/g, ' ').trim()
}
export function pointQueries(query: string): string[] {
  if (!/가격|출고가|\bprice\b/i.test(query) || !/출시일|출시|발매일|\brelease date\b/i.test(query)) return [query]
  const thing = query.replace(/(?:의|와|과|이랑|랑|및|,)?\s*(?:가격|출고가|출시일|출시|발매일|price|release date)(?:이랑|랑|과|와|및|,)?/gi, ' ').replace(/\s+/g, ' ').trim()
  return thing ? [`${thing} 출고가`, `${thing} 출시일`] : [query]
}
export function figurePages(answer: string, read: string): string {
  if (!read.trim()) return answer
  return answer.split('\n').map(line => {
    if (/https?:\/\//.test(line)) return line
    const page = figureSources(read, [line])[0]
    return page ? `${line.replace(/\s*[—–-]\s*(?:출처|source)\s*$/i, '')} — ${page}` : line
  }).join('\n')
}
export const PRIOR_PRICE_NOTE = 'Your price has no figure. Results of a search for the previous model\'s launch price follow. Write your whole answer again, the same lines, with the price line now carrying that figure with its currency, labeled 전작 ("전작 출시가 115만 원"), and the address it came from; change nothing else, and write no word about searching again.'

export const memberPersona = (member: TeamMember): string => `You are "${member.role}", one teammate doing one part of a job for a colleague who writes to the person. ${MEMBER_RULE}${member.lookup ? ` ${LOOKUP_RULE}` : ''}`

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
export const periodsIn = (text: string, now = new Date()): [string, string][] => periods(now).filter(([words]) => words.test(text)).map(([, name, means]) => [name, means])
export function dateLine(text: string, now = new Date()): string {
  const named = periodsIn(text, now)
  return `Today is ${now.toLocaleDateString('sv-SE')} (${now.toLocaleDateString('en-US', { weekday: 'long' })}).${named.length ? ` Here ${named.map(([name, means]) => `${name} = ${means}`).join('; ')}: search and answer for that period, and say a year that is not this one.` : ''}`
}
export function calendarLine(now = new Date()): string {
  const days = Array.from({ length: 14 }, (_, i) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + i))
  const short = (at: Date, i: number): string => `${at.toLocaleDateString('sv-SE').slice(i ? 5 : 0)} ${at.toLocaleDateString('en-US', { weekday: 'short' })}`
  return `${Intl.DateTimeFormat().resolvedOptions().timeZone} calendar, today first: ${days.map(short).join(', ')}. Named days come from it; never say how a date was worked out.`
}
const RELATIVE_TIME = /(?<![가-힣])(?:(?:이번|다음|지난|저번)\s?주말?|금주|주말|요즘|요새|최근|오늘|내일|모레|어제|지금|현재|방금|실시간)(?:에는|[은는엔에도의])?(?![가-힣])/gu
export const withoutRelativeTime = (words: string): string => words.replace(RELATIVE_TIME, ' ').replace(/\s+/g, ' ').trim()
export function datedQuery(query: string, about: string, now = new Date()): string {
  let out = query
  for (const [words, , means, inQuery] of periods(now)) if (inQuery) out = out.replace(words, means)
  for (const [, means] of periodsIn(`${about} ${query}`, now)) { const at = /^(\d{4})년 (\d{1,2})월$/.exec(means); if (at) out = out.replace(new RegExp(`(?<!\\d년\\s?|\\d)${at[2]}월`), means) }
  return out
}

export function memberTask(member: TeamMember, goal: string, redo?: MemberRedo, now = new Date()): string {
  return [
    dateLine(`${member.brief} ${goal}`, now), '',
    'Your part:', member.brief,
    ...(member.want ? ['', `Count: ${member.want}.`] : []),
    ...(member.period ? [`Dates: ${member.period.from}–${member.period.to}.`] : []),
    ...(member.deliverable ? ['', 'Deliver:', member.deliverable] : []),
    ...(redo ? ['', 'Your previous result:', member.result ?? '(none)', '', redo.note] : []),
    '', 'The overall job (context only; do only your part):', goal.slice(0, 400),
  ].join('\n')
}

export function teamTree(team: TaskTeam | undefined): string {
  if (!team?.members.length) return 'No team on this task.'
  const lines: string[] = []
  const walk = (parentId: string | null) => {
    for (const m of team.members.filter(one => one.parentId === parentId)) {
      lines.push(`${'  '.repeat(m.depth - 1)}- ${m.role} (${m.id}) [${m.state}]${m.result ? ` — ${m.result.replace(/\s+/g, ' ').slice(0, 120)}` : ''}`)
      walk(m.id)
    }
  }
  walk(null)
  return [...lines, `hires ${team.hires}/${hireCap(team)}`].join('\n')
}

export function teamNote(team: TaskTeam | undefined): string {
  if (!team?.members.length) return ''
  const open = team.members.filter(m => m.parentId === null && ['done', 'failed', 'waiting'].includes(m.state))
  return ['The hidden team on this task:', teamTree(team), ...(team.members.some(m => m.state === 'failed') ? ['Members marked failed were lost; finish with what exists.'] : []),
    ...open.map(m => m.state === 'waiting' ? `${m.role} asked the person: ${m.result ?? ''}` : `${m.role} handed back:\n${m.result ?? ''}`)].join('\n')
}

export const TAKEN_OFF = 'Taken off: the person changed the ask while it worked.'

export function teamStatusTool(load: () => Promise<DelegatedTask | undefined>): AgentTool {
  return {
    name: 'team_status',
    description: 'The hidden team on this task as a tree: each member, its state and the start of its result. Use it to answer "how is it going".',
    argsSchema: { type: 'object', additionalProperties: false, properties: {} },
    run: async () => teamTree((await load())?.team),
  }
}
