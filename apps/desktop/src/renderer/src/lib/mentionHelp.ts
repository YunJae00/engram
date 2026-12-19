import type { ListRows } from 'core'

export type MentionSection = 'room' | 'mine' | 'friend'
export interface Callable { id: string; name: string; handle?: string; avatar?: unknown; owner?: string; on?: boolean; section?: MentionSection; role?: string; working?: boolean; queued?: number; everyone?: true }

export const handleOf = (one: Callable): string => one.handle ?? one.name

export const withHandles = <T extends Callable>(roster: readonly T[]): T[] => roster.map(one => one.owner !== undefined && roster.some(other => other !== one && fold(other.name.trim()) === fold(one.name.trim())) ? { ...one, handle: `${one.name} (${one.owner})` } : one)

const fold = (text: string): string => text.normalize('NFC').toLowerCase()

export function mentionQuery(text: string, caret: number): { at: number; query: string } | null {
  const at = text.lastIndexOf('@', caret - 1)
  if (at < 0 || (at > 0 && !/\s/.test(text[at - 1]!))) return null
  const query = text.slice(at + 1, caret)
  return /\s/.test(query) ? null : { at, query }
}

const SYLLABLES = 0xac00, LAST_SYLLABLE = 0xd7a3, PER_INITIAL = 588, INITIALS = 0x1100, LAST_INITIAL = 0x1112

export const choseongOf = (text: string): string => [...text.normalize('NFC')].map(char => { const code = char.codePointAt(0)!; return code >= SYLLABLES && code <= LAST_SYLLABLE ? String.fromCodePoint(INITIALS + Math.floor((code - SYLLABLES) / PER_INITIAL)) : char }).join('')

const initialsOnly = (query: string): string | undefined => { const typed = query.normalize('NFKD'); return typed && [...typed].every(char => { const code = char.codePointAt(0)!; return code >= INITIALS && code <= LAST_INITIAL }) ? typed : undefined }

export const mentionMatches = <T extends { name: string }>(roster: readonly T[], query: string): T[] => {
  const initials = initialsOnly(query)
  return roster.filter(one => fold(one.name).includes(fold(query)) || (!!initials && choseongOf(one.name).includes(initials)))
}

export function withMention(text: string, at: number, caret: number, name: string): { text: string; caret: number } {
  const head = `${text.slice(0, at)}@${name} `
  return { text: head + text.slice(caret).replace(/^ /, ''), caret: head.length }
}

export function mentionParts(text: string, names: readonly string[]): { text: string; mention?: true }[] {
  const said = fold(text), keys = names.map(name => fold(name.trim())).filter(Boolean).sort((a, b) => b.length - a.length)
  const parts: { text: string; mention?: true }[] = []
  let from = 0
  for (let at = said.indexOf('@'); at >= 0; at = said.indexOf('@', at + 1)) {
    const hit = at < from || (at > 0 && /[\p{L}\p{N}]/u.test([...said.slice(Math.max(0, at - 2), at)].at(-1)!)) ? undefined : keys.find(key => said.startsWith(key, at + 1))
    if (!hit) continue
    if (at > from) parts.push({ text: text.slice(from, at) })
    from = at + 1 + hit.length
    parts.push({ text: text.slice(at, from), mention: true })
  }
  if (from < text.length) parts.push({ text: text.slice(from) })
  return parts
}

export const mentionChips = <T extends Callable>(text: string, roster: readonly T[]): { text: string; one?: T }[] => mentionParts(text, roster.map(handleOf)).map(part => {
  const one = part.mention ? roster.find(each => fold(handleOf(each).trim()) === fold(part.text.slice(1))) : undefined
  return one ? { text: part.text, one } : { text: part.text }
})

const mentionSpans = (text: string, names: readonly string[]): [number, number][] => {
  let from = 0
  return mentionParts(text, names).flatMap(part => { const to = from + part.text.length, span: [number, number][] = part.mention ? [[from, to]] : []; from = to; return span })
}

export function withoutMention(text: string, caret: number, names: readonly string[], key: 'Backspace' | 'Delete'): { text: string; caret: number } | null {
  const hit = mentionSpans(text, names).find(([from, to]) => key === 'Backspace' ? caret > from && caret <= to : caret >= from && caret < to)
  return hit ? { text: text.slice(0, hit[0]) + text.slice(hit[1]), caret: hit[0] } : null
}

export function mentionEdge(text: string, caret: number, was: number, names: readonly string[]): number {
  const hit = mentionSpans(text, names).find(([from, to]) => caret > from && caret < to)
  return hit ? (caret > was ? hit[1] : hit[0]) : caret
}

export const friendBotsOf = (rows: ListRows | null): Callable[] => (rows?.people ?? []).filter(section => section.owner !== undefined).flatMap(section => section.rows.map(one => ({ id: one.room, name: one.name, ...one.avatar ? { avatar: one.avatar } : {}, owner: section.owner!, on: !!one.connected })))

export function mentionedIn(draft: string, roster: readonly Callable[]): Callable[] {
  const named = new Set(mentionParts(draft, roster.map(handleOf)).filter(part => part.mention).map(part => fold(part.text.slice(1))))
  return roster.filter(one => named.has(fold(handleOf(one).trim())))
}

export const mentionNotices = (draft: string, roster: readonly Callable[], group: boolean): { away?: Callable; invite?: Callable; busy?: Callable } => {
  const named = mentionedIn(draft, roster), away = named.find(one => one.on === false), invite = group ? named.find(one => one.section === 'mine') : undefined, busy = named.find(one => one.owner === undefined && !one.everyone && (one.working || !!one.queued))
  return { ...away ? { away } : {}, ...invite ? { invite } : {}, ...busy ? { busy } : {} }
}
