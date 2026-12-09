import type { ListRows } from 'core'

export interface Callable { id: string; name: string; avatar?: unknown; owner?: string; on?: boolean }

const fold = (text: string): string => text.normalize('NFC').toLowerCase()

export function mentionQuery(text: string, caret: number): { at: number; query: string } | null {
  const at = text.lastIndexOf('@', caret - 1)
  if (at < 0 || (at > 0 && !/\s/.test(text[at - 1]!))) return null
  const query = text.slice(at + 1, caret)
  return /\s/.test(query) ? null : { at, query }
}

export const mentionMatches = <T extends { name: string }>(roster: readonly T[], query: string): T[] => roster.filter(one => fold(one.name).includes(fold(query)))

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

export const friendBotsOf = (rows: ListRows | null): Callable[] => (rows?.people ?? []).filter(section => section.owner !== undefined).flatMap(section => section.rows.map(one => ({ id: one.room, name: one.name, ...one.avatar ? { avatar: one.avatar } : {}, owner: section.owner!, on: !!one.connected })))

export function awayMentioned(draft: string, roster: readonly Callable[]): Callable | undefined {
  const away = roster.filter(one => one.on === false)
  const named = new Set(mentionParts(draft, away.map(one => one.name)).filter(part => part.mention).map(part => part.text.slice(1).normalize('NFC').toLowerCase()))
  return away.find(one => named.has(one.name.trim().normalize('NFC').toLowerCase()))
}
