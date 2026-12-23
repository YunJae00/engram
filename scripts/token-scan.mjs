import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { repoPath } from './repo-path.mjs'

const RENDERER = join('apps', 'desktop', 'src', 'renderer', 'src')
const TOKENS = join(RENDERER, 'tokens.css')
const FONTS = join(RENDERER, 'assets', 'fonts', 'fonts.css')
const COLOUR = /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl)a?\(|(?<![-\w])(?:black|white)(?![-\w(])/i
const PAINT = /\b(?:fill|stroke|color|background|backgroundColor|borderColor|stopColor)\s*[=:]\s*\{?\s*['"`](?!(?:none|currentColor|transparent|inherit)['"`]|var\()[a-z]+['"`]/i
const TINTING = /(?<![-\w])filter\s*:[^;}]*\b(?:brightness|contrast|saturate|hue-rotate|invert|sepia|grayscale)\(/i
const MAIN = join('apps', 'desktop', 'src', 'main')
const PAGE_CONTENT = ['masked-frame.ts', 'page-mask.ts', 'render-file.ts']
const FAMILY = /font-family\s*:\s*(?!\s|var\(--(?:font|mono)\)|inherit)[^;}]+/i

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
    if (TINTING.test(bare)) hits.push(`${where} colour changed by a filter instead of a token`)
    if (FAMILY.test(bare)) hits.push(`${where} font-family outside the token file`)
    for (const use of bare.matchAll(/var\((--[\w-]+)/g)) if (!defined.has(use[1]) && !local.has(use[1])) hits.push(`${where} ${use[1]} is not a token of both themes`)
  })
  return hits
}

export function scanPairs(sheets) {
  const token = (body, property) => body.match(new RegExp(`(?:^|[;\\s])${property}:\\s*var\\((--[\\w-]+)\\)`))?.[1]
  const rules = sheets.flatMap(({ file, text }) => [...text.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, head, body]) => ({ file, head: head.trim().replace(/\s+/g, ' '), fill: token(body, 'background(?:-color)?'), text: token(body, 'color') })))
  const hosts = rules.filter(rule => ACCENT_FILLS.includes(rule.fill)).flatMap(rule => rule.head.split(',').map(head => ({ head: head.trim(), fill: rule.fill })))
  return rules.filter(rule => rule.text && !GLYPH_ONLY.includes(rule.text)).flatMap((rule) => {
    const where = `${rule.file} ${rule.head}:`
    const on = TEXT_ON[rule.text]
    if (!on) return [`${where} ${rule.text} is not a text colour with a checked surface`]
    const under = rule.fill ? [rule.fill] : hosts.filter(host => rule.head.split(',').some(head => head.trim() !== host.head && head.trim().startsWith(host.head) && /[\s:.[>~+]/.test(head.trim()[host.head.length]))).map(host => host.fill)
    return under.filter(fill => !on.includes(fill)).map(fill => `${where} ${rule.text} on ${fill} is not a checked pair`)
  })
}

export function scanAccentFills(sheets) {
  const hosted = (head) => ACCENT_HOSTS.some(host => head.startsWith(host) && /^(?::[\w-]+(?:\([^)]*\))?)*$/.test(head.slice(host.length)))
  return sheets.flatMap(({ file, text }) => [...text.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, head, body]) => {
    const fills = [...body.matchAll(/(?:^|[;\s])background(?:-color|-image)?\s*:([^;]*)/g)].flatMap(match => [...match[1].matchAll(/var\((--[\w-]+)/g)].map(use => use[1])).filter(name => ACCENT.includes(name))
    if (!fills.length) return []
    return head.trim().replace(/\s+/g, ' ').split(',').map(one => one.trim()).filter(one => !hosted(one)).map(one => `${file} ${one}: ${fills[0]} fills a surface; the accent only marks a small control (token-scan ACCENT_HOSTS)`)
  }))
}

export function scanSurfaceTones(tokens) {
  const block = (head) => { const start = tokens.indexOf(`${head} {`); return start < 0 ? '' : tokens.slice(start, tokens.indexOf('\n}', start)) }
  const value = (text, name) => text.match(new RegExp(`(?:^|[;\\s])${name}:\\s*([^;]+);`))?.[1]?.trim()
  const rgb = (text) => { const hex = /^#([0-9a-f]{6})$/i.exec(text); if (hex) return [0, 2, 4].map(at => parseInt(hex[1].slice(at, at + 2), 16)); const fn = /^rgba?\((\d+), (\d+), (\d+)/.exec(text); return fn ? fn.slice(1, 4).map(Number) : null }
  const root = block(':root')
  return ["[data-theme='light']", "[data-theme='dark']"].flatMap(theme => SURFACES.flatMap(name => {
    const raw = value(block(theme), name) ?? value(root, name)
    const channels = raw && rgb(raw)
    if (!channels) return [`${theme} ${name} is not a plain colour the scan can read`]
    const chroma = Math.max(...channels) - Math.min(...channels)
    return chroma > MAX_CHROMA ? [`${theme} ${name} ${raw} is tinted (chroma ${chroma}); surfaces stay neutral and colour comes only from the accent`] : []
  }))
}

const rulesOf = (text) => [...text.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, head, body]) => ({ head: head.trim().replace(/\s+/g, ' '), value: name => [...body.matchAll(new RegExp(`(?:^|[;\\s])${name}\\s*:\\s*([^;]+)`, 'g'))].at(-1)?.[1].trim() }))
const SCALE_SIZE = /^(?:inherit|var\(--fs-[\w-]+\)|[\d.]+cq[hw])$/
const SCALE_FONT = /^(?:inherit|var\(--t-[\w-]+\))$/
const LEAST_LEADING = 1.5
const SMALL_TEXT = 14

export function scanType(sheets, tokens) {
  const sizes = Object.fromEntries([...tokens.matchAll(/(--fs-[\w-]+):\s*([\d.]+)px;/g)].map(match => [match[1], Number(match[2])]))
  const steps = Object.fromEntries([...tokens.matchAll(/(--t-[\w-]+):\s*\d+ ([\d.]+)px\//g)].map(match => [match[1], Number(match[2])]))
  const named = (value, table) => table[/^var\((--[\w-]+)\)$/.exec(value ?? '')?.[1]]
  return sheets.flatMap(({ file, text }) => rulesOf(text).flatMap(({ head, value }) => {
    const size = value('font-size'), font = value('font'), leading = value('line-height')
    const px = named(size, sizes) ?? named(font, steps)
    const [, amount, unit] = /^([\d.]+)(px)?$/.exec(leading ?? '') ?? []
    const ratio = unit ? Number(amount) / px : Number(amount)
    return [
      ...(size && !SCALE_SIZE.test(size) ? [`${file} ${head}: font-size ${size} is not a step of the type scale`] : []),
      ...(font && !SCALE_FONT.test(font) ? [`${file} ${head}: font ${font} is not a step of the type scale`] : []),
      ...(ratio > 1 && ratio < LEAST_LEADING && !(px > SMALL_TEXT) ? [`${file} ${head}: line-height ${leading} is under ${LEAST_LEADING}`] : []),
    ]
  }))
}

export function scanUnused(tokens, texts) {
  const used = new Set([tokens, ...texts].flatMap(text => [...text.matchAll(/(?:var\(\s*|['"`])(--[\w-]+)/g)].map(match => match[1])))
  return [...names(tokens)].filter(name => !used.has(name)).map(name => `${name} is defined but never used`)
}

export function scanCodeType(file, text) {
  return text.split('\n').flatMap((line, index) => /\b(?:fontSize|lineHeight)\b\s*[=:]|\bfont-size\s*[=:]|\bfont\s*[=:]\s*\{?\s*['"`]/.test(line) ? [`${file}:${index + 1} type set in code instead of a stylesheet: ${line.trim().slice(0, 90)}`] : [])
}

export function scanCode(file, text) {
  return text.split('\n').flatMap((line, index) => COLOUR.test(line.replace(/&#x?[0-9a-f]+;/gi, '')) || PAINT.test(line) ? [`${file}:${index + 1} colour literal: ${line.trim().slice(0, 90)}`] : [])
}

export function scanNative(file, text, tokens) {
  const palette = new Set([...tokens.matchAll(/#[0-9a-f]{3,8}\b/gi)].map(match => match[0].toLowerCase()))
  return text.split('\n').flatMap((line, index) => [...line.matchAll(/#[0-9a-f]{3,8}\b|\b(?:rgb|hsl)a?\([^)]*\)/gi)].filter(match => !palette.has(match[0].toLowerCase()) && !/^#(?:[0-9a-f]{3}0|[0-9a-f]{6}00)$/i.test(match[0])).map(match => `${file}:${index + 1} window colour ${match[0]} is not a value of the token file`))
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
    ...scanUnused(tokens, [...styles, ...scripts].map(({ text }) => text)),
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
