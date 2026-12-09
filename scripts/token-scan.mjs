import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { repoPath } from './repo-path.mjs'

const RENDERER = join('apps', 'desktop', 'src', 'renderer', 'src')
const TOKENS = join(RENDERER, 'tokens.css')
const FONTS = join(RENDERER, 'assets', 'fonts', 'fonts.css')
const COLOUR = /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl)a?\(|(?<![-\w])(?:black|white)(?![-\w(])/i
const PAINT = /\b(?:fill|stroke|color|background|backgroundColor|borderColor|stopColor)\s*[=:]\s*\{?\s*['"`](?!(?:none|currentColor|transparent|inherit)['"`]|var\()[a-z]+['"`]/i
const FAMILY = /font-family\s*:\s*(?!\s|var\(--(?:font|mono)\)|inherit)[^;}]+/i

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else out.push(full)
  }
  return out
}

const names = (text) => new Set([...text.matchAll(/(?:^|[;{\s])(--[\w-]+)\s*:/g)].map(match => match[1]))

export function themeTokens(tokens) {
  const block = (head) => {
    const start = tokens.indexOf(`${head} {`)
    return start < 0 ? '' : tokens.slice(start, tokens.indexOf('\n}', start))
  }
  const light = names(block("[data-theme='light']")), dark = names(block("[data-theme='dark']"))
  const shared = names(block(':root'))
  const oneSided = [...light].filter(name => !dark.has(name)).concat([...dark].filter(name => !light.has(name)))
  return { defined: new Set([...shared, ...[...light].filter(name => dark.has(name))]), oneSided }
}

export function scanSheet(file, text, defined, local) {
  const hits = []
  text.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').forEach((line, index) => {
    const where = `${file}:${index + 1}`
    const bare = line.replace(/url\([^)]*\)/g, '')
    if (COLOUR.test(bare)) hits.push(`${where} colour literal: ${line.trim().slice(0, 90)}`)
    if (FAMILY.test(bare)) hits.push(`${where} font-family outside the token file`)
    for (const use of bare.matchAll(/var\((--[\w-]+)/g)) if (!defined.has(use[1]) && !local.has(use[1])) hits.push(`${where} ${use[1]} is not a token of both themes`)
  })
  return hits
}

export function scanCode(file, text) {
  return text.split('\n').flatMap((line, index) => COLOUR.test(line.replace(/&#x?[0-9a-f]+;/gi, '')) || PAINT.test(line) ? [`${file}:${index + 1} colour literal: ${line.trim().slice(0, 90)}`] : [])
}

export function scan(root = process.cwd()) {
  const files = walk(join(root, RENDERER))
  const tokens = readFileSync(join(root, TOKENS), 'utf8')
  const { defined, oneSided } = themeTokens(tokens)
  const skipped = [TOKENS, FONTS].map(file => repoPath('', file))
  const sheets = files.filter(file => file.endsWith('.css') && !skipped.includes(repoPath(root, file)))
  const local = new Set()
  for (const file of sheets) for (const name of names(readFileSync(file, 'utf8'))) local.add(name)
  for (const file of files.filter(file => /\.tsx?$/.test(file))) for (const match of readFileSync(file, 'utf8').matchAll(/['"`](--[\w-]+)['"`]/g)) local.add(match[1])
  const code = [...files.filter(file => /\.tsx?$/.test(file)), ...walk(join(root, RENDERER, '..')).filter(file => file.endsWith('.html'))]
  return [
    ...oneSided.map(name => `${skipped[0]} ${name} is defined for one theme only`),
    ...sheets.flatMap(file => scanSheet(repoPath(root, file), readFileSync(file, 'utf8'), defined, local)),
    ...code.flatMap(file => scanCode(repoPath(root, file), readFileSync(file, 'utf8'))),
  ]
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const hits = scan()
  for (const hit of hits) console.error(hit)
  if (hits.length) process.exit(1)
  console.log('token-scan: clean')
}
