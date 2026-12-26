import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { contrastRatio, type Rgba } from '../e2e/visual/spec.js'
import { ACCENT_HOSTS, NEUTRAL, scan, scanAccentFills, scanCode, scanCodeType, scanNative, scanPairs, scanSheet, scanSurfaceTones, scanType, scanUnused, TEXT_ON, themeTokens, TINTS } from '../../../scripts/token-scan.mjs'

const ROOT = join(__dirname, '../../..')
const SRC = join(__dirname, '../src/renderer/src')
const tokens = readFileSync(join(SRC, 'tokens.css'), 'utf8')

function block(selector: string): string {
  const start = tokens.indexOf(`${selector} {`)
  if (start < 0) throw new Error(`missing block ${selector}`)
  return tokens.slice(start, tokens.indexOf('\n}', start))
}
const THEMES = { light: block("[data-theme='light']"), dark: block("[data-theme='dark']") }
type Theme = keyof typeof THEMES

function raw(theme: Theme | 'root', name: string): string {
  const found = [...(theme === 'root' ? block(':root') : THEMES[theme]).matchAll(new RegExp(`(?:^|[;\\s])${name}:\\s*([^;]+);`, 'gm'))]
  if (found.length !== 1) throw new Error(`${theme} ${name} declared ${found.length} times`)
  return found[0]![1]!.trim()
}
const rgba = (hex: string): Rgba => {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error(`not #rrggbb: ${hex}`)
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16), 1]
}
const colour = (theme: Theme, name: string): Rgba => {
  const value = THEMES[theme].includes(` ${name}:`) ? raw(theme, name) : raw('root', name)
  const parts = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(value)
  return parts ? [Number(parts[1]), Number(parts[2]), Number(parts[3]), Number(parts[4])] : rgba(value)
}
const stacks = (theme: Theme, surface: string): Rgba[][] => TINTS.includes(surface) ? NEUTRAL.map(base => [colour(theme, surface), colour(theme, base)]) : [[colour(theme, surface)]]

describe('design tokens', () => {
  it('every text colour reaches 4.5:1 on every surface it may sit on, tinted or not, in both themes', () => {
    for (const theme of ['light', 'dark'] as const) {
      for (const [text, surfaces] of Object.entries(TEXT_ON)) for (const surface of surfaces) for (const stack of stacks(theme, surface)) expect(contrastRatio(colour(theme, text), stack), `${theme} ${text} on ${surface}`).toBeGreaterThanOrEqual(4.5)
      expect(raw(theme, '--on-accent'), `${theme} charcoal, never white, on yellow`).toBe(raw('light', '--text'))
      expect(raw(theme, '--accent'), `${theme} one accent, the icon's yellow`).toBe(raw('root', '--control-glow'))
    }
  })

  it('holds the planned palette for both themes in one file', () => {
    const plan: Record<Theme, Record<string, string>> = {
      light: { '--bg-window': '#FFFFFF', '--bg-sidebar': '#F7F7F8', '--bg-raised': '#FFFFFF', '--fill-card': '#F1F1F3', '--text': '#202124', '--text-2': '#4A4B50', '--text-3': '#626369', '--accent': '#FFE7A7', '--accent-strong': '#F0C95C', '--accent-text': '#855600', '--on-accent': '#202124', '--badge': '#F0C95C', '--ok': '#1F6F44', '--danger-text': '#AF3428', '--line': 'rgba(32, 33, 36, 0.10)', '--fill-selected': 'rgba(32, 33, 36, 0.08)', '--avatar-bg': '#EEEEF0' },
      dark: { '--bg-window': '#1B1B1D', '--bg-sidebar': '#222224', '--bg-raised': '#2A2A2D', '--fill-card': '#2A2A2D', '--text': '#F1F1F2', '--text-2': '#C9C9CD', '--text-3': '#AEAEB4', '--accent': '#FFE7A7', '--accent-strong': '#F0C95C', '--accent-text': '#FFD772', '--on-accent': '#202124', '--badge': '#FFE7A7', '--ok': '#5FCB8E', '--danger-text': '#FF9388', '--line': 'rgba(241, 241, 242, 0.10)', '--fill-selected': 'rgba(241, 241, 242, 0.11)', '--avatar-bg': '#D9D9DD' },
    }
    for (const theme of ['light', 'dark'] as const) for (const [name, value] of Object.entries(plan[theme])) expect(raw(theme, name), `${theme} ${name}`).toBe(value)
    const { oneSided } = themeTokens(tokens)
    expect(oneSided).toEqual([])
    for (const sheet of ['styles.css', 'list.css', 'room.css', 'answer.css']) expect(readFileSync(join(SRC, sheet), 'utf8'), sheet).not.toMatch(/\[data-theme='(light|dark)'\] \{/)
  })

  it('sets every screen in the bundled Korean font, with one type scale, and code in the bundled mono', () => {
    expect(raw('root', '--font')).toMatch(/^'Pretendard Variable', Pretendard, -apple-system, /)
    expect(raw('root', '--mono')).toMatch(/^'Spline Sans Mono', ui-monospace, .*'Pretendard Variable', monospace$/)
    const scale = { '--t-display': '700 22px/30px', '--t-title': '600 16px/22px', '--t-name': '600 14px/20px', '--t-chat': '400 15px/24px', '--t-body': '400 14px/21px', '--t-secondary': '400 13px/20px', '--t-caption': '500 12px/18px', '--t-micro': '600 11px/14px' }
    for (const [name, value] of Object.entries(scale)) expect(raw('root', name), name).toBe(`${value} var(--font)`)
    const fonts = readFileSync(join(SRC, 'assets/fonts/fonts.css'), 'utf8')
    expect(fonts.match(/font-display: block;/g)).toHaveLength(2)
    expect(fonts).not.toContain('font-display: swap')
    const base = readFileSync(join(SRC, 'styles.css'), 'utf8')
    expect(base).toMatch(/\nbody \{[^}]*font: var\(--t-body\);[^}]*-webkit-font-smoothing: antialiased;[^}]*text-rendering: optimizeLegibility;[^}]*word-break: keep-all;/)
    expect(base.indexOf("@import './tokens.css';")).toBeGreaterThan(base.indexOf("@import './assets/fonts/fonts.css';"))
    expect(readFileSync(join(SRC, 'room.css'), 'utf8')).toMatch(/\.bots-thread \{[^}]*font: var\(--t-chat\); letter-spacing: -0\.01em;/)
  })

  it('keeps the planned radii, spacing steps and motion, and a neutral stop control', () => {
    const root: Record<string, string> = { '--radius-chip': '6px', '--radius-row': '10px', '--radius-box': '14px', '--radius-bubble': '18px', '--radius-composer': '22px', '--space-1': '4px', '--space-2': '8px', '--space-3': '12px', '--space-4': '16px', '--space-5': '20px', '--space-6': '24px', '--space-8': '32px', '--motion': '160ms', '--motion-slow': '220ms', '--ease': 'cubic-bezier(0.2, 0.8, 0.2, 1)', '--chat-column': '760px', '--panel-width': '360px', '--title-height': '48px' }
    for (const [name, value] of Object.entries(root)) expect(raw('root', name), name).toBe(value)
    const room = readFileSync(join(SRC, 'room.css'), 'utf8')
    expect(room).toContain('.chat-send-btn.bubble-stop { background: var(--text); color: var(--bg-window); }')
    expect(room).toContain('.bubble-msg.user { max-width: min(72%, var(--bubble-max)); padding: 9px 14px; background: var(--accent); color: var(--on-accent); }')
    expect(room).toMatch(/\.bubble-msg\.assistant \{[^}]*padding: var\(--space-3\) var\(--space-4\); background: var\(--fill-card\);/)
    expect(room).not.toMatch(/\.bubble-(msg|turn|caption)[^{]*\{[^}]*(box-shadow|border:)/)
  })
})

it('every scroll area keeps the scrollbar of the app: a scrollbar-width anywhere would bring back the one the system draws', () => {
  for (const file of readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter(name => name.endsWith('.css'))) expect(readFileSync(join(SRC, file), 'utf8'), file).not.toMatch(/scrollbar-(width|color)/)
})

describe('token scan', () => {
  const defined = new Set(['--text', '--font', '--mono']), local = new Set(['--pc-ratio'])
  const hits = (css: string) => scanSheet('x.css', css, defined, local).map(hit => hit.replace(/^x\.css:\d+ /, '').split(':')[0])

  it('passes the stylesheets as they are', () => {
    expect(scan(ROOT)).toEqual([])
  })

  it('flags a colour written outside the token file, in any notation', () => {
    for (const css of ['.a { color: #1c1c1e; }', '.a { background: rgba(0, 0, 0, 0.2); }', '.a { border-color: rgb(10 20 30); }', '.a { color: hsl(210 50% 40%); }', '.a { color: white; }', '.a { fill: #FFF; }', '.a { box-shadow: 0 1px 2px black; }']) expect(hits(css), css).toEqual(['colour literal'])
    for (const css of ['.a { color: var(--text); }', '.a { white-space: nowrap; }', '.a { background: url("data:image/svg+xml,%3Csvg fill=\'%23fff\'/%3E"); }', '.a { color: currentColor; background: transparent; }', '/* #fff */ .a { color: inherit; }']) expect(hits(css), css).toEqual([])
  })

  it('flags a font family named outside the token file, and a variable no theme defines', () => {
    expect(hits(".a { font-family: 'Helvetica Neue', sans-serif; }")).toEqual(['font-family outside the token file'])
    expect(hits('.a { font-family:Arial; }')).toEqual(['font-family outside the token file'])
    expect(hits('.a { font-family: var(--mono); } .b { font-family: var(--font); } .c { font-family: inherit; }')).toEqual([])
    expect(hits('.a { color: var(--ink); }')).toEqual(['--ink is not a token of both themes'])
    expect(hits('.a { aspect-ratio: var(--pc-ratio, 1.6); }')).toEqual([])
  })

  it('flags a colour written in a component or a page shell: inline style, SVG paint or CSS in a string', () => {
    const code = (line: string) => scanCode('x.tsx', line).map(hit => hit.replace(/^x\.tsx:\d+ /, '').split(':')[0])
    for (const line of ['<path fill="#fff" />', '<circle stroke="rgb(0, 0, 0)" />', "<i style={{ color: 'tomato' }} />", "<i style={{ backgroundColor: 'white' }} />", 'const css = `.a { color: #1d1d1f }`', "el.style.background = 'hsl(40 90% 80%)'", '<rect fill={"gold"} />', '      color: #8a8b95;']) expect(code(line), line).toEqual(['colour literal'])
    for (const line of ['<path fill="none" stroke="currentColor" />', "<i style={{ color: 'var(--text)' }} />", '<svg fill="currentColor" />', "const label = 'it&#39;s'", "<i style={{ whiteSpace: 'nowrap' }} />", "const tone: 'accent' | 'plain' = 'accent'", '        color: GrayText;']) expect(code(line), line).toEqual([])
  })

  it('flags a text colour with no checked surface, or on a fill it was not checked against', () => {
    const pairs = (text: string) => scanPairs([{ file: 'x.css', text }]).map(hit => hit.replace(/^x\.css /, ''))
    expect(pairs('.a { color: var(--line-strong); }')).toEqual(['.a: --line-strong is not a text colour with a checked surface'])
    expect(pairs('.a { background: var(--accent); color: var(--text-3); }')).toEqual(['.a: --text-3 on --accent is not a checked pair'])
    expect(pairs('.a { background: var(--accent-strong) center / 12px no-repeat; color: var(--text); }')).toEqual(['.a: --text on --accent-strong is not a checked pair'])
    expect(pairs('.a {\n  background-color: var(--scrim);\n  color: var(--text-2);\n}')).toEqual(['.a: --text-2 on --scrim is not a checked pair'])
    expect(pairs('.row[data-on] { background: var(--accent); color: var(--on-accent); }\n.row[data-on] .when, .other { color: var(--text-3); }\n.row[data-on]:hover small { color: var(--accent-text); }')).toEqual(['.row[data-on] .when, .other: --text-3 on --accent is not a checked pair', '.row[data-on]:hover small: --accent-text on --accent is not a checked pair'])
    expect(pairs('.row { background: var(--badge); color: var(--on-accent); }\n.rows .when { color: var(--text-3); }\n.row:disabled { background: var(--fill-control); color: var(--text-3); }\n.row b { color: var(--on-accent); }\n.row a { color: inherit; }\n.row svg { color: var(--vendor-warm); }')).toEqual([])
    expect(Object.values(TEXT_ON).every(surfaces => surfaces.length > 0)).toBe(true)
  })

  it('flags a colour shifted by a filter, and a window colour in the main process that the token file does not hold', () => {
    for (const css of ['.a:hover { filter: brightness(1.08); }', '.a { filter: drop-shadow(0 1px 2px var(--text)) hue-rotate(40deg); }', '.a { filter:invert(1) }']) expect(hits(css), css).toEqual(['colour changed by a filter instead of a token'])
    for (const css of ['.a { filter: drop-shadow(0 1px 2px var(--text)); }', '.a { backdrop-filter: blur(3px) saturate(1.2); }', '.a { transition: filter 120ms; }']) expect(hits(css), css).toEqual([])
    const native = (line: string) => scanNative('x.ts', line, "[data-theme='light'] {\n  --bg-window: #FAF7F0;\n}").map(hit => hit.replace(/^x\.ts:\d+ /, ''))
    expect(native("new BrowserWindow({ backgroundColor: '#ffffff' })")).toEqual(['window colour #ffffff is not a value of the token file'])
    expect(native("const bar = { color: 'rgb(30, 30, 30)', symbolColor: '#faf7f0' }")).toEqual(['window colour rgb(30, 30, 30) is not a value of the token file'])
    expect(native("new BrowserWindow({ backgroundColor: '#FAF7F0' })")).toEqual([])
    expect(native("new BrowserWindow({ transparent: true, backgroundColor: '#00000000' })")).toEqual([])
    for (const theme of ['light', 'dark'] as const) for (const name of ['--bg-window', '--text-2']) expect(readFileSync(join(ROOT, 'apps/desktop/src/main/title-bar.ts'), 'utf8'), `${theme} ${name}`).toContain(`'${raw(theme, name)}'`)
  })

  it('flags an accent colour filling anything but a small marked control, including through a mix or a hover', () => {
    const fills = (text: string) => scanAccentFills([{ file: 'x.css', text }]).map(hit => hit.replace(/^x\.css /, '').split(': --')[0])
    expect(fills('.page-head { background: var(--accent); }')).toEqual(['.page-head'])
    expect(fills('.card { padding: 4px; background-color: var(--accent-strong); }')).toEqual(['.card'])
    expect(fills('.strip > div { background: color-mix(in srgb, var(--control-glow) 10%, var(--bg-raised)); }')).toEqual(['.strip > div'])
    expect(fills('button.primary, .side-panel:hover { background: var(--badge); }')).toEqual(['.side-panel:hover'])
    expect(fills('.bubble-msg.user .quote { background: var(--accent); }')).toEqual(['.bubble-msg.user .quote'])
    expect(fills('button.primary:hover:not(:disabled) { background: var(--accent-strong); }\n.list-badge { background: var(--badge); }\n.row { background: var(--fill-card); color: var(--accent-text); }')).toEqual([])
    expect(ACCENT_HOSTS).toContain('.bubble-msg.user')
  })

  it('flags a surface, line or swatch token that carries a hue, in either theme', () => {
    const sheet = (light: string, dark: string) => `:root {\n  --swatch-light: #FFFFFF;\n  --swatch-light-bar: #EEEEF0;\n  --swatch-light-line: #E2E2E5;\n  --swatch-dark: #222224;\n  --swatch-dark-bar: #46464A;\n  --swatch-mid: #9D9DA3;\n  --control-pill: #2A2A2D;\n}\n[data-theme='light'] {\n${light}\n}\n[data-theme='dark'] {\n${dark}\n}\n`
    const neutral = (bg: string) => ['--bg-window', '--bg-sidebar', '--bg-raised', '--fill-card', '--avatar-bg'].map(name => `  ${name}: ${bg};`).concat(['--fill-control', '--fill-hover', '--fill-selected', '--line', '--line-strong', '--scrim'].map(name => `  ${name}: rgba(30, 30, 32, 0.1);`)).join('\n')
    expect(scanSurfaceTones(sheet(neutral('#FFFFFF'), neutral('#1B1B1D')))).toEqual([])
    expect(scanSurfaceTones(sheet(neutral('#FFFFFF').replace('--bg-sidebar: #FFFFFF', '--bg-sidebar: #F6F2E9'), neutral('#1B1B1D')))).toEqual(["[data-theme='light'] --bg-sidebar #F6F2E9 is tinted (chroma 13); surfaces stay neutral and colour comes only from the accent"])
    expect(scanSurfaceTones(sheet(neutral('#FFFFFF'), neutral('#1B1B1D').replace('--line: rgba(30, 30, 32, 0.1)', '--line: rgba(245, 241, 220, 0.1)')))).toHaveLength(1)
  })

  it('flags a font size that is not a step of the scale, in a sheet or in a component, and passes one that follows its box', () => {
    const steps = ':root {\n  --t-note: 400 13px/20px var(--font);\n  --fs-note: 13px;\n}\n'
    const type = (text: string) => scanType([{ file: 'x.css', text }], steps).map(hit => hit.replace(/^x\.css /, ''))
    expect(type('.a { font-size: 13px; }')).toEqual(['.a: font-size 13px is not a step of the type scale'])
    expect(type('.a { color: red;\n  font-size:.8em }')).toEqual(['.a: font-size .8em is not a step of the type scale'])
    expect(type('.a { font-size: var(--fs-note, 13px); }')).toEqual(['.a: font-size var(--fs-note, 13px) is not a step of the type scale'])
    expect(type('.a { font: 600 12px/18px var(--font); }')).toEqual(['.a: font 600 12px/18px var(--font) is not a step of the type scale'])
    expect(type('@media (max-width: 9px) { .a { font-size: 12px; } }')).toHaveLength(1)
    expect(type('.a { font: var(--t-note); } .b { font-size: var(--fs-note); font-family: var(--mono); } .c { font: inherit; } .d { font-size: 40cqh; font-weight: 600; } /* .e { font-size: 9px; } */')).toEqual([])
    expect(type('.a { --fs-note: 9px; }')).toEqual(['.a: --fs-note is a step of the type scale set outside the token file'])
    expect(type('.a { FONT-SIZE: 13px; }')).toEqual(['.a: font-size 13px is not a step of the type scale'])
    const code = (line: string) => scanCodeType('x.tsx', line).length
    for (const line of ["node.style.setProperty('font-size', '12px')", "node.style.setProperty(\"line-height\", '1')", "node.style['font'] = shorthand", "node.setAttribute('style', 'font-size:12px')", "node.style.cssText = 'font: 12px serif'", 'Object.assign(node.style, { fontSize })', 'const look = { font }', "node.attributeStyleMap.set('font-size', CSS.px(12))", "node.style.setProperty('--fs-note', '12px')", 'node.style.font = shorthand', "<i style={{ 'fontSize': 12 }} />", "<i style={{ fontFamily: 'serif' }} />"]) expect(code(line), line).toBe(1)
    for (const line of ['<i style={{ fontSize: 12 }} />', '<text fontSize="9">', "node.style.lineHeight = '1.2'", 'const css = `.a { font-size: 12px }`', "ctx.font = '12px serif'"]) expect(code(line), line).toBe(1)
    for (const line of ['<i style={{ width: 12 }} />', "import './assets/fonts/fonts.css'", 'const fontReady = document.fonts.ready']) expect(code(line), line).toBe(0)
  })

  it('flags small text set tighter than 1.5, and leaves headings and glyph boxes alone', () => {
    const steps = ':root {\n  --t-note: 400 13px/20px var(--font);\n  --fs-note: 13px;\n  --fs-small-loud: 14px;\n  --fs-loud: 18px;\n}\n'
    const tight = (text: string) => scanType([{ file: 'x.css', text }], steps).map(hit => hit.replace(/^x\.css /, ''))
    expect(tight('.a { line-height: 1.35; }')).toEqual(['.a: line-height 1.35 is under 1.5'])
    expect(tight('.a { font-size: var(--fs-note); line-height: 18px; }')).toEqual(['.a: line-height 18px is under 1.5'])
    expect(tight('.a { font: var(--t-note); line-height: 19px; }')).toEqual(['.a: line-height 19px is under 1.5'])
    expect(tight('.a { font-size: var(--fs-note); line-height: 20px; } .b { font-size: var(--fs-loud); line-height: 24px; } .d { line-height: 0; }')).toEqual([])
    for (const leading of ['1', '.9', '1.2em', '1.2EM', '120%', '1.2rem', '14pt', 'normal', '0', '1.2 !important']) expect(tight(`.a { font-size: var(--fs-note); line-height: ${leading}; }`), leading).toEqual([`.a: line-height ${leading.replace(' !important', '').toLowerCase()} is under 1.5`])
    for (const leading of ['1.5', '1.5em', '150%', '1.25rem', '15pt', '1.5 !important', 'inherit']) expect(tight(`.a { font-size: var(--fs-note); line-height: ${leading}; }`), leading).toEqual([])
    expect(tight('.a { line-height: 1; } .b { line-height: 1.2em; }')).toEqual(['.a: line-height 1 is under 1.5', '.b: line-height 1.2em is under 1.5'])
    for (const css of ['.a { line-height: 20px; }', '.a { font-size: var(--fs-note); line-height: calc(1em + 2px); }', '.a { font-size: var(--fs-note); line-height: var(--row); }']) expect(tight(css), css).toEqual([expect.stringContaining('cannot be judged')])
    expect(tight('.a { font: var(--t-note); font-size: var(--fs-small-loud); }')).toEqual(['.a: line-height 20px is under 1.5'])
    expect(tight('.a { line-height: 1; font: var(--t-note); }')).toEqual([])
    expect(tight('.a { font-size: var(--fs-note); line-height: 1.2;\n  .b { color: red; } }')).toEqual(['.a: line-height 1.2 is under 1.5'])
    expect(tight('.a { background: url(data:image/png;base64,x); content: "}/*"; line-height: 1.1; } /* .b { line-height: 1; } */')).toEqual(['.a: line-height 1.1 is under 1.5'])
    for (const name of ['--t-body', '--t-secondary', '--t-caption']) {
      const [, size, leading] = /(\d+)px\/(\d+)px/.exec(raw('root', name))!
      expect(Number(leading) / Number(size), name).toBeGreaterThanOrEqual(1.5)
    }
  })

  it('flags a token nothing reads, wherever it is set, and counts a read from a sheet, a script or another token', () => {
    const sheet = ':root {\n  --fs-note: 13px;\n  --fs-huge: 40px;\n  --gap: 4px;\n  --gap-wide: calc(2 * var(--gap));\n  --pace: 90ms;\n}\n'
    expect(scanUnused(sheet, ['.a { font-size: var(--fs-note); --fs-huge: 30px; margin: var(--gap-wide); }'], ["useLeaving('--pace')"])).toEqual(['--fs-huge is defined but never used'])
    expect(scanUnused(sheet, ['.a { font-size: var(--fs-note-2); }'], []).sort()).toEqual(['--fs-huge is defined but never used', '--fs-note is defined but never used', '--gap-wide is defined but never used', '--pace is defined but never used'])
    const orphan = ':root {\n  --fs-orphan: 13px;\n  /* var(--fs-orphan) */\n}\n'
    for (const css of ['/* var(--fs-orphan) */', '.a { color: red; /* font-size: var(--fs-orphan);\n */ }', ".a { content: '/*'; } /* var(--fs-orphan) */"]) expect(scanUnused(orphan, [css], []), css).toHaveLength(1)
    for (const script of ["node.style.setProperty('--fs-orphan', size)", "<i style={{ '--fs-orphan': size }} />", "<i style={{ ['--fs-orphan']: size }} />"]) expect(scanUnused(orphan, [], [script]), script).toHaveLength(1)
    expect(scanUnused(orphan, ['.a { font-size: var( --fs-orphan ); }'], [])).toEqual([])
  })

  it('reads every sheet with its comments removed and its rules whole, whatever the layout of the text', () => {
    expect(hits('.a { color: /* #fff */ inherit; } /* .b { color: #fff; } */')).toEqual([])
    expect(scanSheet('x.css', '/* one\ntwo */\n.a {\n  color: #fff;\n}', new Set(), new Set())).toEqual(['x.css:4 colour literal: color: #fff'])
    for (const css of ['.a { color: tomato; }', '.a { border: 1px solid oklch(60% 0.2 20); }', '.a { background: color(display-p3 1 0 0); }', '.a { COLOR: hwb(20 10% 10%); }']) expect(hits(css), css).toEqual(['colour literal'])
    expect(hits('.a {\n  filter:\n    brightness(1.1);\n}')).toEqual(['colour changed by a filter instead of a token'])
    expect(hits('.a {\n  font-family:\n    serif;\n}')).toEqual(['font-family outside the token file'])
    expect(hits('.a { color: var( --ink ); }')).toEqual(['--ink is not a token of both themes'])
    expect(scanPairs([{ file: 'x.css', text: '.a { color: var(--text-3); background: var(--accent); .b { margin: 0; } }' }])).toEqual(['x.css .a: --text-3 on --accent is not a checked pair'])
    expect(scanAccentFills([{ file: 'x.css', text: '.a { background: var( --accent ); .b { margin: 0; } }' }])).toHaveLength(1)
    expect([...themeTokens(':root {\n  /* --gone: 1px; */\n  --a: 1px;\n}\n:root { --b: 1px; }').defined]).toEqual(['--a', '--b'])
    for (const line of ["node.style.setProperty('background-color', 'tomato')", "<i style={{ outlineColor: 'gold' }} />", "<i style={{ color: on ? 'crimson' : 'var(--text)' }} />", 'const css = `.a { color: tomato }`', "node.style.color = 'oklch(60% 0.2 20)'"]) expect(scanCode('x.tsx', line), line).toHaveLength(1)
    expect(scanNative('x.ts', "new BrowserWindow({ backgroundColor: 'white' })", ':root { /* #ffffff */ }')).toHaveLength(1)
    expect(scanNative('x.ts', "win.setBackgroundColor('#ffffff')", ':root {\n  /* #ffffff */\n}')).toHaveLength(1)
  })

  it('counts a token only when both themes define it, or the shared block does', () => {
    const sheet = ":root {\n  --a: 1px;\n}\n[data-theme='light'] {\n  --b: #000000;\n  --c: #000000;\n}\n[data-theme='dark'] {\n  --b: #FFFFFF;\n  --d: #FFFFFF;\n}\n"
    const { defined: both, oneSided } = themeTokens(sheet)
    expect([...both].sort()).toEqual(['--a', '--b'])
    expect(oneSided.sort()).toEqual(['--c', '--d'])
  })
})

describe('thread layout', () => {
  const sheets = ['styles.css', 'room.css', 'answer.css', 'list.css', 'decision-card.css', 'native-browser.css', 'settings.css', 'notices.css', 'desktop.css', 'onboarding.css', 'motion.css']
  const rules = sheets.flatMap(sheet => [...readFileSync(join(SRC, sheet), 'utf8').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ sheet, selector: m[1]!.trim(), body: m[2]! })))
  const owns = (selector: string, name: string) => selector.split(',').some(part => new RegExp(`\\.${name}(?![\\w-])[^\\s>+~]*$`).test(part.trim()))
  const px = (theme: Theme | 'root', name: string) => Number(/^(\d+)px$/.exec(raw(theme, name))?.[1])
  const ROWS = ['job-card', 'request-line', 'card-line', 'chat-approval', 'decision-card']

  it('starts every bot-side row at the avatar gutter and holds it to one width token', () => {
    const shared = rules.filter(rule => ROWS.every(name => rule.selector.includes(`.${name}`)))
    expect(shared).toHaveLength(1)
    expect(shared[0]!.body).toMatch(/margin-left: var\(--avatar-gutter\);/)
    expect(shared[0]!.body).toMatch(/max-width: var\(--row-max\);/)
    for (const name of ROWS) for (const rule of rules.filter(one => one !== shared[0] && owns(one.selector, name))) expect(rule.body, `${rule.sheet} ${rule.selector}`).not.toMatch(/(?:^|[;\s])(?:max-width|margin-left|padding-left|margin-inline(?:-start)?):/)
    const room = rules.filter(rule => rule.sheet === 'room.css')
    expect(room.find(rule => rule.selector === '.bubble-turn.theirs')!.body).toContain('padding-left: var(--avatar-gutter);')
    for (const selector of ['.bubble-msg.assistant', '.bubble-caption']) expect(room.find(rule => rule.selector === selector)!.body, selector).toContain('max-width: var(--row-max);')
    expect(raw('root', '--row-max')).toBe('min(calc(100% - var(--avatar-gutter)), var(--card-max))')
  })

  it('draws one focus ring everywhere, at 3:1 or better on every surface, in both themes', () => {
    for (const theme of ['light', 'dark'] as const) for (const surface of [...NEUTRAL, ...TINTS]) for (const stack of stacks(theme, surface)) expect(contrastRatio(colour(theme, '--ring'), stack), `${theme} ring on ${surface}`).toBeGreaterThanOrEqual(3)
    const focus = rules.filter(rule => rule.selector.includes(':focus-visible') && /(?:^|[;\s])(?:outline|box-shadow):/.test(rule.body))
    expect(focus.filter(rule => rule.selector === ':focus-visible')).toEqual([expect.objectContaining({ sheet: 'styles.css', body: ' outline: 2px solid var(--ring); outline-offset: 1px; ' })])
    for (const rule of focus) for (const [, value] of rule.body.matchAll(/(?:^|[;\s])outline: ([^;]+);/g)) expect(['none', '2px solid var(--ring)'], `${rule.sheet} ${rule.selector}`).toContain(value)
    for (const rule of focus) for (const [, value] of rule.body.matchAll(/(?:^|[;\s])box-shadow: ([^;]+);/g)) expect(value, `${rule.sheet} ${rule.selector}`).toMatch(/^none$|var\(--ring\)\s*$/)
  })

  it('gives every accent-filled control an edge that reads at 3:1 on the surfaces it sits on, while the brand yellow stays', () => {
    for (const theme of ['light', 'dark'] as const) {
      expect(raw(theme, '--accent'), `${theme} brand yellow`).toBe('#FFE7A7')
      for (const surface of NEUTRAL) {
        const edge = Math.max(contrastRatio(colour(theme, '--accent'), [colour(theme, surface)])!, contrastRatio(colour(theme, '--accent-line'), [colour(theme, surface)])!)
        expect(edge, `${theme} primary edge on ${surface}`).toBeGreaterThanOrEqual(3)
      }
    }
    expect(contrastRatio(colour('light', '--accent'), [colour('light', '--bg-window')])!, 'the yellow alone does not carry the edge in light').toBeLessThan(3)
    for (const selector of ['button.primary', '.chat-send-btn:not(:disabled):not(.bubble-stop)', '.list-pill.tint']) expect(rules.find(rule => rule.selector === selector)?.body, selector).toContain('box-shadow: inset 0 0 0 1px var(--accent-line);')
    expect(rules.find(rule => rule.selector === '.errand-wall-done')!.body).toContain('border-color: var(--accent-line);')
  })

  it('keeps small controls at a hit target of at least 28 px', () => {
    expect(px('root', '--hit')).toBeGreaterThanOrEqual(28)
    expect(px('root', '--control')).toBeGreaterThanOrEqual(28)
    for (const selector of ['.bubble-reply', '.chat-file-action']) expect(rules.find(rule => rule.selector === selector)!.body, selector).toMatch(/width: var\(--hit\); height: var\(--hit\);/)
    expect(rules.find(rule => rule.selector === '.web-hold')!.body).toContain('height: var(--hit);')
    expect(rules.find(rule => rule.selector === '.list-icon.small::before')!.body).toContain('inset: calc((18px - var(--hit)) / 2);')
  })

  it('draws a waiting bot line in text colour and the approval card in neutral tones', () => {
    expect(rules.find(rule => rule.selector === '.room-waiting')!.body).toContain('color: var(--text);')
    const card = rules.filter(rule => rule.sheet === 'decision-card.css')
    for (const rule of card) expect(rule.body, rule.selector).not.toContain('--danger-text')
    expect(card.find(rule => rule.selector === '.decision-card-title')!.body).toContain('font: var(--t-name);')
    expect(raw('root', '--t-name')).toMatch(/ 14px\//)
    expect(raw('root', '--t-body')).toMatch(/ 14px\//)
  })

  it('a table of four prose columns fits the widest bubble with no word split: a cell wraps between words only, a prose cell keeps nine characters, and a short cell stays on one line', () => {
    const sheet = readFileSync(join(SRC, 'answer.css'), 'utf8'), cell = /\.answer-table :is\(th, td\) \{([^}]*)\}/.exec(sheet)![1]!
    const px = (name: string) => Number(new RegExp(`--${name}: (\\d+)px;`).exec(tokens)![1])
    const floor = Number(/min-width: (\d+)em;/.exec(cell)![1]), pad = 2 * px('space-3'), bubble = px('card-max') - 2 * px('space-4') - 2
    expect(cell).toContain('word-break: keep-all;')
    expect(cell).toContain('overflow-wrap: normal;')
    expect(cell).toContain('padding: 9px var(--space-3);')
    expect(floor).toBeGreaterThanOrEqual(9)
    expect(4 * (floor * 14 + pad)).toBeLessThanOrEqual(bubble)
    expect(sheet).toMatch(/\.answer-table :is\(th, td\)\[data-cell='short'\] \{ min-width: 0; max-width: none; white-space: nowrap; \}/)
    expect(readFileSync(join(SRC, 'answer.css'), 'utf8')).toMatch(/\.answer-table \{ max-width: 100%;[^}]*overflow-x: auto;/)
  })
})
