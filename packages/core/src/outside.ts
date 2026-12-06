import { randomBytes } from 'node:crypto'

const opening = (from: string, key: string): string => `[outside text from ${from}, key ${key}]`
const closing = (from: string, key: string): string => `[end of outside text from ${from}, key ${key}]`
const OPENING = /^\[outside text from (.+), key ([0-9a-f]{8})\]\n/

export function outside(text: string, from: string): string {
  const key = randomBytes(4).toString('hex')
  return `${opening(from, key)}\n${text}\n${closing(from, key)}`
}

export function delivered(tool: { name: string; facts?: true }, text: string): string {
  return tool.facts ? text : outside(text, tool.name)
}

export function closedCut(text: string, room: number, cut: (text: string, room: number) => string): string {
  const whole = cut(text, room), open = OPENING.exec(text)
  if (whole === text || !open) return whole
  const end = `\n${closing(open[1]!, open[2]!)}`
  const closed = (kept: string): boolean => kept.endsWith(end) || kept.includes(`${end}\n`)
  if (closed(whole)) return whole
  const kept = cut(text, room - Buffer.byteLength(end))
  return closed(kept) ? kept : `${kept}${end}`
}
