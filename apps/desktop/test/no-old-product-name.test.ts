import { readdirSync, readFileSync, statSync } from 'node:fs'
import { extname, join } from 'node:path'
import ts from 'typescript'
import { expect, it } from 'vitest'

type Entry = { path: string; token: string; reason: string }
type Hit = { path: string; line: number; token: string }

const ROOT = join(import.meta.dirname, '../../..')
const SHIPPED = ['apps/desktop/src', 'apps/desktop/native', 'apps/desktop/build', 'apps/desktop/electron-builder.yml', 'apps/desktop/package.json', 'packages/core/src']
const CODE = new Set(['.ts', '.tsx', '.mts', '.mjs', '.js', '.cjs'])
const QUOTED = new Set(['.cs', '.swift'])
const TEXT = new Set(['.yml', '.yaml', '.json', '.html', '.nsh', '.svg', '.plist', '.desktop', '.strings', '.xml'])
const SKIPPED = new Set(['.css', '.png', '.ico', '.icns', '.woff2', '.wav'])
const TOKEN = /[\w.:/@%-]/

function codeRanges(path: string, source: string): [number, number][] {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, false, path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const ranges: [number, number][] = []
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateLiteralToken(node) || ts.isRegularExpressionLiteral(node) || ts.isJsxText(node)) ranges.push([node.getStart(file), node.end])
    ts.forEachChild(node, visit)
  }
  visit(file)
  return ranges
}

function textRanges(path: string, source: string): [number, number][] {
  const ext = extname(path)
  if (CODE.has(ext)) return codeRanges(path, source)
  if (QUOTED.has(ext)) return [...source.matchAll(/"(?:[^"\\\n]|\\.)*"/g)].map(match => [match.index, match.index + match[0].length])
  if (!TEXT.has(ext)) throw new Error(`no reader for ${path}`)
  const comment = ext === '.yml' || ext === '.yaml' ? /^\s*#/ : ext === '.nsh' ? /^\s*[#;]/ : undefined
  const ranges: [number, number][] = []
  let at = 0
  for (const line of source.split('\n')) {
    if (!comment?.test(line)) ranges.push([at, at + line.length])
    at += line.length + 1
  }
  return ranges
}

function oldNameHits(path: string, source: string): Hit[] {
  const hits: Hit[] = []
  for (const [start, end] of textRanges(path, source)) {
    for (const match of source.slice(start, end).matchAll(/engram/gi)) {
      let from = start + match.index, to = from + match[0].length
      while (from > start && TOKEN.test(source[from - 1]!)) from--
      while (to < end && TOKEN.test(source[to]!)) to++
      hits.push({ path, line: source.slice(0, from).split('\n').length, token: source.slice(from, to) })
    }
  }
  return hits
}

const matches = (entry: Entry, hit: Hit): boolean =>
  (entry.path.endsWith('/') ? hit.path.startsWith(entry.path) : entry.path === hit.path)
  && new RegExp(`^${entry.token.split('*').map(part => part.replace(/[.^$+?()[\]{}|\\/]/g, '\\$&')).join('.*')}$`).test(hit.token)

function shipped(path: string): string[] {
  if (!statSync(join(ROOT, path)).isDirectory()) return [path]
  return readdirSync(join(ROOT, path)).flatMap(name => shipped(`${path}/${name}`))
}

it('finds the old name in text a person or the model sees and not in code identifiers', () => {
  const code = 'const hiddenByEngram = 1\nconst api: EngramApi = window.engram\nlabel(`Open ${hiddenByEngram} Engram`)\n'
  expect(oldNameHits('a.ts', code).map(hit => [hit.line, hit.token])).toEqual([[3, 'Engram']])
  const tsx = 'export const A = () => <div title="Engram app">Hello Engram<b>{engramMenu}</b></div>\n'
  expect(oldNameHits('a.tsx', tsx).map(hit => hit.token)).toEqual(['Engram', 'Engram'])
  expect(oldNameHits('a.ts', "const re = /\\[engram\\] timed out/\nconst ENGRAM = process.env['ENGRAM_VAULT']\n").map(hit => hit.token)).toEqual(['engram', 'ENGRAM_VAULT'])
  expect(oldNameHits('a.swift', 'let engramState = 1\nthrow Failure("Allow Engram in Settings")\n').map(hit => hit.token)).toEqual(['Engram'])
  expect(oldNameHits('a.cs', 'var EngramName = "engram-mcp";\n').map(hit => hit.token)).toEqual(['engram-mcp'])
  expect(oldNameHits('a.yml', '# Engram comment\nproductName: Engram\nappId: dev.engram.app\n').map(hit => [hit.line, hit.token])).toEqual([[2, 'Engram'], [3, 'dev.engram.app']])
  expect(oldNameHits('a.ts', 'const ok = `Openus ${engram}`\n')).toEqual([])
  expect(() => oldNameHits('a.rb', 'x')).toThrow('no reader')
})

it('allows an old-name token only where the allowlist names it, and every entry still matches something', () => {
  const allow = JSON.parse(readFileSync(new URL('old-product-name-allowlist.json', import.meta.url), 'utf8')) as Entry[]
  for (const entry of allow) expect(entry.reason.trim().length, `${entry.path} ${entry.token} has a reason`).toBeGreaterThan(10)
  const hits = SHIPPED.flatMap(shipped).filter(path => !SKIPPED.has(extname(path))).flatMap(path => oldNameHits(path, readFileSync(join(ROOT, path), 'utf8')))
  expect(hits.filter(hit => !allow.some(entry => matches(entry, hit))).map(hit => `${hit.path}:${hit.line} ${hit.token}`)).toEqual([])
  expect(allow.filter(entry => !hits.some(hit => matches(entry, hit))).map(entry => `${entry.path} ${entry.token}`)).toEqual([])
})
