import { normalizeProse } from '../../../../packages/core/src/prose.js'

function unfence(text: string): string {
  const lines = text.split('\n')
  const open = lines.findIndex((l) => l.trim() !== '')
  if (open < 0 || !/^\s*```(?:markdown|md)\s*$/i.test(lines[open] ?? '')) return text
  const fences = lines.filter((l) => /^\s*```/.test(l)).length
  const lastText = lines.reduce((at, l, i) => (l.trim() === '' ? at : i), -1)
  if (fences === 1) return lines.slice(open + 1).join('\n')
  if (fences === 2 && /^\s*```\s*$/.test(lines[lastText] ?? '')) return lines.slice(open + 1, lastText).join('\n')
  return text
}

const REPLIES_OPEN = /^[ \t]*```[ \t]*replies[ \t]*$/im

function withoutReplies(text: string): string {
  const open = text.search(REPLIES_OPEN)
  if (open < 0) return text
  const rest = text.slice(open).split('\n')
  const close = rest.findIndex((line, index) => index > 0 && /^\s*```\s*$/.test(line))
  return (text.slice(0, open) + (close < 0 ? '' : rest.slice(close + 1).join('\n'))).trimEnd()
}

export function answerText(text: string): string {
  return normalizeProse(withoutReplies(unfence(text)))
}
