import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { CHARACTERS, ORBS, resolveCharacter } from '../../../packages/core/src/bot-character.js'
import { contrastRatio, type Rgba } from '../e2e/visual/spec.js'
import { Avatar, AVATAR_EYES, AVATAR_HUES, AVATAR_SHAPES, BotMark, MASCOT, avatarFace, avatarHue, avatarShape } from '../src/renderer/src/components/Avatar.js'
import { BOT_STATES } from '../src/shared/bot-state.js'

const SRC = join(__dirname, '../src/renderer/src')
const SIZES = [20, 28, 40, 72] as const
const PIXEL = 'data:image/png;base64,iVBORw0KGgo='

const FACE = renderToStaticMarkup(createElement(BotMark, { size: 15 }))
const esc = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const opening = (face: string, size: number, hue: number | string = avatarHue('bot-x'), state = 'idle') => `<span class="avatar" data-face="${face}" data-size="${size}" data-hue="${hue}" data-state="${state}" data-beat="(?:[0-9]|1[01])" aria-hidden="true">`
const exact = (html: string) => new RegExp(`^${esc(html).replace(esc('data-beat="(?:[0-9]|1[01])"'), 'data-beat="(?:[0-9]|1[01])"')}$`)
const character = (seed: string) => renderToStaticMarkup(createElement(Avatar, { name: '', seed, size: 40 })).replace(/^<span class="avatar"[^>]*>/, '').replace(/<\/span>$/, '')
type Props = Partial<Parameters<typeof Avatar>[0]>
const render = (props: Props = {}) => renderToStaticMarkup(createElement(Avatar, { name: '도윤', seed: 'bot-x', size: 40, ...props }))
const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory() ? sources(join(dir, entry.name)) : /\.(ts|tsx|css)$/.test(entry.name) ? [join(dir, entry.name)] : [])
const outline = (d: string): number[][] => {
  const tokens = d.match(/[A-Za-z]|-?\d+(?:\.\d+)?/g)!, points: number[][] = []
  let at = 0, cmd = '', x = 0, y = 0, sx = 0, sy = 0, px = 0, py = 0
  const num = () => Number(tokens[at++])
  const curve = (p: number[][]) => { for (let k = 1; k <= 24; k++) { const t = k / 24, u = 1 - t, w = p.length === 4 ? [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t] : [u * u, 2 * u * t, t * t]; points.push([0, 1].map(axis => p.reduce((sum, q, i) => sum + w[i]! * q[axis]!, 0))) } }
  while (at < tokens.length) {
    if (/[A-Za-z]/.test(tokens[at]!)) cmd = tokens[at++]!
    if (cmd === 'M') { x = sx = num(); y = sy = num(); points.push([x, y]); cmd = 'L'; px = x; py = y }
    else if (cmd === 'L') { x = px = num(); y = py = num(); points.push([x, y]) }
    else if (cmd === 'H') { x = px = num(); points.push([x, y]) }
    else if (cmd === 'V') { y = py = num(); points.push([x, y]) }
    else if (cmd === 'C' || cmd === 'S') { const a = cmd === 'C' ? [num(), num()] : [2 * x - px, 2 * y - py], b = [num(), num()], c = [num(), num()]; curve([[x, y], a, b, c]); [px, py] = b as [number, number]; [x, y] = c as [number, number] }
    else if (cmd === 'Q') { const a = [num(), num()], c = [num(), num()]; curve([[x, y], a, c]); [px, py] = a as [number, number]; [x, y] = c as [number, number] }
    else if (cmd === 'Z') { x = sx; y = sy }
    else throw new Error(cmd)
  }
  return points
}
const pill = (cx: number, cy: number) => Array.from({ length: 72 }, (_, k) => { const a = k / 72 * 2 * Math.PI; return [cx + 6 * Math.cos(a), cy + 6 * Math.sin(a) + (Math.sin(a) >= 0 ? 5 : -5)] })
const clearance = (body: number[][], points: number[][]) => Math.min(...points.map(([x, y]) => {
  let inside = false, edge = Infinity
  for (let a = 0, b = body.length - 1; a < body.length; b = a++) {
    const [xa, ya] = body[a]!, [xb, yb] = body[b]!, dx = xb! - xa!, dy = yb! - ya!
    if ((ya! > y!) !== (yb! > y!) && x! < dx * (y! - ya!) / (yb! - ya!) + xa!) inside = !inside
    const t = Math.max(0, Math.min(1, ((x! - xa!) * dx + (y! - ya!) * dy) / (dx * dx + dy * dy || 1)))
    edge = Math.min(edge, Math.hypot(x! - xa! - t * dx, y! - ya! - t * dy))
  }
  return inside ? edge : -edge
}))
const rgba = (hex: string): Rgba => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16), 1]

describe('avatar', () => {
  it('is an image or an initial at every size, and never a canvas, a drawn wave or a gradient', () => {
    for (const size of SIZES) {
      const initial = render({ size })
      expect(initial).toMatch(exact(`${opening('initial', size)}<span class="avatar-initial">도</span></span>`))
      const image = render({ size, image: PIXEL })
      expect(image).toMatch(exact(`${opening('picture', size)}<img data-art="true" src="${PIXEL}" alt="" draggable="false"/></span>`))
      for (const html of [initial, image]) expect(html).not.toMatch(/<canvas|<svg|<path|gradient|data-motion|data-character/)
    }
  })

  it('shows the first grapheme of the name, a Latin letter as a capital, and the mascot for a bot with no name yet', () => {
    expect(render({ name: ' 서연' })).toContain('>서</span>')
    expect(render({ name: 'mina' })).toContain('>M</span>')
    expect(render({ name: '😀 Joy' })).toContain('>😀</span>')
    for (const name of ['', '   ']) {
      const blank = render({ name, size: 72 })
      expect(blank).toMatch(exact(`${opening('character', 72)}${character('bot-x')}</span>`))
    }
  })

  it('takes its colour from the seed alone, so a rename keeps it and the same seed always gives the same hue', () => {
    expect(AVATAR_HUES).toBe(8)
    expect(render({ name: '지민' })).toContain(`data-hue="${avatarHue('bot-x')}"`)
    expect(render({ name: '지우' })).toContain(`data-hue="${avatarHue('bot-x')}"`)
    const hues = Array.from({ length: 200 }, (_, n) => avatarHue(`bot-${n}`))
    for (const hue of hues) expect(Number.isInteger(hue) && hue >= 0 && hue < AVATAR_HUES).toBe(true)
    expect(new Set(hues).size).toBe(AVATAR_HUES)
    expect(hues).toEqual(Array.from({ length: 200 }, (_, n) => avatarHue(`bot-${n}`)))
  })

  it('draws a bot\'s own picture only as a small PNG or JPEG data address, a preset or a stored character as the mascot on its colour, and the mascot for anything else', () => {
    expect(avatarFace({ image: PIXEL })).toEqual({ image: PIXEL })
    expect(avatarFace({ image: 'data:image/jpeg;base64,/9j/4AAQ' })).toEqual({ image: 'data:image/jpeg;base64,/9j/4AAQ' })
    for (const other of [{ image: 'avatars/a.png' }, { image: 'https://example.com/a.png' }, { image: 'javascript:alert(1)' }, { image: 'data:image/svg+xml;base64,PHN2Zz4=' }, { image: 'data:image/png;base64,iVBO"/><script>' }, { image: `data:image/jpeg;base64,${'A'.repeat(9_000)}` }, { image: 7 }, { tint: 8 }, { tint: -1 }, { tint: '2' }, { character: 'orb-moss' }, { body: 1, face: 2, accessory: 3, palette: 4 }, null, undefined, 'x']) expect(avatarFace(other), JSON.stringify(other)).toEqual({ image: MASCOT })
    for (const size of SIZES) expect(render({ size, ...avatarFace(undefined) })).toMatch(exact(`${opening('character', size)}${character('bot-x')}</span>`))
    for (let tint = 0; tint < AVATAR_HUES; tint++) {
      expect(avatarFace({ tint })).toEqual({ image: MASCOT, hue: tint })
      expect(avatarFace({ character: ORBS[tint] })).toEqual({ image: MASCOT, hue: tint })
      expect(avatarFace({ character: CHARACTERS[tint + 8] })).toEqual({ image: MASCOT, hue: tint })
      expect(render({ ...avatarFace({ tint }) })).toMatch(exact(`${opening('character', 40, tint)}${character('bot-x')}</span>`))
    }
  })

  it('draws each bot as its own character: a solid shape and two upright eye pills from the bot\'s seed, in its coat, with the alert mark it turns into and no thinking dots; no stroke, gradient or literal colour', () => {
    const seeds = Array.from({ length: 200 }, (_, n) => `bot-${n}`)
    for (const seed of seeds.slice(0, 40)) {
      const svg = character(seed)
      expect(svg).toMatch(/^<span class="avatar-body" style="--avatar-eye:[\d.]+% [\d.]+%" aria-hidden="true" data-art="true"><span class="avatar-hop"><svg viewBox="0 0 100 100" aria-hidden="true"><path class="avatar-coat" d="[^"]+"><\/path><g class="avatar-bang"><rect [^>]+><\/rect><circle [^>]+><\/circle><\/g><\/svg><span class="avatar-look"><span class="avatar-gaze"><span class="avatar-scan"><svg class="avatar-eyes" viewBox="0 0 100 100" aria-hidden="true">(<rect class="avatar-lid" x="[\d.]+" y="[\d.]+" width="12" height="22" rx="6"><\/rect>){2}<\/svg><\/span><\/span><\/span><\/span><\/span>$/)
      const [lx, ly] = /<rect class="avatar-lid" x="([\d.]+)" y="([\d.]+)"/.exec(svg)!.slice(1).map(Number) as [number, number]
      expect(svg, 'the pose and the blink turn about the eyes\' lower line').toContain(`--avatar-eye:${lx + 16}% ${(10 * ly + 154) / 10}%`)
      expect(svg).toContain(`d="${AVATAR_SHAPES[avatarShape(seed)]}"`)
      expect(svg).not.toMatch(/#[0-9a-f]{3,8}\b|stroke|gradient|fill=|rotate|skew|matrix|avatar-dots|<circle cx="\d+" cy="52"/i)
      expect(character(seed), 'the same bot always looks the same').toBe(svg)
    }
    expect(new Set(seeds.map(avatarShape)).size, 'every shape is in use').toBe(AVATAR_SHAPES.length)
    const looks = new Set(seeds.slice(0, 12).map(seed => `${avatarShape(seed)}:${avatarHue(seed)}:${character(seed)}`))
    expect(looks.size, 'a dozen bots look like a dozen characters').toBe(12)
    for (const shape of AVATAR_SHAPES) for (const value of shape.match(/\d+(?:\.\d+)?/g)!.map(Number)) {
      expect(value, shape).toBeGreaterThanOrEqual(5)
      expect(value, shape).toBeLessThanOrEqual(95)
    }
    for (const slot of [15, ...SIZES]) expect(12 * slot / 100, `an eye in a ${slot}px slot`).toBeGreaterThanOrEqual(1.8)
    const css = readFileSync(join(SRC, 'answer.css'), 'utf8'), tokens = readFileSync(join(SRC, 'tokens.css'), 'utf8')
    for (let hue = 0; hue < AVATAR_HUES; hue++) {
      expect(css).toContain(`.avatar[data-hue='${hue}'] .avatar-coat { fill: var(--coat-${hue}); }`)
      expect(tokens).toMatch(new RegExp(`--coat-${hue}: #[0-9A-F]{6};`))
    }
    expect(css).toContain('.avatar-lid, .avatar-bang { fill: var(--paper); }')
    expect(css.split('\n').filter(line => /^(?:\.avatar|@keyframes avatar-)/.test(line)).join('\n')).not.toMatch(/avatar-dots|avatar-lids|rotate|skew/)
    expect(css).toMatch(/\n\.avatar \{[^}]*background: var\(--avatar-bg\); color: var\(--avatar-ink\);/)
    expect(css).toContain("\n.avatar[data-face='character'] { overflow: visible; border-radius: 0; background: none; }\n")
    expect(readFileSync(join(SRC, 'native-browser.css'), 'utf8')).toContain('\n.bot-mark { flex: none; display: block; border-radius: 50%; background: var(--avatar-bg); color: var(--avatar-ink); }\n')
    for (const theme of ['light', 'dark']) {
      const start = tokens.indexOf(`[data-theme='${theme}'] {`), block = tokens.slice(start, tokens.indexOf('\n}', start))
      const fill = /--avatar-bg: (#[0-9A-F]{6});/.exec(block)?.[1], ink = /--avatar-ink: (#[0-9A-F]{6});/.exec(block)?.[1]
      expect(fill && ink, theme).toBeTruthy()
      expect(contrastRatio(rgba(ink!), [rgba(fill!)])!, `${theme} mark on its circle`).toBeGreaterThanOrEqual(4.5)
    }
    const icon = readFileSync(join(SRC, '../../../build/icon.svg'), 'utf8')
    expect(icon).toContain(`<path d="${AVATAR_SHAPES[avatarShape('')]}" fill="${/--coat-5: (#[0-9A-F]{6});/.exec(tokens)![1]}"/>`)
    expect(icon).toContain(`rx="22.5" fill="${/--avatar-5: (#[0-9A-F]{6});/.exec(tokens)![1]}"/>`)
    const lids = [...FACE.matchAll(/<rect class="avatar-lid" ([^>]*)><\/rect>/g)].map(match => `<rect ${match[1]} fill="${/--paper: (#[0-9A-F]{6});/.exec(tokens)![1]}"/>`)
    expect(lids).toEqual(['<rect x="34" y="35" width="12" height="22" rx="6" fill="#FFFFFF"/>', '<rect x="54" y="35" width="12" height="22" rx="6" fill="#FFFFFF"/>'])
    for (const lid of lids) expect(icon).toContain(lid)
    expect(icon).not.toMatch(/rotate|skew|matrix|transform/)
  })

  it('moves by its state alone: one set of endless loops runs in every state, a state only sets a pose and amplitudes that ease in, a state that changes is marked so its one-off reaction plays then and not when a room opens, and reduced motion leaves a still face per state', () => {
    const css = readFileSync(join(SRC, 'answer.css'), 'utf8')
    const lines = css.split('\n')
    for (const state of BOT_STATES.filter(state => state !== 'idle')) expect(css, state).toMatch(new RegExp(`\\n\\.avatar\\[data-state='${state}'\\] `))
    for (const rule of lines.filter(line => line.includes('[data-state=') && /\.avatar-(?:body|hop|gaze|scan|eyes|lid)\b/.test(line.slice(0, line.indexOf('{'))))) expect(rule, 'a state swaps a loop').toBe('')
    for (const rule of lines.filter(line => /^\.avatar\[data-state='\w+'\] \.avatar-look \{/.test(line))) expect(rule).toMatch(/\{ (?:transform: translate\(-?\d+%, -?\d+%\) scale\(1, var\(--avatar-lid\)\)|opacity: 0); \}$/)
    for (const rule of lines.filter(line => /^\.avatar\[data-state='\w+'\] \{/.test(line))) expect(rule.replace(/ animation: avatar-nudge [^;]+;/, '')).toMatch(/^[^{]+\{(?: --avatar-(?:lid|wander|busy): [\d.]+;)+ \}$/)
    for (const loop of ['avatar-breathe', 'avatar-bob', 'avatar-gaze', 'avatar-scan', 'avatar-blink']) expect(lines.filter(line => line.startsWith('.avatar') && line.includes(`${loop} var`)), loop).toHaveLength(1)
    for (const loop of ['avatar-breathe', 'avatar-gaze', 'avatar-blink']) expect(css).toMatch(new RegExp(`${loop} var\\([^)]+\\) var\\(--ease[\\w-]*\\) var\\(--avatar-delay\\) infinite`))
    for (const once of ['avatar-shake', 'avatar-cheer', 'avatar-perk']) for (const rule of lines.filter(line => line.includes(`${once} var`))) expect(rule, once).toContain("[data-motion='react']")
    for (const rule of lines.filter(line => line.startsWith('.avatar') && /animation|transition/.test(line))) expect(rule.replace(/var\(--[\w-]+\)/g, ''), rule).not.toMatch(/\d(?:ms|s)\b/)
    expect(css).toMatch(/\n\.avatar \.avatar-gaze \{ width: calc\(var\(--avatar-wander\) \* var\(--avatar-air\) \* 1cqw\); height: calc\(var\(--avatar-wander\) \* var\(--avatar-air\) \* 1cqh\); animation: [^;]+; transition: width var\(--motion-avatar-pose\) var\(--ease-in-out\), height var\(--motion-avatar-pose\) var\(--ease-in-out\); \}/)
    expect(css).toMatch(/\n\.avatar \.avatar-scan \{ width: calc\(var\(--avatar-busy\) \* 1cqw\); animation: [^;]+; transition: width var\(--motion-avatar-pose\) var\(--ease-in-out\); \}/)
    expect(css).toMatch(/\n\.avatar \.avatar-hop \{ height: calc\(var\(--avatar-busy\) \* var\(--avatar-bob\)\); animation: [^;]+; transition: height var\(--motion-avatar-pose\) var\(--ease-in-out\); \}/)
    expect(css).toContain('.avatar .avatar-look { transform-origin: var(--avatar-eye); transform: scale(1, var(--avatar-lid)); }')
    expect(css).toMatch(/\n\.avatar \{[^}]*--avatar-lid: 1; --avatar-wander: 1; --avatar-busy: 0;/)
    for (const loop of ['avatar-breathe', 'avatar-bob', 'avatar-gaze', 'avatar-scan', 'avatar-blink']) {
      const frames = lines.find(line => line.startsWith(`@keyframes ${loop} {`))!
      for (const value of frames.match(/transform: [^;}]+/g)!) expect(value, `${loop} keyframes hold plain values the compositor can run`).toMatch(/^transform: (?:(?:translate|translateY|scale)\((?:-?[\d.]+%?(?:, )?)+\) ?)+$/)
    }
    expect(css).not.toMatch(/animation-composition|@property --avatar/)
    const html = character('bot-x')
    for (const part of ['avatar-body', 'avatar-hop', 'avatar-look', 'avatar-gaze', 'avatar-scan']) expect(html, `${part} is a box of its own`).toMatch(new RegExp(`<span class="${part}"`))
    expect(html).toMatch(/<span class="avatar-scan"><svg class="avatar-eyes"/)
    expect(css).toContain(".avatar[data-state='blocked'] .avatar-bang { opacity: 1; }")
    expect(css).toContain('.avatar .avatar-eyes { transform-origin: var(--avatar-eye); animation: avatar-blink ')
    expect(readFileSync(join(SRC, 'motion.css'), 'utf8')).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\*[^{]*\{ animation: none !important; transition: none !important; \}/)
    const still = BOT_STATES.map(state => `${/--avatar-lid: ([\d.]+)/.exec(lines.find(line => line.startsWith(`.avatar[data-state='${state}'] {`)) ?? '')?.[1] ?? 1}|${lines.find(line => line.startsWith(`.avatar[data-state='${state}'] .avatar-look`)) ?? 'rest'}`)
    expect(new Set(still).size, 'six still faces under reduced motion').toBe(BOT_STATES.length)
    const quiet = render({ name: '', state: 'working' })
    expect(quiet).toContain('data-state="working"')
    expect(quiet).not.toContain('data-motion')
    expect(renderToStaticMarkup(createElement(Avatar, { name: '', seed: 'bot-x', size: 40 }))).toContain('data-state="idle"')
  })

  it('keeps both upright eyes at least 4 units inside the body for every shape, every eye anchor and every pose the motion can reach, and the brand mark at rest', () => {
    const css = readFileSync(join(SRC, 'answer.css'), 'utf8')
    const frame = (name: string) => css.slice(css.indexOf(`@keyframes ${name} {`), css.indexOf('\n', css.indexOf(`@keyframes ${name} {`)))
    const gaze = [...frame('avatar-gaze').matchAll(/translate\((-?\d+)%, (-?\d+)%\)/g)].map(match => [Number(match[1]) / 100, Number(match[2]) / 100])
    const scan = [...frame('avatar-scan').matchAll(/translate\((-?\d+)%, 0%\)/g)].map(match => Number(match[1]) / 100).filter(step => step !== 0)
    expect(gaze.length).toBeGreaterThanOrEqual(4)
    expect(scan.length).toBe(2)
    const value = (state: string, name: string, rest: number) => Number(new RegExp(`\\.avatar\\[data-state='${state}'\\] \\{[^}]*${name}: ([\\d.]+)`).exec(css)?.[1] ?? rest)
    const poses = BOT_STATES.filter(state => state !== 'blocked').flatMap(state => {
      const [x, y] = (/translate\((-?\d+)%, (-?\d+)%\)/.exec(new RegExp(`\\.avatar\\[data-state='${state}'\\] \\.avatar-look \\{[^}]*`).exec(css)?.[0] ?? '')?.slice(1) ?? [0, 0]).map(Number) as [number, number]
      const wander = value(state, '--avatar-wander', 1), busy = value(state, '--avatar-busy', 0)
      return gaze.flatMap(([gx, gy]) => [0, ...scan].map(sx => [x! + gx! * wander + sx * busy, y! + gy! * wander]))
    })
    expect(poses.length).toBeGreaterThanOrEqual(25)
    for (const [shape, d] of AVATAR_SHAPES.entries()) {
      const body = outline(d)
      expect(AVATAR_EYES[shape]!.length, `shape ${shape} anchors`).toBeGreaterThanOrEqual(1)
      for (const [x, y] of AVATAR_EYES[shape]!) for (const [dx, dy] of poses) for (const cx of [x - 10, x + 10]) {
        expect(clearance(body, pill(cx + dx!, y + dy!)), `shape ${shape} eye [${x},${y}] pose [${dx},${dy}]`).toBeGreaterThanOrEqual(4)
      }
    }
    const used = new Set(Array.from({ length: 400 }, (_, n) => `${avatarShape(`bot-${n}`)}:${/<rect class="avatar-lid" x="([\d.]+)" y="([\d.]+)"/.exec(character(`bot-${n}`))!.slice(1).join(',')}`))
    expect(used.size, 'every anchor is in use').toBe(AVATAR_EYES.flat().length)
    const mark = [...FACE.matchAll(/<rect class="avatar-lid" x="([\d.]+)" y="([\d.]+)"/g)].map(match => [Number(match[1]) + 6, Number(match[2]) + 11])
    expect(mark).toEqual([[40, 46], [60, 46]])
    for (const [cx, cy] of mark) expect(clearance(outline(AVATAR_SHAPES[avatarShape('')]), pill(cx!, cy!)), 'brand mark at rest').toBeGreaterThanOrEqual(4)
  })

  it('blinks like a person: fast close, a short shut, a slower open, never past open, at an irregular rhythm with a double blink, and each bot on its own pace and phase', () => {
    const css = readFileSync(join(SRC, 'answer.css'), 'utf8'), tokens = readFileSync(join(SRC, 'tokens.css'), 'utf8')
    const life = Number(/--motion-avatar-life: (\d+)ms;/.exec(tokens)![1])
    const paces = [...css.matchAll(/\.avatar\[data-beat='(\d+)'\] \{ --avatar-phase: ([\d.]+); --avatar-pace: ([\d.]+); \}/g)].map(match => ({ beat: Number(match[1]), phase: Number(match[2]), pace: Number(match[3]) }))
    expect(paces.map(beat => beat.beat)).toEqual(Array.from({ length: 12 }, (_, n) => n))
    expect(new Set(paces.map(beat => beat.pace)).size).toBe(12)
    expect(new Set(paces.map(beat => beat.phase)).size).toBe(12)
    for (const { pace, phase } of paces) { expect(pace).toBeGreaterThanOrEqual(0.88); expect(pace).toBeLessThanOrEqual(1.14); expect(phase).toBeLessThan(1) }
    const beats = new Set(Array.from({ length: 200 }, (_, n) => /data-beat="(\d+)"/.exec(render({ seed: `bot-${n}` }))![1]))
    expect(beats.size, '200 bots use all 12 beats').toBe(12)
    const blink = css.slice(css.indexOf('@keyframes avatar-blink {'), css.indexOf('\n', css.indexOf('@keyframes avatar-blink {')))
    const keys = [...blink.matchAll(/((?:[\d.]+%, )*[\d.]+%) \{ ([^}]+) \}/g)].map(match => ({ at: match[1]!.split(', ').map(parseFloat), body: match[2]! }))
    expect(keys).toHaveLength(3)
    const [open, shut, lift] = keys as [typeof keys[0], typeof keys[0], typeof keys[0]]
    for (const { body } of keys) expect([...body.matchAll(/scale\(([\d.]+), ([^)]+)\)/g)].every(match => Number(match[2]) <= 1)).toBe(true)
    expect(lift.body).toContain('animation-timing-function: var(--ease-lid-open)')
    expect(css).toContain('avatar-blink var(--avatar-life) var(--ease-lid-close)')
    const starts = shut.at.map(at => Math.max(...open.at.filter(o => o < at)))
    expect(starts.length).toBeGreaterThanOrEqual(5)
    for (const [index, start] of starts.entries()) {
      const closed = shut.at[index]!, opened = lift.at[index]!, back = Math.min(...open.at.filter(o => o > opened))
      for (const pace of [0.88, 1.14]) {
        const ms = (span: number) => span / 100 * life * pace
        expect(ms(closed - start), 'closing').toBeLessThanOrEqual(100)
        expect(ms(opened - closed), 'shut').toBeGreaterThanOrEqual(30)
        expect(ms(opened - closed), 'shut').toBeLessThanOrEqual(60)
        expect(ms(back - opened), 'opening').toBeGreaterThanOrEqual(1.5 * ms(closed - start))
      }
    }
    const gaps = starts.slice(1).map((start, index) => start - starts[index]!).concat(100 - starts.at(-1)! + starts[0]!)
    expect(Math.min(...gaps) / 100 * life, 'a double blink').toBeLessThan(700)
    const plain = gaps.filter(gap => gap / 100 * life >= 700)
    expect(Math.max(...plain) / Math.min(...plain), 'blinks are not a metronome').toBeGreaterThanOrEqual(1.5)
  })

  it('moves the eyes in quick jumps with still holds between, hides the three larger jumps behind a blink, scans while working, and stills the gaze and breath where they cannot move a whole pixel', () => {
    const css = readFileSync(join(SRC, 'answer.css'), 'utf8'), tokens = readFileSync(join(SRC, 'tokens.css'), 'utf8')
    const life = Number(/--motion-avatar-life: (\d+)ms;/.exec(tokens)![1]), scanMs = Number(/--motion-avatar-scan: (\d+)ms;/.exec(tokens)![1])
    const keysOf = (name: string) => {
      const text = css.slice(css.indexOf(`@keyframes ${name} {`), css.indexOf('\n', css.indexOf(`@keyframes ${name} {`)))
      return [...text.matchAll(/((?:[\d.]+%, )*[\d.]+%) \{ transform: ([^}]+); \}/g)].flatMap(match => match[1]!.split(', ').map(at => ({ at: parseFloat(at), pose: match[2]! }))).sort((a, b) => a.at - b.at)
    }
    const segments = (name: string) => { const keys = keysOf(name); return keys.slice(1).map((to, index) => ({ from: keys[index]!, to })) }
    const moves = (name: string) => segments(name).filter(({ from, to }) => from.pose !== to.pose)
    const holds = (name: string) => segments(name).filter(({ from, to }) => from.pose === to.pose)
    for (const pace of [0.88, 1.14]) {
      for (const { from, to } of moves('avatar-gaze')) expect((to.at - from.at) / 100 * life * pace, `gaze jump at ${from.at}%`).toBeLessThanOrEqual(140)
      for (const { from, to } of moves('avatar-scan')) expect((to.at - from.at) / 100 * scanMs, `scan jump at ${from.at}%`).toBeLessThanOrEqual(140)
    }
    const stills = holds('avatar-gaze').map(({ from, to }) => (to.at - from.at) / 100 * life * 0.88).filter(ms => ms > 0)
    expect(stills.filter(ms => ms < 1000), 'one short glance at most').toHaveLength(1)
    const blink = css.slice(css.indexOf('@keyframes avatar-blink {'), css.indexOf('\n', css.indexOf('@keyframes avatar-blink {')))
    const shut = blink.split(' { ')[2]!.split(' } ')[1]!.split(', ').map(parseFloat)
    const covered = moves('avatar-gaze').filter(({ from, to }) => shut.some(at => from.at < at && at < to.at))
    expect(covered.length, 'three larger jumps behind a blink').toBeGreaterThanOrEqual(3)
    for (const size of [12, 20]) expect(css).toMatch(new RegExp(`\\.avatar\\[data-size='${size}'\\] \\{[^}]*--avatar-air: 0;`))
    expect(css).toContain(".avatar:is([data-size='12'], [data-size='20']) .avatar-body { animation: none; }")
    for (const size of [12, 20, 28, 40, 72]) {
      const bob = Number(new RegExp(`\\.avatar\\[data-size='${size}'\\] \\{[^}]*--avatar-bob: ([\\d.]+)cqh;`).exec(css)?.[1] ?? /\n\.avatar \{[^}]*--avatar-bob: ([\d.]+)cqh;/.exec(css)![1])
      expect(bob * size / 100, `${size}px bob`).toBeGreaterThanOrEqual(1)
    }
  })

  it('takes the default face from one drawing in one component everywhere: the main process, preload and shared code draw none, and nothing else holds a face', () => {
    const app = join(SRC, '../..'), avatar = join('components', 'Avatar.tsx')
    const named = sources(app).filter(file => /mascot|assets\/avatar|viewBox="0 0 100 100"/i.test(readFileSync(file, 'utf8')))
    expect(named.map(file => file.slice(app.length + 1))).toEqual([join('renderer/src', avatar)])
    const source = readFileSync(join(SRC, avatar), 'utf8')
    expect(source.match(/<path|<svg/g)).toEqual(['<svg', '<path', '<svg'])
    expect(source.match(/\bface\(/g)).toHaveLength(2)
    expect(source).toContain("export const BotMark = ({ size }: { size: number }) => face('bot-mark', size, '')")
    expect(FACE).toMatch(/^<span class="avatar-body bot-mark" style="width:15px;height:15px;--avatar-eye:50% 50.4%" aria-hidden="true" data-art="true">/)
    const marks = sources(SRC).filter(file => /className="bot-mark"|'bot-mark'/.test(readFileSync(file, 'utf8')))
    expect(marks.map(file => file.slice(SRC.length + 1))).toEqual([avatar])
  })

  it('falls back to the initial on its colour when the image does not load, and tries again when the image changes', () => {
    const source = readFileSync(join(SRC, 'components/Avatar.tsx'), 'utf8')
    expect(source).toContain('const [failed, setFailed] = useState<string>()')
    expect(source).toContain('const shown = image === failed ? undefined : image')
    expect(source).toContain('onError={() => setFailed(shown)}')
    expect(source).toContain('data-hue={hue ?? avatarHue(seed)}')
    expect(render({ image: undefined })).toContain('>도</span>')
  })

  it('draws every avatar through the one component, and keeps no old avatar or icon art in the repo', () => {
    const tracked = execFileSync('git', ['ls-files'], { cwd: join(SRC, '../../../../..'), encoding: 'utf8' }).split('\n')
    expect(tracked.filter(file => /(?:^|[/_.-])orb(?:[/_.-]|$)|engram-chars|bot-avatar\.css|BotOrb|BotAvatar|orbWave/.test(file) && !file.includes('/e2e/') && !file.includes('/test/'))).toEqual([])
    expect(tracked.filter(file => /\.(png|jpe?g|gif|webp|svg|icns|ico)$/.test(file) && file.startsWith('apps/desktop/') && !file.includes('/fixtures/')).sort()).toEqual([
      ...['128x128', '128x128@2x', '16x16', '16x16@2x', '256x256', '256x256@2x', '32x32', '32x32@2x', '512x512', '512x512@2x'].map(size => `apps/desktop/build/Engram.xcassets/AppIcon.appiconset/icon_${size}.png`),
      'apps/desktop/build/icon.icns', 'apps/desktop/build/icon.ico', 'apps/desktop/build/icon.png', 'apps/desktop/build/icon.svg',
    ])
    expect(readFileSync(join(SRC, '../../../build/icon.svg'), 'utf8')).not.toMatch(/#4B8DF8|#1C1C1E/i)
    const outside = sources(SRC).filter(file => !file.endsWith(join('components', 'Avatar.tsx')))
    const drawn = outside.filter(file => /className=(?:"|\{`|\{')avatar[\s"'`]|assets\/avatar|mascot/i.test(readFileSync(file, 'utf8')))
    expect(drawn.map(file => file.slice(SRC.length + 1))).toEqual([])
    const readers = outside.filter(file => file.endsWith('.tsx')).flatMap(file => readFileSync(file, 'utf8').split('\n').filter(line => /<img\b/.test(line) && /avatar/i.test(line)).map(() => file.slice(SRC.length + 1)))
    expect(readers).toEqual([])
    const styled = outside.filter(file => file.endsWith('.css') && !file.endsWith('answer.css')).flatMap(file => (readFileSync(file, 'utf8').match(/^[^{\n]*\.avatar\b[^{\n]*\{[^}]*\}/gm) ?? []).filter(rule => /background|border-radius|color|content/.test(rule.slice(rule.indexOf('{')))))
    expect(styled).toEqual([])
  })

  it('leaves a stored character as data: core still resolves it, the renderer never reads it', () => {
    expect(resolveCharacter('bot-x', { character: 'orb-teal' })).toBe('orb-teal')
    const users = sources(SRC).filter(file => /bot-character|resolveCharacter|avatarCharacter/.test(readFileSync(file, 'utf8')))
    expect(users).toEqual([])
  })

  it('leaves no orb, wave or avatar art module in the renderer', () => {
    const hits = sources(SRC).flatMap(file => (readFileSync(file, 'utf8').match(/[\w-]*(?:(?<![a-z])orb|Orb)(?![a-z])[\w-]*/g) ?? []).map(word => `${file.slice(SRC.length + 1)}: ${word}`))
    expect(hits).toEqual([])
    const names = sources(SRC).map(file => file.slice(SRC.length + 1))
    for (const gone of ['components/BotOrb.tsx', 'components/BotAvatar.tsx', 'lib/orbWave.ts', 'lib/botAvatar.ts', 'list/Face.tsx', 'bot-orb.css', 'bot-avatar.css']) expect(names).not.toContain(gone)
  })

  it('is one small component whose only state is the image that failed and the state it last drew: motion is CSS alone, with no effect, timer or observer', () => {
    const source = readFileSync(join(SRC, 'components/Avatar.tsx'), 'utf8')
    expect(source).not.toMatch(/useEffect|useLayoutEffect|useRef|requestAnimationFrame|setInterval|setTimeout|Observer|<canvas|animate\(/)
    expect(source.match(/useState/g)).toHaveLength(3)
    expect(source.match(/^import /gm)).toHaveLength(3)
    expect(source.split('\n').length).toBeLessThan(64)
  })

  it('styles every size and hue from tokens, a picture or an initial as a circle, with no gradient, shadow, border or literal colour', () => {
    const css = readFileSync(join(SRC, 'answer.css'), 'utf8')
    const rules = css.split('\n').filter(line => line.startsWith('.avatar'))
    expect(rules.find(line => line.startsWith('.avatar {'))).toMatch(/border-radius: 50%;/)
    for (const size of SIZES) expect(css).toContain(`.avatar[data-size='${size}'] { width: ${size}px; height: ${size}px;`)
    for (let hue = 0; hue < AVATAR_HUES; hue++) expect(css).toContain(`.avatar[data-hue='${hue}'] { background: var(--avatar-${hue}); color: var(--avatar-ink-${hue}); }`)
    expect(rules.join('\n')).not.toMatch(/gradient|box-shadow|border:|#[0-9a-f]{3,8}\b/i)
    for (const rule of rules.filter(line => line.includes('transition'))) expect(rule.slice(rule.indexOf('transition')).match(/var\(--motion[\w-]*\)/g)!.every(token => token === 'var(--motion-avatar-pose)'), rule).toBe(true)
  })

  it('gives one bot the same colour in its list row, its room chip, its bubbles and its empty room, because each passes the bot\'s id as the seed', () => {
    const read = (file: string) => readFileSync(join(SRC, file), 'utf8')
    expect(read('list/ListWindow.tsx')).toContain('<Avatar name={row.name} seed={row.room}')
    expect(read('list/Sheets.tsx')).toContain('<Avatar name={row.name} seed={row.room}')
    expect(read('views/RoomView.tsx')).toContain('<Avatar name={row.name} seed={row.room}')
    expect(read('views/RoomView.tsx')).toMatch(/const self: Speaker \| undefined = bot \? \{ id: bot\.id, /)
    expect(read('components/BotMessages.tsx')).toContain('<Avatar name={speaker.name} seed={speaker.id}')
    expect(read('components/BotEmpty.tsx')).toContain('<Avatar name={bot.name} seed={bot.id}')
    const hues = [20, 28, 40, 72].map(size => /data-hue="(\d)"/.exec(render({ seed: 'bot-shared', size: size as 20 | 28 | 40 | 72 }))![1])
    expect(new Set(hues).size).toBe(1)
  })

  it('sizes the initial to sit inside its circle at every size', () => {
    const css = readFileSync(join(SRC, 'answer.css'), 'utf8')
    const share = Number(/\n\.avatar-initial \{ font-size: (\d+)cqh; \}/.exec(css)?.[1]), small = Number(/\n\.avatar:is\(\[data-size='12'\], \[data-size='20'\]\) > \.avatar-initial \{ font-size: (\d+)cqh; \}/.exec(css)?.[1])
    expect(css).toContain("\n.avatar[data-face='initial'] { container-type: size; }")
    for (const size of SIZES) {
      const font = size * (size <= 20 ? small : share) / 100
      expect(font, `${size}px`).toBeGreaterThanOrEqual(10)
      expect(font / size, `${size}px`).toBeLessThanOrEqual(0.5)
      expect(font / size, `${size}px`).toBeGreaterThanOrEqual(0.4)
    }
    expect(css).toMatch(/\.avatar \{[^}]*overflow: hidden;[^}]*line-height: 1\.5;/)
  })

  it('keeps each initial readable on its fill in both themes', () => {
    const tokens = readFileSync(join(SRC, 'tokens.css'), 'utf8')
    for (const theme of ['light', 'dark']) {
      const start = tokens.indexOf(`[data-theme='${theme}'] {`), block = tokens.slice(start, tokens.indexOf('\n}', start))
      for (let hue = 0; hue < AVATAR_HUES; hue++) {
        const fill = new RegExp(`--avatar-${hue}: (#[0-9A-F]{6});`).exec(block)?.[1], ink = new RegExp(`--avatar-ink-${hue}: (#[0-9A-F]{6});`).exec(block)?.[1]
        expect(fill && ink, `${theme} ${hue}`).toBeTruthy()
        expect(contrastRatio(rgba(ink!), [rgba(fill!)])!, `${theme} hue ${hue}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })
})
