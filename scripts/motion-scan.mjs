import { readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { repoPath } from './repo-path.mjs'

const RENDERER = join('apps', 'desktop', 'src', 'renderer')
const TOKENS = 'tokens.css', SHARED = 'motion.css'
const MOTION = '(?:animation|transition)(?:-[a-z-]+)?'
const DECLARATION = new RegExp(`(?<![\\w-])(${MOTION})\\s*:\\s*([^;{}]+)`, 'g')
const RAW = /(?<![\w-])(?:\d*\.)?\d+m?s\b|\b(?:cubic-bezier|steps|linear)\(|(?<![\w-])(?:ease(?:-in|-out|-in-out)?|linear|step-start|step-end)(?![\w-])/
const INLINE = /\b(?:animation|transition)[A-Za-z]*['"]?\s*[:=]\s*(['"`])(.*?)\1/g
const SCRIPTED = /\.animate\([^\n]*\b(?:duration\s*:\s*[\d.]|easing\s*:\s*['"`])/
const WORDS = new Set(['none', 'infinite', 'both', 'forwards', 'backwards', 'reverse', 'alternate', 'alternate-reverse', 'normal', 'running', 'paused', 'initial', 'inherit', 'unset', 'important'])
const REDUCED = /@media[^{]*prefers-reduced-motion\s*:\s*reduce[^{]*\{/g
const HELPER = 'lib/motion.ts'
const SIZED = /(?<![\w-])(?:(?:min-|max-)?(?:height|width)|block-size|inline-size)(?![\w-])/
const LAYERED = /(?<![\w-])(?:opacity|transform|translate|scale|rotate)(?![\w-])/
const LAID = /(?<![\w-])(?:(?:min-|max-)?(?:height|width|block-size|inline-size)|(?:margin|padding|inset|flex|grid)(?:-[a-z-]+)?|top|right|bottom|left|(?:row-|column-)?gap|font-size|line-height|border(?:-[a-z]+)*-width)\s*:/
const RELAID = 'changes a size or a place in the layout, so the page is laid out again on every frame: set the final layout at once and move with transform and opacity'
const SPLIT = 'changes its size and fades or moves on one element, so its content is redrawn every frame and can show blank: keep the size on the box and put the fade or move on a fixed-size child'

const THREAD = 'components/BotMessages.tsx'
const MARKED = /\.arrived(?![\w-])|\[data-motion\b/
const CHILDREN = new RegExp(`<${basename(THREAD, '.tsx')}\\b[\\s\\S]*?</${basename(THREAD, '.tsx')}>`, 'g')
const BARE = 'is drawn between the thread\'s tags, outside every arrival, so it appears with no entrance when it is added to an open room: hand it to the thread through a prop the thread marks'
const ONCE = 'runs once whenever the element is drawn, so opening a room replays it on what was already there: put it under .arrived or a [data-motion] mark that the code sets when the thing happens'

const bare = (text) => text.replace(/\/\*[\s\S]*?\*\//g, match => match.replace(/[^\n]/g, ' '))
const lineAt = (text, index) => text.slice(0, index).split('\n').length
const tokenless = (value) => value.replace(/var\(--[\w-]+\)/g, ' ')

function block(text, from) {
  let depth = 1, at = from
  while (at < text.length && depth > 0) { depth += text[at] === '{' ? 1 : text[at] === '}' ? -1 : 0; at++ }
  return { from, to: at - 1 }
}

const blocks = (text) => [...text.matchAll(REDUCED)].map(match => block(text, match.index + match[0].length))
const both = (texts) => texts.some(text => SIZED.test(text)) && texts.some(text => LAYERED.test(text))

function drawn(file, text, shown) {
  return [...text.matchAll(/import\s+([^;'"]*?)\s+from\s+['"](\.[^'"]+)\.js['"]/g)]
    .filter(match => (match[1].match(/[A-Z]\w*/g) ?? []).some(name => new RegExp(`<${name}\\b`).test(shown)))
    .map(match => `${join(dirname(file), match[2]).split(sep).join('/')}.tsx`)
}

function threadWords(sources) {
  const byFile = new Map(sources.map(source => [source.file, source.text])), seen = new Set(), words = new Set()
  const visit = (file) => {
    if (seen.has(file) || !byFile.has(file)) return
    seen.add(file)
    const text = byFile.get(file)
    for (const word of text.match(/[a-z][\w-]*/gi) ?? []) words.add(word)
    drawn(file, text, text).forEach(visit)
  }
  for (const file of byFile.keys()) if (file.endsWith(THREAD)) visit(file)
  for (const [file, text] of byFile) for (const match of text.matchAll(CHILDREN)) drawn(file, text, match[0].slice(1)).forEach(visit)
  return words
}

function subject(selector) {
  const ends = []
  let depth = 0, from = 0
  for (let at = 0; at <= selector.length; at++) {
    const ch = selector[at] ?? ','
    if (ch === '(') depth++
    else if (ch === ')') depth--
    else if (depth === 0 && ch === ',') { ends.push(selector.slice(from, at)); from = at + 1 }
    else if (depth === 0 && /[\s>+~]/.test(ch)) from = at + 1
  }
  return ends.join(' ')
}

function selectorOf(text, index) {
  const open = text.lastIndexOf('{', index)
  return text.slice(Math.max(text.lastIndexOf('}', open), text.lastIndexOf('{', open - 1), text.lastIndexOf(';', open)) + 1, open).trim()
}

export function scanMotion(sheets, sources = []) {
  const hits = [], defined = new Map(), used = new Map(), thread = threadWords(sources), entering = new Set()
  for (const sheet of sheets) {
    const text = bare(sheet.text)
    for (const match of text.matchAll(/@keyframes\s+([\w-]+)\s*\{/g)) {
      defined.set(match[1], [...defined.get(match[1]) ?? [], sheet.file])
      const body = block(text, match.index + match[0].length)
      if (LAID.test(text.slice(body.from, body.to))) hits.push(`${sheet.file}:${lineAt(text, match.index)} @keyframes ${match[1]} ${RELAID}`)
    }
  }
  for (const sheet of sheets) {
    const name = basename(sheet.file), text = bare(sheet.text), reduced = blocks(text)
    for (const match of text.matchAll(DECLARATION)) {
      const where = `${sheet.file}:${lineAt(text, match.index)}`, value = tokenless(match[2])
      if (name !== TOKENS && RAW.test(value)) hits.push(`${where} raw duration or easing in ${match[1]}: use var(--motion*) and var(--ease*)`)
      if (name !== SHARED && reduced.some(block => match.index > block.from && match.index < block.to)) hits.push(`${where} ${match[1]} inside a reduced-motion block: the global rule in ${SHARED} owns that`)
      const names = match[1] === 'animation' || match[1] === 'animation-name' ? value.split(/[\s,!]+/).filter(word => /^[a-z_][\w-]*$/i.test(word) && !WORDS.has(word)) : []
      for (const word of names) used.set(word, [...used.get(word) ?? [], where])
      const selector = selectorOf(text, match.index)
      if (match[1] === 'animation' && names.length) for (const cls of selector.split('.arrived').slice(1).join(' ').match(/\.[a-z][\w-]*/gi) ?? []) entering.add(cls.slice(1))
      if (match[1] === 'animation' && names.length && !/(?<![\w-])infinite(?![\w-])/.test(value) && !MARKED.test(selector) && (subject(selector).match(/\.[a-z][\w-]*/gi) ?? []).some(cls => thread.has(cls.slice(1)))) hits.push(`${where} animation on ${selector} ${ONCE}`)
      if (match[1].startsWith('transition') && both(value.split(','))) hits.push(`${where} ${match[1]} ${SPLIT}`)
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
  for (const source of sources) for (const match of source.text.matchAll(CHILDREN)) for (const cls of entering) {
    const at = match[0].search(new RegExp(`(?<![\\w-])${cls}(?![\\w-])`))
    if (at >= 0) hits.push(`${source.file}:${lineAt(source.text, match.index + at)} .${cls} ${BARE}`)
  }
  const times = new Set()
  const tokenSheet = sheets.find(sheet => basename(sheet.file) === TOKENS)
  if (tokenSheet) for (const match of tokenSheet.text.matchAll(/(--motion[\w-]*):\s*(\d*\.?\d+)(ms|s)\b/g)) times.add(parseFloat(match[2]) * (match[3] === 's' ? 1000 : 1))
  const named = new Map()
  for (const source of sources) for (const match of source.text.matchAll(/\bconst\s+([A-Z][A-Z0-9_]*MS)\s*=\s*(\d+(?:\.\d+)?)\b/g)) named.set(`${source.file}:${match[1]}`, Number(match[2]))
  for (const source of sources) source.text.split('\n').forEach((line, index) => {
    const where = `${source.file}:${index + 1}`
    for (const match of line.matchAll(INLINE)) if (RAW.test(tokenless(match[2]))) hits.push(`${where} raw duration or easing in an inline style: use var(--motion*) and var(--ease*)`)
    if (SCRIPTED.test(line)) hits.push(`${where} scripted animation with its own duration or easing: use a class from ${SHARED}`)
    if (/prefers-reduced-motion/.test(line) && !/@media/.test(line) && !source.file.endsWith(HELPER)) hits.push(`${where} a script reads reduced motion itself: take the wait from motionMs in ${HELPER}, which reads the token and is zero under reduced motion`)
    for (const match of line.matchAll(/\bconst\s+((?:[A-Z][A-Z0-9_]*)?(?:FOLD|EXIT|EASE|SCROLL|GLIDE|FADE|RISE|MOTION)_MS)\s*=\s*(\d+(?:\.\d+)?)\b/g)) if (times.has(Number(match[2]))) hits.push(`${where} ${match[1]} repeats a motion token (${match[2]}ms): read it with motionMs in ${HELPER}`)
    for (const match of line.matchAll(/setTimeout\s*\([^;\n]*,\s*(\d+(?:\.\d+)?|(?:[A-Z][A-Z0-9_]*)?(?:FOLD|EXIT|EASE|SCROLL|GLIDE|FADE|RISE|MOTION)_MS)\s*\)/g)) {
      const wait = /^\d/.test(match[1]) ? Number(match[1]) : named.get(`${source.file}:${match[1]}`)
      if (wait !== undefined && times.has(wait)) hits.push(`${where} scripted wait repeats a motion token (${wait}ms): read it with motionMs in ${HELPER}`)
    }
    const glide = line.match(/\(\s*now\s*-\s*started\s*\)\s*\/\s*(\d+(?:\.\d+)?)\b/)
    if (glide) hits.push(`${where} scripted scroll repeats a duration (${glide[1]}ms): read it with motionMs in ${HELPER}`)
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

export function motionFiles(root) {
  const files = walk(join(root, RENDERER)).filter(file => !file.includes(join('assets', 'fonts')))
  const read = (file) => ({ file: repoPath(root, file), text: readFileSync(file, 'utf8') })
  return { sheets: files.filter(file => /\.(?:css|html)$/.test(file)).map(read), sources: files.filter(file => /\.(?:tsx?|html)$/.test(file)).map(read) }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { sheets, sources } = motionFiles(fileURLToPath(new URL('..', import.meta.url)))
  const hits = scanMotion(sheets, sources)
  if (hits.length) {
    console.error(`motion-scan: ${hits.length} problem(s)\n${hits.join('\n')}`)
    process.exit(1)
  }
  console.log('motion-scan: ok')
}
