import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = fileURLToPath(new URL('../', import.meta.url))
const DIRECTIVE = /^\s*(eslint-(disable|enable)|@ts-(expect-error|nocheck)|@vitest-environment|c8 ignore|istanbul ignore|prettier-ignore|@vite-ignore|webpack\w+|#__PURE__|@__PURE__|<reference |swiftlint:|swift-format-ignore|clang-format (on|off)|NOLINT|IWYU pragma|yaml-language-server:|yamllint |shellcheck |ReSharper (disable|restore))/
const LICENSE = /SPDX-License-Identifier|Copyright/
const SCRIPT = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/
const C_LIKE = /\.(cs|swift|cpp|h|hpp)$/
const PATTERNS = ['ts', 'tsx', 'mts', 'cts', 'js', 'mjs', 'cjs', 'cs', 'swift', 'cpp', 'h', 'hpp', 'html', 'yml', 'yaml'].map(ext => `*.${ext}`)

const body = comment => comment.replace(/^(\/\/\/?|\/\*\*?|<!--|#)/, '').replace(/(\*\/|-->)$/, '')

function scriptComments(file, text, offset = 0) {
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : /\.(c|m)?js$|\.html$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind), seen = new Set(), found = []
  const visit = node => {
    if (node.kind !== ts.SyntaxKind.JsxText)
      for (const ranges of [ts.getLeadingCommentRanges(text, node.pos), ts.getTrailingCommentRanges(text, node.pos)])
        for (const range of ranges ?? []) {
          if (seen.has(range.pos)) continue
          seen.add(range.pos)
          found.push([range.pos + offset, range.end + offset])
        }
    for (const child of node.getChildren(source)) visit(child)
  }
  visit(source)
  return found
}

function cLikeComments(text, lang) {
  const found = [], n = text.length
  let i = 0
  const identifier = at => /[A-Za-z0-9_]/.test(text[at - 1] ?? '')
  const sticky = pattern => { pattern.lastIndex = i; return pattern.exec(text) }
  const hole = (close, after) => { i = after; code(close); return i + 1 }
  const quoted = (from, close, { escape = '', holes = false, verbatim = false, lines = close.startsWith('"""') || verbatim } = {}) => {
    let j = from
    while (j < n) {
      if (verbatim && text.startsWith('""', j)) j += 2
      else if (text.startsWith(close, j)) return j + close.length
      else if (!lines && text[j] === '\n') return j
      else if (escape && text.startsWith(escape, j)) j = holes && lang === 'swift' && text[j + escape.length] === '(' ? hole(')', j + escape.length + 1) : j + escape.length + 1
      else if (holes && lang === 'cs' && text[j] === '{') j = text[j + 1] === '{' ? j + 2 : hole('}', j + 1)
      else j++
    }
    return n
  }
  const literal = () => {
    if (lang === 'cs') {
      const m = sticky(/(\$*)(@?)(\$*)("{3,}|"|')/y)
      if (!m) return false
      const start = i + m[0].length, holes = Boolean(m[1] || m[3])
      if (m[4] === "'") i = quoted(start, "'", { escape: '\\' })
      else if (m[4].length >= 3) i = text.indexOf(m[4], start) < 0 ? n : text.indexOf(m[4], start) + m[4].length
      else i = quoted(start, '"', m[2] ? { verbatim: true, holes } : { escape: '\\', holes })
      return true
    }
    if (lang === 'swift') {
      const m = sticky(/(#*)("""|")/y)
      if (!m) return false
      i = quoted(i + m[0].length, m[2] + m[1], { escape: `\\${m[1]}`, holes: true })
      return true
    }
    if (identifier(i) && text[i] !== '"') return false
    const m = sticky(/(u8|u|U|L)?(R?)("|')/y)
    if (!m) return false
    const start = i + m[0].length
    if (m[3] === "'") i = quoted(start, "'", { escape: '\\' })
    else if (m[2]) i = quoted(start, `)${text.slice(start, text.indexOf('(', start))}"`, { lines: true })
    else i = quoted(start, '"', { escape: '\\' })
    return true
  }
  const code = close => {
    const open = close === ')' ? '(' : '{'
    let depth = 0
    while (i < n) {
      const c = text[i]
      if (close && c === close && depth-- === 0) return
      if (close && c === open) depth++
      if (text.startsWith('//', i)) {
        const end = text.indexOf('\n', i)
        found.push([i, end < 0 ? n : end])
        i = end < 0 ? n : end
      } else if (text.startsWith('/*', i)) {
        let level = 1, j = i + 2
        while (j < n && level) {
          const step = text.startsWith('*/', j) ? -1 : lang === 'swift' && text.startsWith('/*', j) ? 1 : 0
          level += step
          j += step ? 2 : 1
        }
        found.push([i, j])
        i = j
      } else if (!(/["'@$#RuUL]/.test(c) && literal())) i++
    }
  }
  code('')
  return found
}

function cssComments(text, offset) {
  const found = []
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"' || text[i] === "'") {
      const quote = text[i]
      for (i++; i < text.length && text[i] !== quote && text[i] !== '\n'; i++) if (text[i] === '\\') i++
    } else if (text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2)
      const stop = end < 0 ? text.length : end + 2
      found.push([i + offset, stop + offset])
      i = stop - 1
    }
  }
  return found
}

function htmlComments(file, text) {
  const found = []
  let i = 0
  while (i < text.length) {
    if (text.startsWith('<!--', i)) {
      const end = text.indexOf('-->', i + 4)
      found.push([i, end < 0 ? text.length : end + 3])
      i = end < 0 ? text.length : end + 3
      continue
    }
    const tag = /<([A-Za-z][\w-]*)/y
    tag.lastIndex = i
    const m = tag.exec(text)
    if (!m) { i++; continue }
    let j = i + m[0].length
    while (j < text.length && text[j] !== '>') j = text[j] === '"' || text[j] === "'" ? text.indexOf(text[j], j + 1) + 1 || text.length : j + 1
    i = j + 1
    const name = m[1].toLowerCase()
    if (name !== 'script' && name !== 'style') continue
    const close = text.toLowerCase().indexOf(`</${name}`, i)
    const end = close < 0 ? text.length : close
    found.push(...(name === 'style' ? cssComments(text.slice(i, end), i) : scriptComments(file, text.slice(i, end), i)))
    i = end
  }
  return found
}

function yamlComments(text) {
  const found = []
  let start = 0, block = -1, quote = ''
  while (start <= text.length) {
    const stop = text.indexOf('\n', start) < 0 ? text.length : text.indexOf('\n', start)
    const line = text.slice(start, stop), indent = line.match(/^ */)[0].length
    if (block >= 0 && !quote && (!line.trim() || indent > block)) { start = stop + 1; continue }
    block = -1
    let j = 0, codeEnd = line.length
    while (j < line.length) {
      const c = line[j]
      if (quote) {
        if (quote === '"' && c === '\\') j += 2
        else if (c === quote && quote === "'" && line[j + 1] === "'") j += 2
        else { if (c === quote) quote = ''; j++ }
      } else if (c === '#' && (j === 0 || /\s/.test(line[j - 1]))) {
        found.push([start + j, stop])
        codeEnd = j
        break
      } else {
        if ((c === '"' || c === "'") && (j === 0 || /[\s[{,]/.test(line[j - 1]))) quote = c
        j++
      }
    }
    if (!quote && /(^\s*|[:-]\s+)[|>][-+1-9]*\s*$/.test(line.slice(0, codeEnd))) block = indent
    start = stop + 1
  }
  return found
}

function allComments(file, text) {
  if (SCRIPT.test(file)) return scriptComments(file, text)
  if (C_LIKE.test(file)) return cLikeComments(text, file.endsWith('.cs') ? 'cs' : file.endsWith('.swift') ? 'swift' : 'cpp')
  if (file.endsWith('.html')) return htmlComments(file, text)
  if (/\.ya?ml$/.test(file)) return yamlComments(text)
  return []
}

export function commentRanges(file, text) {
  const ranges = allComments(file, text).sort((a, b) => a[0] - b[0])
  const lead = text.replace(/^\uFEFF?(#![^\n]*)?/, '')
  const headerAt = ranges.length && /^\s*$/.test(lead.slice(0, ranges[0][0] - (text.length - lead.length))) ? ranges[0][0] : -1
  return ranges.filter(([start, end]) => {
    const comment = text.slice(start, end)
    return !DIRECTIVE.test(body(comment)) && !(start === headerAt && LICENSE.test(comment))
  })
}

export function commentLines(file, text) {
  return [...new Set(commentRanges(file, text).map(([start]) => text.slice(0, start).split('\n').length))]
}

export function stripComments(file, text) {
  let out = text
  for (const [start, end] of commentRanges(file, text).reverse()) {
    const lineStart = out.lastIndexOf('\n', start - 1) + 1
    const lineEnd = out.indexOf('\n', end) < 0 ? out.length : out.indexOf('\n', end)
    const before = out.slice(lineStart, start), after = out.slice(end, lineEnd)
    if (!before.trim() && !after.trim()) {
      const rest = out.slice(Math.min(out.length, lineEnd + 1)), head = out.slice(0, lineStart)
      out = head + (/(^|\n[ \t]*\n)$/.test(head) ? rest.replace(/^[ \t]*\n/, '') : rest)
    }
    else if (!after.trim()) out = out.slice(0, lineStart) + before.trimEnd() + out.slice(lineEnd)
    else if (!before.trim()) out = out.slice(0, start) + after.trimStart() + out.slice(lineEnd)
    else out = out.slice(0, lineStart) + before.trimEnd() + (out.slice(start, end).includes('\n') ? '\n' : ' ') + after.trimStart() + out.slice(lineEnd)
  }
  return out
}

export function repoFiles() {
  const listed = execFileSync('git', ['ls-files', ...PATTERNS], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 })
  return listed.split('\n').filter(file => file && !/^(tmp|fixtures)\//.test(file))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const fix = process.argv.includes('--fix')
  const bad = []
  for (const file of repoFiles()) {
    const text = readFileSync(join(root, file), 'utf8')
    const lines = commentLines(file, text)
    if (!lines.length) continue
    if (fix) writeFileSync(join(root, file), stripComments(file, text))
    else bad.push(...lines.map(line => `${file}:${line}`))
  }
  if (bad.length) {
    console.error(`Code comments (only license headers and tool directives are allowed; node scripts/comment-scan.mjs --fix removes them):\n${bad.join('\n')}`)
    process.exit(1)
  }
}
