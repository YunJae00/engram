import { readdirSync, readFileSync } from 'node:fs'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { repoPath } from './repo-path.mjs'

const RENDERER = join('apps', 'desktop', 'src', 'renderer', 'src')
const STYLESHEET = join(RENDERER, 'styles.css')
const E2E = join('apps', 'desktop', 'e2e')
const STALE_SELECTORS = join('scripts', 'e2e-stale-selectors.json')

const PARENT_STYLED = new Map([
  ['lineage-node-wrap', '.lineage-chain is display:flex — the wrapper is a flex item and needs nothing'],
  ['view-section-key', '.view-section-head sets the small-caps; .view-section-count exists only to opt OUT of it'],
  ['onboard-note', 'inherits the onboarding body text; nothing about it differs'],
])

export function unscopedSelectors(css) {
  const found = []
  const text = css.replace(/\/\*[\s\S]*?\*\//g, ' ')
  const skip = (from) => { let depth = 0; for (let at = from; at < text.length; at++) { if (text[at] === '{') depth++; else if (text[at] === '}' && --depth === 0) return at + 1 } return text.length }
  let start = 0
  for (let at = 0; at < text.length; at++) {
    const char = text[at]
    if (char === '}' || char === ';') { start = at + 1; continue }
    if (char !== '{') continue
    const prelude = text.slice(start, at).trim()
    if (/^@(keyframes|font-face|property|page)\b/.test(prelude)) { at = skip(at) - 1; start = at + 1; continue }
    start = at + 1
    if (prelude.startsWith('@')) continue
    for (const selector of prelude.split(/,(?![^(]*\))/)) {
      const bare = selector.replace(/:where\((?:[^()]|\([^()]*\))*\)/g, '').trim()
      if (bare && !/[.#]-?[_a-zA-Z]/.test(bare) && !/^(?:\*|(?::root|html|body|::selection)\b)/.test(bare)) found.push(selector.trim())
    }
  }
  return found
}

export function pointerFocusRings(css) {
  const found = []
  for (const match of css.replace(/\/\*[\s\S]*?\*\//g, ' ').matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
    if (!/\b(outline|box-shadow|border-color)\s*:/.test(match[2])) continue
    for (const selector of match[1].split(/,(?![^(]*\))/)) if (/:focus(?!-visible)/.test(selector)) found.push(selector.trim())
  }
  return found
}

export function windowGeometry(css) {
  const found = []
  for (const match of css.replace(/\/\*[\s\S]*?\*\//g, ' ').matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
    if (/data-platform/.test(match[1]) || /titlebar-area-/.test(match[2])) found.push(match[1].trim())
  }
  return found
}

export function definedClasses(css) {
  const names = new Set()
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, ' ')
  for (const match of withoutComments.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) names.add(match[1])
  return names
}

function classAttributes(source) {
  const groups = []
  for (const match of source.matchAll(/className=(?:"([^"]*)"|\{`([^`]*)`\})/g)) {
    const raw = match[1] ?? match[2] ?? ''
    const interpolated = /\$\{/.test(raw)
    const names = raw.replace(/\$\{[^}]*\}/g, ' ').split(/\s+/).filter(Boolean)
    if (names.length > 0) groups.push({ names, interpolated })
  }
  return groups
}

function walk(dir, files) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, files)
    else if (extname(entry.name) === '.tsx' || extname(entry.name) === '.ts') files.push(full)
  }
  return files
}

function stylesheetText(file, seen = new Set()) {
  const absolute = resolve(file)
  if (seen.has(absolute)) return ''
  seen.add(absolute)
  const text = readFileSync(absolute, 'utf8')
  return text + [...text.matchAll(/@import\s+['"](\.[^'"]+\.css)['"];?/g)]
    .map((match) => stylesheetText(resolve(dirname(absolute), match[1]), seen)).join('\n')
}

const WORDS = /^[\w\s-]+$/
function classWords(source) {
  const words = [], stems = []
  const quoted = [...source.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"/g), ...source.matchAll(/`((?:[^`\\]|\\.)*)`/g)]
  for (const match of quoted) {
    const raw = match[1] ?? match[2] ?? ''
    for (const stem of raw.matchAll(/([_a-zA-Z][\w-]*-)\$\{/g)) stems.push(stem[1])
    const text = raw.replace(/\$\{[^}]*\}/g, ' ')
    if (WORDS.test(text)) words.push(...text.split(/\s+/))
    for (const named of text.matchAll(/class=\\?["']([^"'\\]*)/g)) words.push(...named[1].split(/\s+/))
    for (const picked of text.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) words.push(picked[1])
  }
  return { words, stems }
}

export function unusedClasses(defined, sources, page = '') {
  const written = sources.map(classWords)
  const words = new Set([...written.flatMap(one => one.words), ...[...page.matchAll(/(?:class|id)="([^"]*)"/g)].flatMap(match => match[1].split(/\s+/))])
  const stems = [...new Set(written.flatMap(one => one.stems))]
  return [...defined].filter(name => !words.has(name) && !stems.some(stem => name.startsWith(stem))).sort()
}

export function selectedClasses(source) {
  const names = new Set()
  for (const match of source.matchAll(/(?:locator|querySelector(?:All)?|closest|\$\$?)\(\s*(['"`])((?:(?!\1)[^\\]|\\.)*)\1/g)) {
    for (const picked of match[2].replace(/\$\{[^}]*\}/g, ' ').matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) names.add(picked[1])
  }
  return names
}

export function selectorDrift(specs, sources, page, known) {
  const drift = []
  for (const [spec, text] of Object.entries(specs)) {
    const missing = unusedClasses(selectedClasses(text), sources, page)
    const allowed = new Set(known[spec] ?? [])
    for (const name of missing) if (!allowed.has(name)) drift.push({ spec, name, stale: true })
    for (const name of allowed) if (!missing.includes(name)) drift.push({ spec, name, stale: false })
  }
  for (const spec of Object.keys(known)) if (!(spec in specs)) drift.push({ spec, name: '', stale: false })
  return drift
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const defined = definedClasses(stylesheetText(STYLESHEET).replace(/url\([^)]*\)/g, ' '))
  const fatal = []
  const modifiers = new Map()
  const CATALOG = /i18n|threadLang/
  const sources = walk(RENDERER, [])
  const unused = unusedClasses(defined, sources.filter(file => !CATALOG.test(file)).map(file => readFileSync(file, 'utf8')), readFileSync(join(RENDERER, '..', 'index.html'), 'utf8'))

  for (const file of sources) {
    for (const { names, interpolated } of classAttributes(readFileSync(file, 'utf8'))) {
      const missing = names.filter((name) => !defined.has(name))
      if (missing.length === 0) continue
      const where = repoPath(RENDERER, file)
      if (missing.length === names.length && !interpolated) {
        if (!(names.length === 1 && PARENT_STYLED.has(names[0]))) fatal.push({ where, names })
        continue
      }
      for (const name of missing) {
        if (!modifiers.has(name)) modifiers.set(name, new Set())
        modifiers.get(name).add(where)
      }
    }
  }

  if (modifiers.size > 0) {
    console.log(`css-orphan-scan: ${modifiers.size} dead modifier(s) — styled base, so cosmetic:`)
    for (const [name, where] of [...modifiers].sort()) {
      console.log(`  .${name.padEnd(24)} ${[...where].join(', ')}`)
    }
  }

  if (fatal.length > 0) {
    console.error(`\ncss-orphan-scan: ${fatal.length} element(s) with NO styled class at all:`)
    for (const { where, names } of fatal) {
      console.error(`  ${where}  className="${names.join(' ')}"`)
    }
    console.error('\nThese render with no layout of their own. Add a rule to styles.css or drop the class.')
  }

  if (unused.length > 0) {
    console.error(`css-orphan-scan: ${unused.length} class(es) styled but written by no component:`)
    for (const name of unused) console.error(`  .${name}`)
    console.error('\nDelete the rule, or the component that used it is missing.')
  }

  const specs = Object.fromEntries(readdirSync(E2E).filter(name => /\.m?ts$|\.mjs$/.test(name)).map(name => [name, readFileSync(join(E2E, name), 'utf8')]))
  const drift = selectorDrift(specs, sources.filter(file => !CATALOG.test(file)).map(file => readFileSync(file, 'utf8')), readFileSync(join(RENDERER, '..', 'index.html'), 'utf8'), JSON.parse(readFileSync(STALE_SELECTORS, 'utf8')))
  if (drift.length > 0) {
    console.error(`css-orphan-scan: ${drift.length} e2e selector(s) out of step with the renderer:`)
    for (const { spec, name, stale } of drift) console.error(`  ${spec}  ${name ? `.${name}` : ''}  ${stale ? 'selects a class no component writes: update the spec to the current markup' : `is listed in ${STALE_SELECTORS} but no longer stale: remove it from the list`}`)
  }

  const BASE = new Set(['styles.css', 'tokens.css', 'fonts.css'])
  const sheets = [...stylesheetText(STYLESHEET).matchAll(/@import\s+['"](\.[^'"]+\.css)['"]/g)].map(match => resolve(RENDERER, match[1])).filter(file => !BASE.has(file.split(/[\\/]/).at(-1)))
  const unscoped = sheets.flatMap(file => unscopedSelectors(readFileSync(file, 'utf8')).map(selector => ({ where: repoPath(RENDERER, file), selector })))
  if (unscoped.length > 0) {
    console.error(`css-orphan-scan: ${unscoped.length} selector(s) in a feature stylesheet reach elements app-wide:`)
    for (const { where, selector } of unscoped) console.error(`  ${where}  ${selector}`)
    console.error('\nScope the rule under the feature\'s class, or move a true base rule into styles.css inside :where().')
  }

  const rings = [...sheets, resolve(STYLESHEET)].flatMap(file => pointerFocusRings(readFileSync(file, 'utf8')).map(selector => ({ where: repoPath(RENDERER, file), selector })))
  if (rings.length > 0) {
    console.error(`css-orphan-scan: ${rings.length} focus ring(s) drawn on a mouse click too:`)
    for (const { where, selector } of rings) console.error(`  ${where}  ${selector}`)
    console.error('\nDraw a focus ring only for keyboard focus: use :focus-visible, or :has(:focus-visible) on a container.')
  }

  const placed = [...sheets, resolve(STYLESHEET)].flatMap(file => windowGeometry(readFileSync(file, 'utf8')).map(selector => ({ where: repoPath(RENDERER, file), selector })))
  if (placed.length > 0) {
    console.error(`css-orphan-scan: ${placed.length} rule(s) place themselves around the window buttons outside tokens.css:`)
    for (const { where, selector } of placed) console.error(`  ${where}  ${selector}`)
    console.error('\nUse --title-start, --title-end and --title-below from tokens.css; only tokens.css reads the platform or the title-bar area.')
  }

  if (fatal.length > 0 || unused.length > 0 || drift.length > 0 || unscoped.length > 0 || rings.length > 0 || placed.length > 0) process.exit(1)

  console.log('css-orphan-scan: clean')
}
