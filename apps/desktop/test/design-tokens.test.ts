import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { contrastRatio, type Rgba } from '../e2e/visual/spec.js'
import { scan, scanSheet, themeTokens } from '../../../scripts/token-scan.mjs'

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
const SURFACES = ['--bg-window', '--bg-sidebar', '--bg-raised', '--fill-card']
const worst = (theme: Theme, text: string, surfaces = SURFACES) => Math.min(...surfaces.map(surface => contrastRatio(rgba(raw(theme, text)), [rgba(raw(theme, surface))])!))

describe('design tokens', () => {
  it('every text colour is readable on every surface it sits on, in both themes', () => {
    for (const theme of ['light', 'dark'] as const) {
      for (const text of ['--text', '--text-2', '--accent-text', '--danger-text']) expect(worst(theme, text), `${theme} ${text}`).toBeGreaterThanOrEqual(4.5)
      expect(worst(theme, '--text-3'), `${theme} --text-3 is for 12px medium and larger only`).toBeGreaterThanOrEqual(3)
      expect(worst(theme, '--on-accent', ['--accent']), `${theme} text on my bubble`).toBeGreaterThanOrEqual(4.5)
      expect(worst(theme, '--on-accent', ['--badge']), `${theme} unread count`).toBeGreaterThanOrEqual(3)
    }
  })

  it('holds the planned palette for both themes in one file', () => {
    const plan: Record<Theme, Record<string, string>> = {
      light: { '--bg-window': '#FFFFFF', '--bg-sidebar': '#F6F6F7', '--bg-raised': '#FFFFFF', '--fill-card': '#F1F1F3', '--text': '#17171A', '--text-2': '#5C5C63', '--text-3': '#8A8A91', '--accent': '#2563EB', '--accent-text': '#1D4ED8', '--on-accent': '#FFFFFF', '--badge': '#E5484D', '--ok': '#2E9E5B', '--danger-text': '#C0352B', '--line': 'rgba(0, 0, 0, 0.08)', '--fill-selected': 'rgba(0, 0, 0, 0.07)' },
      dark: { '--bg-window': '#1B1B1D', '--bg-sidebar': '#222224', '--bg-raised': '#2A2A2D', '--fill-card': '#2A2A2D', '--text': '#F2F2F4', '--text-2': '#A9A9B0', '--text-3': '#7C7C84', '--accent': '#2F6FED', '--accent-text': '#7AA7FF', '--on-accent': '#FFFFFF', '--badge': '#E5484D', '--ok': '#3DD68C', '--danger-text': '#FF8A80', '--line': 'rgba(255, 255, 255, 0.10)', '--fill-selected': 'rgba(255, 255, 255, 0.10)' },
    }
    for (const theme of ['light', 'dark'] as const) for (const [name, value] of Object.entries(plan[theme])) expect(raw(theme, name), `${theme} ${name}`).toBe(value)
    const { oneSided } = themeTokens(tokens)
    expect(oneSided).toEqual([])
    for (const sheet of ['styles.css', 'messenger.css', 'room.css', 'answer.css']) expect(readFileSync(join(SRC, sheet), 'utf8'), sheet).not.toMatch(/\[data-theme='(light|dark)'\] \{/)
  })

  it('sets every screen in the bundled Korean font, with one type scale, and code in the bundled mono', () => {
    expect(raw('root', '--font')).toMatch(/^'Pretendard Variable', Pretendard, -apple-system, /)
    expect(raw('root', '--mono')).toMatch(/^'Spline Sans Mono', ui-monospace, .*'Pretendard Variable', monospace$/)
    const scale = { '--t-display': '700 22px/30px', '--t-title': '600 16px/22px', '--t-name': '600 14px/20px', '--t-chat': '400 15px/24px', '--t-body': '400 14px/20px', '--t-secondary': '400 13px/18px', '--t-caption': '500 12px/16px', '--t-micro': '600 11px/14px' }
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

  it('counts a token only when both themes define it, or the shared block does', () => {
    const sheet = ":root {\n  --a: 1px;\n}\n[data-theme='light'] {\n  --b: #000000;\n  --c: #000000;\n}\n[data-theme='dark'] {\n  --b: #FFFFFF;\n  --d: #FFFFFF;\n}\n"
    const { defined: both, oneSided } = themeTokens(sheet)
    expect([...both].sort()).toEqual(['--a', '--b'])
    expect(oneSided.sort()).toEqual(['--c', '--d'])
  })
})
