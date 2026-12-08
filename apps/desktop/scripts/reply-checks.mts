import type { CaseRun, EvalCase } from '../src/main/runner.js'
import { answerBubbles, drawnBubbles } from '../src/renderer/src/markdown.js'
import { threadLang } from '../src/renderer/src/lib/threadLang.js'
import { FRIEND_LINK } from '../../../packages/core/src/friends.js'

const LINK = /\[[^\]\n]+\]\((?:https?:\/\/|file:|engram-artifact:)[^)\s]+\)/g
const URL_TEXT = new RegExp(`(?:https?://|${FRIEND_LINK})[^\\s)\\]]+`, 'g')
const FORMAL = /(?:니다|니까)[.!?…]*$/
const PLAIN = /[다어아해야지냐니자라게래대걸네군][.!?]+$/
const JARGON: [string, RegExp][] = [
  ['internal word', /(?<!\p{Script=Hangul})(?:에이전트|세션|턴|토큰|프롬프트|런타임|컨텍스트|샌드박스)(?=(?:으로|에서|에게|이에요|예요|이|가|은|는|을|를|의|도|만|과|와|로|에)?(?!\p{Script=Hangul}))|(?<!\p{Script=Hangul})(?:리드|멤버)(?:가|는|를|에게)/u],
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
const ACK_CHARS = 60

const plain = (text: string): string => text.replace(LINK, ' ').replace(URL_TEXT, ' ').replace(/`[^`\n]*`/g, ' ').replace(/"[^"\n]*"|“[^”\n]*”|'[^'\n]*'|「[^」\n]*」/g, '""')
const proseLines = (text: string): string[] => plain(text).split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('|') && !line.startsWith('#'))
const sentences = (text: string): string[] => proseLines(text).flatMap(line => line.replace(/^(?:[-*]|\d+\.)\s+/, '').split(/(?<=[.!?…])\s+|\s+[—–]\s+/)).map(one => one.replace(/\s*\([^()]*\)\s*$/, '').trim()).filter(Boolean)

export const langOf = (run: CaseRun) => threadLang(run.thread ?? [])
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
    ...(answerBubbles(text).length > 1 ? [`${answerBubbles(text).length} bubbles`] : []),
    ...body.filter(at => !new RegExp(LINK.source).test(lines[at]!)).map(at => `a row with no source link: ${lines[at]!.trim()}`),
    ...parts.filter(name => !body.some(at => lines[at]!.includes(name))).map(name => `no row for ${name}`),
  ]
}

export function ackFaults(line: string, asked = ''): string[] {
  return [
    ...(/\p{Script=Hangul}/u.test(asked) && !/\p{Script=Hangul}/u.test(line) ? ['no Hangul for a Korean message'] : []),
    ...([...line.trim()].length > ACK_CHARS ? [`over ${ACK_CHARS} characters`] : []),
    ...(sentences(line).length > 1 ? ['more than one sentence'] : []),
    ...(/[?？]/.test(line) ? ['a question'] : []),
  ]
}

export interface Row { role: string; text: string; progress?: boolean; error?: string | boolean; result?: boolean }

export interface Exchange { asked: string; korean: boolean; first: string; ack: boolean; shown: string[]; result?: string; parts: string[]; bannerAfterAnswer: boolean }

const answers = (row: Row): boolean => row.role === 'assistant' && !row.progress && !row.error && !!row.text.trim()

export function exchanges(rows: Row[], parts: string[] = []): Exchange[] {
  return rows.flatMap((row, at) => {
    if (row.role !== 'user') return []
    const next = rows.findIndex((one, after) => after > at && one.role === 'user')
    const own = rows.slice(at + 1, next < 0 ? rows.length : next).filter(one => one.role === 'assistant')
    const lang = threadLang(rows.slice(0, at + 1))
    const seen = own.filter(one => !one.error && one.text.trim())
    const shown = seen.map(one => one.progress ? one.text.trim() : drawnBubbles(one, lang).join('\n'))
    const result = own.find(one => one.result)?.text
    return [{
      asked: row.text,
      korean: lang === 'ko',
      first: (shown[0] ?? '').trim().split('\n')[0]!,
      ack: !!seen[0]?.progress,
      shown,
      ...(result === undefined ? {} : { result }),
      parts,
      bannerAfterAnswer: own.some((one, index) => !!one.error && own.slice(0, index).some(answers)),
    }]
  })
}

const visibleFaults = (text: string, one: Exchange): string[] => [...(one.korean ? [...registerFaults(text), ...englishFaults(text, one.asked)] : []), ...jargonFaults(text)]

export function exchangeFaults(one: Exchange): string[] {
  return [
    ...one.shown.flatMap(text => visibleFaults(text, one)),
    ...(one.first ? [...visibleFaults(one.first, one), ...(one.ack ? ackFaults(one.first, one.asked) : [])].map(fault => `first line: ${fault}`) : []),
    ...(one.result !== undefined && one.parts.length > 1 ? mergeFaults(one.result, one.parts).map(fault => `merge: ${fault}`) : []),
  ]
}

export const voiceFaults = (run: CaseRun): string[] => exchanges(run.thread ?? [], [...new Set((run.members ?? []).map(member => member.name))]).flatMap(exchangeFaults)

export const noBanner = (run: CaseRun): boolean => !exchanges(run.thread ?? []).some(one => one.bannerAfterAnswer)

export const withReplyChecks = (one: EvalCase): EvalCase => ({
  ...one,
  grade: run => ({ ...one.grade(run), voice: !!one.as || voiceFaults(run).length === 0, 'no-banner': noBanner(run) }),
})
