import type { BotTurn } from 'core'
import type { CaseRun, EvalCase } from '../src/main/runner.js'
import { drawnBubbles } from '../src/renderer/src/markdown.js'
import { threadLang } from '../src/renderer/src/lib/threadLang.js'

const LINK = /\[[^\]\n]+\]\((?:https?:\/\/|file:)[^)\s]+\)/g
const URL_TEXT = /https?:\/\/[^\s)\]]+/g
const FORMAL = /(?:니다|니까)[.!?…]*$/
const PLAIN = /[다어아해야지냐니자라게래대걸네군][.!?]+$/
const JARGON: [string, RegExp][] = [
  ['internal word', /(?<!\p{Script=Hangul})(?:에이전트|세션|턴|토큰|프롬프트|런타임|컨텍스트|샌드박스)|(?<!\p{Script=Hangul})(?:리드|멤버)(?:가|는|를|에게)/u],
  ['tool name', /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b|\b[A-Za-z_$][\w$]*\(\)/],
  ['id', /\b(?:task|bot|team|turn|job|lane|channel)[-_:][0-9a-z]{4,}\b|\b[0-9a-f]{8}-[0-9a-f]{4}-|\b[0-9a-f]{12,}\b/i],
  ['path', /(?:^|[\s(])(?:\/Users\/|\/tmp\/|\/var\/|~\/|[A-Za-z]:\\)|\.engram\b|node_modules/],
  ['raw state', /\b(?:running|idle|queued|exhausted|pending|NONE|null|undefined|NaN)\b|\bHTTP \d{3}\b|\bE[A-Z]{4,}\b/],
  ['model name', /\b(?:claude|gpt|gemini)-[\w.]+|\b(?:sonnet|haiku|opus|fable)\b/i],
  ['dump', /\{\s*"|\bat \S+:\d+:\d+|\b[A-Z][a-z]+Error\b/],
]
const ENGLISH_RUN = /\b[A-Za-z][A-Za-z'’-]*(?:[ \t]+[A-Za-z][A-Za-z'’-]*){3,}/
const FILE_NAME = /[^\s/\\]+\.[A-Za-z0-9]{2,5}\b/g
const ASKED_ENGLISH = /영어|영문|english/i
const STOCK = [/요청하신 (?:작업|내용)[이가]? (?:완료|처리)/, /무엇을 도와(?:드릴|드릴까)/, /도와드릴 (?:일|게)[이가]? (?:있|더)/, /보고(?:예요|이에요|드릴|드려요|드립니다|할게요|했어요|합니다)/, /기억(?:해 ?둘게요|해 ?뒀어요|했어요|에 (?:저장|남겨))/, /메모리에/, /기억에서 (?:찾|확인)/, /저장할까요/]
const APOLOGY = /죄송|미안/g
const BUBBLES_A_TURN = 3
const ACK_CHARS = 60

const plain = (text: string): string => text.replace(LINK, ' ').replace(URL_TEXT, ' ').replace(/`[^`\n]*`/g, ' ').replace(/"[^"\n]*"|“[^”\n]*”|'[^'\n]*'|「[^」\n]*」/g, '""')
const proseLines = (text: string): string[] => plain(text).split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('|') && !line.startsWith('#'))
const sentences = (text: string): string[] => proseLines(text).flatMap(line => line.replace(/^(?:[-*]|\d+\.)\s+/, '').split(/(?<=[.!?…])\s+|\s+[—–]\s+/)).map(one => one.replace(/\s*\([^()]*\)\s*$/, '').trim()).filter(Boolean)

const askedIn = (run: CaseRun) => [run.trace, ...(run.turns ?? [])].flatMap(one => one && !one.internal && one.message ? [one.message] : [])
export const langOf = (run: CaseRun) => threadLang([...askedIn(run).map(text => ({ role: 'user', text })), ...run.answers.map(text => ({ role: 'assistant', text }))])
export const shown = (run: CaseRun) => run.answers.flatMap(text => drawnBubbles({ text }, langOf(run)))
export const said = (run: CaseRun) => shown(run).join('\n')

export function registerFaults(text: string): string[] {
  return sentences(text).flatMap(one => FORMAL.test(one) ? [`formal: ${one}`] : PLAIN.test(one) ? [`plain: ${one}`] : [])
}

export function jargonFaults(text: string): string[] {
  const shownText = plain(text)
  return JARGON.flatMap(([what, pattern]) => {
    const found = pattern.exec(shownText)
    return found ? [`${what}: ${found[0].trim()}`] : []
  })
}

export function englishFaults(text: string, asked = ''): string[] {
  const shownText = plain(text).replace(FILE_NAME, ' ')
  const found = ENGLISH_RUN.exec(shownText)
  return !found || (ASKED_ENGLISH.test(asked) && /\p{Script=Hangul}/u.test(shownText)) ? [] : [`english: ${found[0]}`]
}

export function mergeFaults(text: string, parts: string[] = []): string[] {
  const lines = text.trim().split('\n')
  const rows = lines.flatMap((line, at) => line.trim().startsWith('|') ? [at] : [])
  const tables = rows.filter((at, index) => index === 0 || rows[index - 1] !== at - 1).length
  const body = rows.filter(at => rows.includes(at - 1) && !/^\s*\|[\s|:-]+\|\s*$/.test(lines[at]!))
  return [
    ...(tables === 1 ? [] : [`${tables} tables`]),
    ...(rows[0] === 0 ? ['no answer before the table'] : []),
    ...(rows.length && rows.at(-1) !== lines.length - 1 ? ['text after the table'] : []),
    ...(lines.some(line => !line.trim()) ? ['a blank line'] : []),
    ...body.filter(at => !new RegExp(LINK.source).test(lines[at]!)).map(at => `a row with no source link: ${lines[at]!.trim()}`),
    ...parts.filter(name => !body.some(at => lines[at]!.includes(name))).map(name => `no row for ${name}`),
  ]
}

export const shownFaults = (text: string, asked = ''): string[] => [...registerFaults(text), ...jargonFaults(text), ...englishFaults(text, asked)]

export function ackFaults(line: string, asked = ''): string[] {
  return [
    ...([...line.trim()].length > ACK_CHARS ? [`over ${ACK_CHARS} characters`] : []),
    ...(sentences(line).length > 1 ? ['more than one sentence'] : []),
    ...(/[?？]/.test(line) ? ['a question'] : []),
    ...shownFaults(line, asked),
  ]
}

export function toneFaults(text: string, options: { reaction?: boolean } = {}): string[] {
  const prose = plain(text)
  const bubbles = text.trim().split(/\n\s*\n/).length
  return [
    ...STOCK.flatMap(pattern => { const found = pattern.exec(prose); return found ? [`stock phrase: ${found[0]}`] : [] }),
    ...((prose.match(APOLOGY)?.length ?? 0) > 1 ? ['more than one apology'] : []),
    ...(bubbles > BUBBLES_A_TURN ? [`${bubbles} bubbles`] : []),
    ...(options.reaction && sentences(text).length > 2 ? ['more than two sentences back to a thanks or a complaint'] : []),
  ]
}

export function linkFaults(text: string, read: boolean): string[] {
  if (!read) return []
  const bare = text.replace(LINK, ' ').match(URL_TEXT) ?? []
  return [
    ...bare.map(address => `bare address: ${address}`),
    ...(new RegExp(LINK.source).test(text) ? [] : ['no source link']),
  ]
}

type Shown = Pick<BotTurn, 'role' | 'text' | 'error'>

export function turnFaults(turns: Shown[]): { at: number; text: string; faults: string[] }[] {
  let asked = '', answered = 0, delivered = false
  return turns.flatMap((turn, at) => {
    if (turn.role === 'user') { asked = turn.text; answered = 0; delivered = false; return [] }
    if (turn.error) return delivered ? [{ at, text: turn.text, faults: ['banner after a delivered answer'] }] : []
    const seen = drawnBubbles(turn, 'ko').join('\n')
    const next = turns[at + 1]
    const ack = answered === 0 && next?.role === 'assistant' && !next.error ? ackFaults(turn.text, asked).map(fault => `first line: ${fault}`) : []
    answered++
    delivered ||= !!turn.text.trim()
    const faults = threadLang(turns.slice(0, at + 1)) === 'ko' ? [...shownFaults(seen, asked), ...toneFaults(turn.text), ...ack] : []
    return faults.length ? [{ at, text: turn.text, faults }] : []
  })
}

export const runTurns = (run: CaseRun): Shown[] => [run.trace, ...(run.turns ?? [])].filter(Boolean).flatMap(one => [
  ...(one.internal ? [] : [{ role: 'user' as const, text: one.message }]),
  ...(one.first && !one.final.text.trim().startsWith(one.first.text.trim()) ? [{ role: 'assistant' as const, text: one.first.text }] : []),
  { role: 'assistant' as const, text: one.final.text },
])

type Reaction = 'ask' | 'second'

export function voiceFaults(run: CaseRun, reaction?: Reaction, second?: string): string[] {
  const turns = runTurns(run)
  if (!turns.length) return []
  const each = turnFaults(turns).flatMap(one => one.faults)
  const names = [...new Set((run.members ?? []).map(member => member.name))]
  const merge = names.length > 1 ? (run.reports ?? []).flatMap(report => mergeFaults(report.text, names).map(fault => `merge: ${fault}`)) : []
  const reply = reaction === 'ask' ? run.trace?.final.text : reaction === 'second' ? (run.turns ?? []).find(turn => turn.message === second)?.final.text : undefined
  const back = reply ? toneFaults(reply, { reaction: true }).filter(fault => fault.startsWith('more than two')) : []
  const read = (run.site?.visits.length ?? 0) > 0 || (run.steps ?? []).some(line => /^(?:search_web|open_page|read_page|web_search|WebSearch|WebFetch)\b/.test(line))
  return [...each, ...merge, ...back, ...linkFaults(said(run), read)]
}

export function noBanner(run: CaseRun): boolean {
  const traces = [run.trace, ...(run.turns ?? [])].filter(Boolean)
  return !traces.some((one, at) => !!one.error && traces.slice(0, at + 1).some(earlier => earlier.final.text.trim()))
}

export const withReplyChecks = (one: EvalCase, reaction?: Reaction): EvalCase => ({
  ...one,
  grade: run => ({ ...one.grade(run), voice: !!one.as || voiceFaults(run, reaction, one.second?.text).length === 0, 'no-banner': noBanner(run) }),
})
