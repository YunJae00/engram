import { readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { repoPath } from './repo-path.mjs'

const RENDERER = join('apps', 'desktop', 'src', 'renderer', 'src')
const TOKENS = 'tokens.css', SHARED = 'motion.css'
const MOTION = '(?:animation|transition)(?:-[a-z-]+)?'
const DECLARATION = new RegExp(`(?<![\\w-])(${MOTION})\\s*:\\s*([^;{}]+)`, 'g')
const RAW = /(?<![\w-])(?:\d*\.)?\d+m?s\b|\b(?:cubic-bezier|steps|linear)\(|(?<![\w-])(?:ease(?:-in|-out|-in-out)?|linear|step-start|step-end)(?![\w-])/
const INLINE = /\b(?:animation|transition)[A-Za-z]*['"]?\s*[:=]\s*(['"`])(.*?)\1/g
const SCRIPTED = /\.animate\([^\n]*\b(?:duration\s*:\s*[\d.]|easing\s*:\s*['"`])/
const WORDS = new Set(['none', 'infinite', 'both', 'forwards', 'backwards', 'reverse', 'alternate', 'alternate-reverse', 'normal', 'running', 'paused', 'initial', 'inherit', 'unset', 'important'])
const REDUCED = /@media[^{]*prefers-reduced-motion\s*:\s*reduce[^{]*\{/g

const bare = (text) => text.replace(/\/\*[\s\S]*?\*\//g, match => match.replace(/[^\n]/g, ' '))
const lineAt = (text, index) => text.slice(0, index).split('\n').length
const tokenless = (value) => value.replace(/var\(--[\w-]+\)/g, ' ')

function blocks(text) {
  return [...text.matchAll(REDUCED)].map((match) => {
    let depth = 1, at = match.index + match[0].length
    const from = at
    while (at < text.length && depth > 0) { depth += text[at] === '{' ? 1 : text[at] === '}' ? -1 : 0; at++ }
    return { from, to: at - 1 }
  })
}

export function scanMotion(sheets, sources = []) {
  const hits = [], defined = new Map(), used = new Map()
  for (const sheet of sheets) {
    const name = basename(sheet.file), text = bare(sheet.text), reduced = blocks(text)
    for (const match of text.matchAll(/@keyframes\s+([\w-]+)/g)) defined.set(match[1], [...defined.get(match[1]) ?? [], sheet.file])
    for (const match of text.matchAll(DECLARATION)) {
      const where = `${sheet.file}:${lineAt(text, match.index)}`, value = tokenless(match[2])
      if (name !== TOKENS && RAW.test(value)) hits.push(`${where} raw duration or easing in ${match[1]}: use var(--motion*) and var(--ease*)`)
      if (name !== SHARED && reduced.some(block => match.index > block.from && match.index < block.to)) hits.push(`${where} ${match[1]} inside a reduced-motion block: the global rule in ${SHARED} owns that`)
      if (match[1] === 'animation' || match[1] === 'animation-name') for (const word of value.split(/[\s,!]+/)) if (/^[a-z_][\w-]*$/i.test(word) && !WORDS.has(word)) used.set(word, [...used.get(word) ?? [], where])
    }
  }
  for (const [name, files] of defined) {
    if (files.length > 1) hits.push(`@keyframes ${name} is defined ${files.length} times: ${files.join(', ')}`)
    const users = used.get(name) ?? []
    if (!users.length) hits.push(`@keyframes ${name} in ${files[0]} is used by no animation`)
    else if (basename(files[0]) !== SHARED && users.some(where => !where.startsWith(`${files[0]}:`))) hits.push(`@keyframes ${name} is used outside ${files[0]}: move it to ${SHARED}`)
  }
  for (const [name, users] of used) if (!defined.has(name)) hits.push(`${users[0]} animation ${name} has no @keyframes`)
  const shared = sheets.find(sheet => basename(sheet.file) === SHARED)
  const text = shared ? bare(shared.text) : ''
  const global = blocks(text).map(block => text.slice(block.from, block.to)).some(body => /(?:^|[\s,])\*\s*[,{]/.test(body) && /animation\s*:\s*none\s*!important/.test(body) && /transition\s*:\s*none\s*!important/.test(body))
  if (!global) hits.push(`${SHARED} has no global reduced-motion rule (* { animation: none !important; transition: none !important })`)
  for (const source of sources) source.text.split('\n').forEach((line, index) => {
    const where = `${source.file}:${index + 1}`
    for (const match of line.matchAll(INLINE)) if (RAW.test(tokenless(match[2]))) hits.push(`${where} raw duration or easing in an inline style: use var(--motion*) and var(--ease*)`)
    if (SCRIPTED.test(line)) hits.push(`${where} scripted animation with its own duration or easing: use a class from ${SHARED}`)
  })
  return hits
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else out.push(full)
  }
  return out
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(fileURLToPath(new URL('..', import.meta.url)))
  const files = walk(join(root, RENDERER)).filter(file => !file.includes(join('assets', 'fonts')))
  const read = (file) => ({ file: repoPath(root, file), text: readFileSync(file, 'utf8') })
  const hits = scanMotion(files.filter(file => file.endsWith('.css')).map(read), files.filter(file => /\.tsx?$/.test(file)).map(read))
  if (hits.length) {
    console.error(`motion-scan: ${hits.length} problem(s)\n${hits.join('\n')}`)
    process.exit(1)
  }
  console.log('motion-scan: ok')
}
