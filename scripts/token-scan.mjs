import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { repoPath } from './repo-path.mjs'

const RENDERER = join('apps', 'desktop', 'src', 'renderer', 'src')
const TOKENS = join(RENDERER, 'tokens.css')
const FONTS = join(RENDERER, 'assets', 'fonts', 'fonts.css')
const NAMED = 'aliceblue|antiquewhite|aqua|aquamarine|azure|beige|bisque|black|blanchedalmond|blue|blueviolet|brown|burlywood|cadetblue|chartreuse|chocolate|coral|cornflowerblue|cornsilk|crimson|cyan|dark(?:blue|cyan|goldenrod|gr[ae]y|green|khaki|magenta|olivegreen|orange|orchid|red|salmon|seagreen|slateblue|slategr[ae]y|turquoise|violet)|deeppink|deepskyblue|dimgr[ae]y|dodgerblue|firebrick|floralwhite|forestgreen|fuchsia|gainsboro|ghostwhite|gold|goldenrod|gr[ae]y|green|greenyellow|honeydew|hotpink|indianred|indigo|ivory|khaki|lavender|lavenderblush|lawngreen|lemonchiffon|light(?:blue|coral|cyan|goldenrodyellow|gr[ae]y|green|pink|salmon|seagreen|skyblue|slategr[ae]y|steelblue|yellow)|lime|limegreen|linen|magenta|maroon|medium(?:aquamarine|blue|orchid|purple|seagreen|slateblue|springgreen|turquoise|violetred)|midnightblue|mintcream|mistyrose|moccasin|navajowhite|navy|oldlace|olive|olivedrab|orange|orangered|orchid|pale(?:goldenrod|green|turquoise|violetred)|papayawhip|peachpuff|peru|pink|plum|powderblue|purple|rebeccapurple|red|rosybrown|royalblue|saddlebrown|salmon|sandybrown|seagreen|seashell|sienna|silver|skyblue|slateblue|slategr[ae]y|snow|springgreen|steelblue|tan|teal|thistle|tomato|turquoise|violet|wheat|white|whitesmoke|yellow|yellowgreen'
const COLOUR_CALL = String.raw`\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(`
const COLOUR = new RegExp(String.raw`#[0-9a-f]{3,8}\b|${COLOUR_CALL}|(?<![-\w])(?:black|white)(?![-\w(])`, 'i')
const COLOUR_VALUE = new RegExp(String.raw`#[0-9a-f]{3,8}\b|${COLOUR_CALL}|(?<![-\w])(?:${NAMED})(?![-\w(])`, 'i')
const PAINT = new RegExp(String.raw`(?:\b(?:fill|stroke|background)|color)['"\x60]?\s*[=:,]\s*\{?\s*['"\x60](?!(?:none|currentColor|transparent|inherit)['"\x60]|var\()[a-z]+['"\x60]|(?:\b(?:fill|stroke|background)|color)\b[^;]*['"\x60](?:${NAMED})['"\x60]|(?:\b(?:fill|stroke|background)|color)\s*:\s*(?:${NAMED})\b`, 'i')
const TINTING = /\b(?:brightness|contrast|saturate|hue-rotate|invert|sepia|grayscale)\(/i
const NATIVE = new RegExp(String.raw`#[0-9a-f]{3,8}\b|${COLOUR_CALL}[^)]*\)|(?<=color['"\x60]?\s*[:=(]\s*['"\x60])(?:${NAMED})(?=['"\x60])`, 'gi')
const MAIN = join('apps', 'desktop', 'src', 'main')
const PAGE_CONTENT = ['masked-frame.ts', 'page-mask.ts', 'render-file.ts']
const FAMILY = /^(?:inherit|var\(\s*--(?:font|mono)\s*\))$/i

export const NEUTRAL = ['--bg-window', '--bg-sidebar', '--bg-raised', '--fill-card']
export const TINTS = ['--fill-control', '--fill-hover', '--fill-selected']
const ACCENT_FILLS = ['--accent', '--accent-strong', '--badge']
const GLYPH_ONLY = ['--control-tint', '--vendor-warm']
const ACCENT = [...ACCENT_FILLS, '--accent-text', '--control-tint', '--control-glow', '--control-pill-mark', '--control-pill-resume']
export const ACCENT_HOSTS = ['::selection', 'button.primary', '.chat-send-btn', '.quick-send', '.bubble-msg.user', '.bot-work-line.you', '.list-badge', '.list-pill.tint', ".friend-step[data-state='now'] > .friend-step-n", '.answer-check[data-checked]', '.connect-banner-btn', '.vault-failed-actions button', '.errand-wall-done', '.control-pill-mark::after', '.control-pill-resume']
export const SURFACES = [...NEUTRAL, ...TINTS, '--line', '--line-strong', '--scrim', '--avatar-bg', '--swatch-light', '--swatch-light-bar', '--swatch-light-line', '--swatch-dark', '--swatch-dark-bar', '--swatch-mid', '--control-pill']
const MAX_CHROMA = 8
export const TEXT_ON = {
  ...Object.fromEntries(['--text', '--text-2', '--text-3', '--accent-text', '--danger-text', '--warn'].map(text => [text, [...NEUTRAL, ...TINTS]])),
  '--ok': [...NEUTRAL, ...TINTS, '--ok-fill'],
  '--on-accent': ACCENT_FILLS,
  '--accent': ['--on-accent'],
  '--bg-window': ['--text', '--danger-text'],
  '--bg-raised': ['--text'],
  '--control-pill-text': ['--control-pill'],
  '--control-pill-dim': ['--control-pill'],
  '--paper': ['--control-pill'],
  '--control-pill': ['--control-pill-resume'],
  '--avatar-ink': ['--avatar-bg'],
  ...Object.fromEntries([0, 1, 2, 3, 4, 5, 6, 7].map(hue => [`--avatar-ink-${hue}`, [`--avatar-${hue}`]])),
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else out.push(full)
  }
  return out
}

const TOKEN = /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|url\([^"')]*\)|\/\*[\s\S]*?(?:\*\/|$)|[{};]|\n|[\s\S]/gi

export function rulesOf(text) {
  const rules = [], open = []
  let words = '', line = 1, from = 1
  const declare = () => {
    const [, name, value] = /^\s*([\w-]+)\s*:([\s\S]*)$/.exec(words) ?? []
    if (name && open.length) open.at(-1).declarations.push({ name: name.startsWith('--') ? name : name.toLowerCase(), value: value.replace(/!\s*important\s*$/i, '').trim().replace(/\s+/g, ' '), line: from })
    words = ''
  }
  for (const [part] of text.matchAll(TOKEN)) {
    if (part === '{') {
      const rule = { head: words.trim().replace(/\s+/g, ' '), declarations: [] }
      rules.push(rule)
      open.push(rule)
      words = ''
    } else if (part === ';') declare()
    else if (part === '}') { declare(); open.pop() }
    else {
      if (!words.trim()) from = line
      words += part.startsWith('/*') ? ' ' : part
    }
    line += part.split('\n').length - 1
  }
  return rules
}

const declared = (text) => rulesOf(text).flatMap(rule => rule.declarations)
const last = (declarations, ...wanted) => declarations.findLast(({ name }) => wanted.includes(name))?.value
const names = (text) => new Set(declared(text).map(({ name }) => name).filter(name => name.startsWith('--')))
const reads = (value) => [...value.matchAll(/var\(\s*(--[\w-]+)/gi)].map(match => match[1])
const block = (tokens, head) => rulesOf(tokens).filter(rule => rule.head.replaceAll('"', "'") === head).flatMap(rule => rule.declarations)
const selectors = (head) => head.split(/,(?![^(]*\))/).map(one => one.trim())

export function themeTokens(tokens) {
  const own = (head) => new Set(block(tokens, head).map(({ name }) => name).filter(name => name.startsWith('--')))
  const light = own("[data-theme='light']"), dark = own("[data-theme='dark']")
  const oneSided = [...light].filter(name => !dark.has(name)).concat([...dark].filter(name => !light.has(name)))
  return { defined: new Set([...own(':root'), ...[...light].filter(name => dark.has(name))]), oneSided }
}

export function scanSheet(file, text, defined, local) {
  return declared(text).flatMap(({ name, value, line }) => {
    const where = `${file}:${line}`
    const bare = value.replace(/url\([^)]*\)/gi, '').replace(/"[^"]*"|'[^']*'/g, '')
    return [
      ...(COLOUR_VALUE.test(bare) ? [`${where} colour literal: ${name}: ${value.slice(0, 90)}`] : []),
      ...(/^(?:-webkit-)?filter$/.test(name) && TINTING.test(bare) ? [`${where} colour changed by a filter instead of a token`] : []),
      ...(name === 'font-family' && !FAMILY.test(value) ? [`${where} font-family outside the token file`] : []),
      ...reads(bare).filter(use => !defined.has(use) && !local.has(use)).map(use => `${where} ${use} is not a token of both themes`),
    ]
  })
}

export function scanPairs(sheets) {
  const token = (value) => /^var\(\s*(--[\w-]+)/i.exec(value ?? '')?.[1]
  const rules = sheets.flatMap(({ file, text }) => rulesOf(text).map(({ head, declarations }) => ({ file, head, fill: token(last(declarations, 'background', 'background-color')), text: token(last(declarations, 'color')) })))
  const hosts = rules.filter(rule => ACCENT_FILLS.includes(rule.fill)).flatMap(rule => selectors(rule.head).map(head => ({ head, fill: rule.fill })))
  return rules.filter(rule => rule.text && !GLYPH_ONLY.includes(rule.text)).flatMap((rule) => {
    const where = `${rule.file} ${rule.head}:`
    const on = TEXT_ON[rule.text]
    if (!on) return [`${where} ${rule.text} is not a text colour with a checked surface`]
    const under = rule.fill ? [rule.fill] : hosts.filter(host => selectors(rule.head).some(head => head !== host.head && head.startsWith(host.head) && /[\s:.[>~+]/.test(head[host.head.length]))).map(host => host.fill)
    return under.filter(fill => !on.includes(fill)).map(fill => `${where} ${rule.text} on ${fill} is not a checked pair`)
  })
}

export function scanAccentFills(sheets) {
  const hosted = (head) => ACCENT_HOSTS.some(host => head.startsWith(host) && /^(?::[\w-]+(?:\([^)]*\))?)*$/.test(head.slice(host.length)))
  return sheets.flatMap(({ file, text }) => rulesOf(text).flatMap(({ head, declarations }) => {
    const fills = declarations.filter(({ name }) => /^background(?:-color|-image)?$/.test(name)).flatMap(({ value }) => reads(value)).filter(name => ACCENT.includes(name))
    if (!fills.length) return []
    return selectors(head).filter(one => !hosted(one)).map(one => `${file} ${one}: ${fills[0]} fills a surface; the accent only marks a small control (token-scan ACCENT_HOSTS)`)
  }))
}

export function scanSurfaceTones(tokens) {
  const rgb = (text) => { const hex = /^#([0-9a-f]{6})$/i.exec(text); if (hex) return [0, 2, 4].map(at => parseInt(hex[1].slice(at, at + 2), 16)); const fn = /^rgba?\((\d+), (\d+), (\d+)/.exec(text); return fn ? fn.slice(1, 4).map(Number) : null }
  const root = block(tokens, ':root')
  return ["[data-theme='light']", "[data-theme='dark']"].flatMap(theme => SURFACES.flatMap(name => {
    const raw = last(block(tokens, theme), name) ?? last(root, name)
    const channels = raw && rgb(raw)
    if (!channels) return [`${theme} ${name} is not a plain colour the scan can read`]
    const chroma = Math.max(...channels) - Math.min(...channels)
    return chroma > MAX_CHROMA ? [`${theme} ${name} ${raw} is tinted (chroma ${chroma}); surfaces stay neutral and colour comes only from the accent`] : []
  }))
}

const SCALE_SIZE = /^(?:inherit|var\(\s*--fs-[\w-]+\s*\)|[\d.]+cq[hw])$/i
const SCALE_FONT = /^(?:inherit|var\(\s*--t-[\w-]+\s*\))$/i
const SCALE_NAME = /^--(?:fs|t)-/
const LEAST_LEADING = 1.5
const SMALL_TEXT = 14
const ROOT_SIZE = 16
const LEADING_UNITS = { '': () => 1, em: () => 1, '%': () => 1 / 100, px: px => 1 / px, rem: px => ROOT_SIZE / px, pt: px => 4 / 3 / px }

function leadingRatio(leading, px) {
  if (leading === 'normal') return 1.2
  const [, amount, unit] = /^\+?(\d*\.?\d+)([a-z%]*)$/.exec(leading) ?? []
  return Number(amount) === 0 ? 0 : Number(amount) * LEADING_UNITS[unit]?.(px)
}

export function scanType(sheets, tokens) {
  const root = declared(tokens)
  const sizes = Object.fromEntries(root.filter(({ name }) => name.startsWith('--fs-')).map(({ name, value }) => [name, parseFloat(value)]))
  const steps = Object.fromEntries(root.flatMap(({ name, value }) => { const step = /\b([\d.]+)px\/([\d.]+px)/.exec(value); return name.startsWith('--t-') && step ? [[name, { px: Number(step[1]), leading: step[2] }]] : [] }))
  return sheets.flatMap(({ file, text }) => rulesOf(text).flatMap(({ head, declarations }) => {
    const hits = []
    let px, leading, judged = false
    for (const { name, value } of declarations) {
      if (SCALE_NAME.test(name)) hits.push(`${name} is a step of the type scale set outside the token file`)
      if (name === 'font-size') {
        if (!SCALE_SIZE.test(value)) hits.push(`font-size ${value} is not a step of the type scale`)
        const size = sizes[reads(value)[0]]
        if (leading && size !== px) judged = true
        px = size
      }
      if (name === 'font') {
        if (!SCALE_FONT.test(value)) hits.push(`font ${value} is not a step of the type scale`)
        ;({ px, leading } = steps[reads(value)[0]] ?? {})
        judged = false
      }
      if (name === 'line-height') { leading = value.toLowerCase(); judged = true }
    }
    if (judged && !/^(?:inherit|unset)$/.test(leading) && !(px > SMALL_TEXT)) {
      const ratio = leadingRatio(leading, px)
      if (Number.isNaN(ratio)) hits.push(`line-height ${leading} cannot be judged; write it as a ratio, or set the text size in the same rule`)
      else if (ratio < LEAST_LEADING && !(ratio === 0 && px === undefined)) hits.push(`line-height ${leading} is under ${LEAST_LEADING}`)
    }
    return hits.map(hit => `${file} ${head}: ${hit}`)
  }))
}

export function scanUnused(tokens, sheets, scripts) {
  const used = new Set([
    ...[tokens, ...sheets].flatMap(text => declared(text).flatMap(({ value }) => reads(value))),
    ...scripts.flatMap(text => [...reads(text), ...[...text.matchAll(/(?<!setProperty\(\s*)(['"`])(--[\w-]+)\1(?!\s*\]?\s*:)/g)].map(match => match[2])]),
  ])
  return [...names(tokens)].filter(name => !used.has(name)).map(name => `${name} is defined but never used`)
}

const CODE_TYPE = /(?<![\w-])(?:fontSize|lineHeight|fontFamily|font-size|line-height|font-family)(?![\w-])|--(?:fs|t)-|\.font\b|(['"`])font\1|(?<![-\w.])font\s*[=:]|[{,]\s*font\s*[,}]/i

export function scanCodeType(file, text) {
  return text.split('\n').flatMap((line, index) => CODE_TYPE.test(line) ? [`${file}:${index + 1} type set in code instead of a stylesheet: ${line.trim().slice(0, 90)}`] : [])
}

export function scanCode(file, text) {
  return text.split('\n').flatMap((line, index) => COLOUR.test(line.replace(/&#x?[0-9a-f]+;/gi, '')) || PAINT.test(line) ? [`${file}:${index + 1} colour literal: ${line.trim().slice(0, 90)}`] : [])
}

export function scanNative(file, text, tokens) {
  const palette = new Set(declared(tokens).flatMap(({ value }) => value.match(/#[0-9a-f]{3,8}\b/gi) ?? []).map(value => value.toLowerCase()))
  return text.split('\n').flatMap((line, index) => [...line.matchAll(NATIVE)].filter(match => !palette.has(match[0].toLowerCase()) && !/^#(?:[0-9a-f]{3}0|[0-9a-f]{6}00)$/i.test(match[0])).map(match => `${file}:${index + 1} window colour ${match[0]} is not a value of the token file`))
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
  const styles = sheets.map(file => ({ file: repoPath(root, file), text: readFileSync(file, 'utf8') }))
  const scripts = files.filter(file => /\.tsx?$/.test(file)).map(file => ({ file: repoPath(root, file), text: readFileSync(file, 'utf8') }))
  return [
    ...scanType(styles, tokens),
    ...scanUnused(tokens, styles.map(({ text }) => text), scripts.map(({ text }) => text)),
    ...scripts.flatMap(({ file, text }) => scanCodeType(file, text)),
    ...oneSided.map(name => `${skipped[0]} ${name} is defined for one theme only`),
    ...sheets.flatMap(file => scanSheet(repoPath(root, file), readFileSync(file, 'utf8'), defined, local)),
    ...scanPairs(styles),
    ...scanAccentFills(styles),
    ...scanSurfaceTones(tokens),
    ...code.flatMap(file => scanCode(repoPath(root, file), readFileSync(file, 'utf8'))),
    ...walk(join(root, MAIN)).filter(file => file.endsWith('.ts') && !PAGE_CONTENT.some(name => file.endsWith(name))).flatMap(file => scanNative(repoPath(root, file), readFileSync(file, 'utf8'), tokens)),
  ]
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const hits = scan()
  for (const hit of hits) console.error(hit)
  if (hits.length) process.exit(1)
  console.log('token-scan: clean')
}
