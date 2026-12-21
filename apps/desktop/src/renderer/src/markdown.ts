import { marked, type Tokens } from 'marked'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MentionChip } from './components/Avatar.js'
import { handleOf, mentionChips, type Callable } from './lib/mentionHelp.js'
import { t } from './i18n.js'
import { displayTaskAnswer, type ThreadLang } from './lib/threadLang.js'
import type { FileCard } from 'core'
import { replacedLinks, withCards } from '../../shared/file-cards.js'
import { normalizeProse } from '../../../../../packages/core/src/prose.js'

function dedent(text: string): string {
  const lines = text.split('\n')
  const indents = lines.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length)
  const shared = indents.length > 0 ? Math.min(...indents) : 0
  const flat = shared > 0 ? lines.map((l) => l.slice(shared)) : lines
  let fenced = false
  return flat.map((line) => {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; return line }
    return !fenced && /^ {4,}\S/.test(line) ? line.trimStart() : line
  }).join('\n')
}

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

class DoubleTildeTokenizer extends marked.Tokenizer {
  override del(src: string): Tokens.Del | undefined {
    const token = super.del(src)
    return token?.raw.startsWith('~~') ? token : undefined
  }

  override emStrong(src: string, maskedSrc: string, prevChar?: string): Tokens.Em | Tokens.Strong | undefined {
    return super.emStrong(src, maskedSrc.replace(PARTICLE_AFTER_CLOSER, '$1.'), prevChar)
  }
}
const PARTICLE_AFTER_CLOSER = /([^\s*\p{L}\p{N}]\*{2,})\p{Script=Hangul}/gu
export const markdownTokenizer = (): InstanceType<typeof marked.Tokenizer> => new DoubleTildeTokenizer()

const REPLIES_OPEN = /^[ \t]*```[ \t]*replies[ \t]*$/im

function withoutReplies(text: string): string {
  const open = text.search(REPLIES_OPEN)
  if (open < 0) return text
  const rest = text.slice(open).split('\n')
  const close = rest.findIndex((line, index) => index > 0 && /^\s*```\s*$/.test(line))
  return (text.slice(0, open) + (close < 0 ? '' : rest.slice(close + 1).join('\n'))).trimEnd()
}

type Filed = { text: string; files?: readonly FileCard[] }
export const withFiles = (message: Filed): string => withCards(message.text, message.files)
export const staleLinks = (message: Filed): string => replacedLinks(message.files).join('\n')

export function drawnBubbles(message: Filed, lang: ThreadLang): string[] {
  const visible = answerText(displayTaskAnswer(withFiles(message), lang)).trim()
  return visible ? [visible] : []
}

export function answerText(text: string): string {
  return normalizeProse(withoutReplies(unfence(text)))
}

const SHORT_CELL = 16
const SHORT_LINK = 20
const NUMERIC_CELL = /^[^\p{L}]*\d[^\p{L}]*\p{L}{0,3}$/u
const COPIED_ICON = '<svg class="copied-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>'
const COPY_ICON = '<svg class="copy-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>'
const plainText = (html: string): string => html.replace(/<[^>]+>/g, '').replace(/&(?:amp|lt|gt|quot|#39);/g, 'x').trim()
const shortCell = (plain: string): boolean => plain.length <= SHORT_CELL || !/\s/.test(plain)

function tableHtml(token: Tokens.Table, inline: (tokens: Tokens.TableCell['tokens']) => string): string {
  const read = (row: Tokens.TableCell[]) => row.map(cell => { const html = inline(cell.tokens); return { html, plain: plainText(html), align: cell.align } })
  const head = read(token.header), body = token.rows.map(read)
  const numeric = head.map((_, column) => {
    const filled = body.map(row => row[column]?.plain ?? '').filter(Boolean)
    return filled.length > 0 && filled.every(plain => NUMERIC_CELL.test(plain))
  })
  const cell = (tag: 'th' | 'td', one: ReturnType<typeof read>[number], column: number): string =>
    `<${tag}${shortCell(one.plain) ? ' data-cell="short"' : ''}${one.align ? ` align="${one.align}"` : numeric[column] ? ' data-num="true"' : ''}>${one.html}</${tag}>`
  const row = (tag: 'th' | 'td', cells: ReturnType<typeof read>): string => `<tr>${cells.map((one, column) => cell(tag, one, column)).join('')}</tr>`
  return `<div class="answer-table" tabindex="0"><table><thead>${row('th', head)}</thead><tbody>${body.map(cells => row('td', cells)).join('')}</tbody></table></div>`
}

const FILE_LINK = /\[[^\]]*\]\((engram-artifact:[^)\s]+)\)/g
const FILE_LINE = /^\s*(?:[-*]\s+)?(\[[^\]]*\]\(engram-artifact:[^)\s]+\))\s*$/
export interface AnswerFile { id: string; name: string }
export function answerFiles(text: string, stale = ''): { text: string; files: AnswerFile[] } {
  const files: AnswerFile[] = []
  const links = new Set<string>()
  const old = stale.split('\n')
  for (const match of text.matchAll(FILE_LINK)) {
    if (old.includes(match[1]!.slice('engram-artifact:'.length))) continue
    try {
      const id = decodeURIComponent(match[1]!.slice('engram-artifact:'.length))
      links.add(match[0])
      if (!files.some(file => file.id === id)) files.push({ id, name: id.replace(/^[0-9a-f-]{36}-/i, '') })
    } catch {}
  }
  return { text: text.split('\n').filter(line => !links.has(FILE_LINE.exec(line)?.[1] ?? '')).join('\n'), files }
}

const filesOf = (message: Filed & { role: string }): string[] => { const text = withFiles(message); return message.role === 'assistant' && text.includes('engram-artifact:') ? answerFiles(answerText(text), staleLinks(message)).files.map(file => file.id) : [] }
export const linkedFiles = (messages: readonly (Filed & { role: string })[]): string => messages.flatMap(filesOf).join('\n')

export function laterFiles(messages: readonly (Filed & { role: string })[]): string[] {
  const out: string[] = [], later = new Set<string>()
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]!.role !== 'assistant') later.clear()
    const ids = filesOf(messages[i]!)
    out[i] = ids.filter(id => later.has(id)).join('\n')
    for (const id of ids) later.add(id)
  }
  return out
}

const LINE_BREAK = /^<br\s*\/?>$/i
const SAFE_HREF = /^(?:https?:\/\/|mailto:|engram-artifact:)/i
const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, char => HTML_ESCAPES[char]!)

const FENCE = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/
const HEADING = /^[ \t]{0,3}#{1,6}[ \t]+\S/
const RULE = /^[ \t]{0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/

export function streamParts(text: string): { settled: string; tail: string } {
  let open: { char: string; length: number } | null = null
  let cut = 0
  let offset = 0
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const hasBreak = i < lines.length - 1
    const mark = FENCE.exec(line)
    let closed = false
    if (mark) {
      const token = mark[1]!
      if (!open) open = { char: token[0]!, length: token.length }
      else if (token[0] === open.char && token.length >= open.length && (mark[2] ?? '').trim() === '') { open = null; closed = true }
    }
    const next = offset + line.length + (hasBreak ? 1 : 0)
    if (!open && hasBreak && (line.trim() === '' || closed || HEADING.test(line) || RULE.test(line))) cut = next
    offset = next
  }
  return cut > 0 && cut < text.length ? { settled: text.slice(0, cut), tail: finishedTail(text.slice(cut)) } : { settled: '', tail: finishedTail(text) }
}

const TABLE_ROW = /^\s*\|/
const DELIMITER_ROW = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/

function heldTable(lines: string[]): number {
  const end = lines.at(-1) === '' ? lines.length - 1 : lines.length
  let start = end
  while (start > 0 && TABLE_ROW.test(lines[start - 1]!)) start--
  const rows = end - start
  if (rows === 1) return start
  return rows === 2 && DELIMITER_ROW.test(lines[start + 1]!) && end === lines.length ? start : lines.length
}

const CLOSERS: Record<string, string> = { '`': '`', '**': '**', '~~': '~~', '*': '*', '[': ']()' }

function closedLine(line: string): string {
  const open: { mark: string; at: number }[] = []
  const top = (): string | undefined => open.at(-1)?.mark
  const toggle = (mark: string, at: number): void => {
    const found = open.map(one => one.mark).lastIndexOf(mark)
    if (found >= 0) open.length = found
    else open.push({ mark, at })
  }
  for (let i = 0; i < line.length; i++) {
    const char = line[i]!
    if (char === '\\') { i++; continue }
    if (top() === '`') { if (char === '`') open.pop(); continue }
    if (top() === '(') { if (char === ')') open.pop(); continue }
    if (char === '`') open.push({ mark: '`', at: i })
    else if (line.startsWith('**', i) || line.startsWith('~~', i)) { toggle(line.slice(i, i + 2), i); i++ }
    else if (char === '*') { if (top() === '*' || /\S/.test(line[i + 1] ?? '')) toggle('*', i) }
    else if (char === '[') open.push({ mark: '[', at: i })
    else if (char === ']' && top() === '[') { open.pop(); if (line[i + 1] === '(') { open.push({ mark: '(', at: i + 1 }); i++ } }
  }
  let body = line, closing = ''
  for (const one of open.reverse()) {
    if (one.mark === '(') { body = body.slice(0, one.at + 1); closing += ')' }
    else if (!closing && !body.slice(one.at + one.mark.length).trim()) body = body.slice(0, one.at)
    else closing += CLOSERS[one.mark]
  }
  return body.trimEnd() + closing
}

function finishedTail(tail: string): string {
  const lines = tail.split('\n')
  let fenced = false
  for (const line of lines) if (FENCE.test(line)) fenced = !fenced
  if (fenced) return tail
  const kept = lines.slice(0, heldTable(lines))
  let last = kept.length - 1
  while (last >= 0 && !kept[last]!.trim()) last--
  if (last >= 0 && !TABLE_ROW.test(kept[last]!)) kept[last] = closedLine(kept[last]!)
  return kept.join('\n')
}

type AnswerSlot = { label: string; key: string; text: string; html: string }
let lastAnswer: AnswerSlot | null = null
let priorAnswer: AnswerSlot | null = null

function cachedAnswer(label: string, key: string, text: string, build: () => string): string {
  const same = (slot: AnswerSlot | null): slot is AnswerSlot => slot !== null && slot.label === label && slot.key === key && slot.text === text
  if (same(lastAnswer)) return lastAnswer.html
  if (same(priorAnswer)) { const found = priorAnswer; priorAnswer = lastAnswer; lastAnswer = found; return found.html }
  const html = build()
  priorAnswer = lastAnswer
  lastAnswer = { label, key, text, html }
  return html
}

export function answerHtml(text: string, sourceUrls: string[] = [], roster: readonly Callable[] = []): string {
  const key = JSON.stringify([sourceUrls, roster.map(one => [one.id, handleOf(one), one.avatar ?? null])])
  return cachedAnswer(t('answer.copyCode'), key, text, () => renderAnswerHtml(text, sourceUrls, roster))
}

function renderAnswerHtml(text: string, sourceUrls: string[], roster: readonly Callable[]): string {
  const visible = answerText(text)
  const renderer = new marked.Renderer()
  const link = renderer.link.bind(renderer)
  renderer.link = token => {
    if (/^x-apple\.systempreferences:com\.apple\.preference\.security\?Privacy_(?:Accessibility|ScreenCapture|ListenEvent)$/.test(token.href))
      return link(token).replace('<a ', '<a target="_blank" rel="noopener noreferrer" ')
    if (!SAFE_HREF.test(token.href)) return renderer.parser.parseInline(token.tokens)
    return link(token).replace('<a ', `<a ${token.text.length <= SHORT_LINK ? 'data-short="true" ' : ''}target="_blank" rel="noopener noreferrer" `)
  }
  const plain = renderer.text.bind(renderer)
  renderer.text = token => 'tokens' in token && token.tokens || ('escaped' in token && token.escaped) || !roster.length ? plain(token) : mentionChips(token.text, roster).map(part => part.one ? renderToStaticMarkup(createElement(MentionChip, { one: part.one, text: part.text })) : escapeHtml(part.text)).join('')
  renderer.html = token => LINE_BREAK.test(token.text) ? '<br>' : escapeHtml(token.text)
  renderer.image = token => SAFE_HREF.test(token.href) ? `<a href="${escapeHtml(token.href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(token.text || token.href)}</a>` : escapeHtml(token.text)
  const paragraph = renderer.paragraph.bind(renderer)
  renderer.paragraph = token => {
    const links = token.tokens.filter(item => item.type !== 'br' && (item.type !== 'text' || item.raw.trim()))
    const redundant = links.length > 0 && links.every(item => {
      if (item.type !== 'link' || item.text !== item.href) return false
      try { return sourceUrls.includes(new URL(item.href).href) } catch { return false }
    })
    return redundant ? '' : paragraph(token)
  }
  renderer.table = token => tableHtml(token, tokens => renderer.parser.parseInline(tokens))
  renderer.checkbox = token => `<span class="answer-check"${token.checked ? ' data-checked="true"' : ''}></span>`
  const code = renderer.code.bind(renderer)
  renderer.code = token => `<div class="answer-code"><div class="answer-code-head"><button type="button" data-copy-code="true" aria-label="${t('answer.copyCode')}" title="${t('answer.copyCode')}">${COPY_ICON}${COPIED_ICON}</button></div>${code(token)}</div>`
  return marked.parse(dedent(visible), { async: false, breaks: true, renderer, tokenizer: markdownTokenizer() }) as string
}
