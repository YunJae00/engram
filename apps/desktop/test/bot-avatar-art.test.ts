import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { CHARACTERS, ORBS, resolveCharacter } from '../../../packages/core/src/bot-character.js'
import { contrastRatio, type Rgba } from '../e2e/visual/spec.js'
import { Avatar, AVATAR_HUES, AVATAR_SHAPES, BotMark, MASCOT, avatarFace, avatarHue, avatarShape } from '../src/renderer/src/components/Avatar.js'
import { BOT_STATES } from '../src/shared/bot-state.js'

const SRC = join(__dirname, '../src/renderer/src')
const SIZES = [20, 28, 40, 72] as const
const PIXEL = 'data:image/png;base64,iVBORw0KGgo='

const FACE = renderToStaticMarkup(createElement(BotMark, { size: 15 })).replace(' class="bot-mark" width="15" height="15"', '')
const esc = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const opening = (face: string, size: number, hue: number | string = avatarHue('bot-x'), state = 'idle') => `<span class="avatar" data-face="${face}" data-size="${size}" data-hue="${hue}" data-state="${state}" data-beat="[0-5]" aria-hidden="true">`
const exact = (html: string) => new RegExp(`^${esc(html).replace(esc('data-beat="[0-5]"'), 'data-beat="[0-5]"')}$`)
const character = (seed: string) => /<svg[\s\S]*<\/svg>/.exec(renderToStaticMarkup(createElement(Avatar, { name: '', seed, size: 40 })))![0]
type Props = Partial<Parameters<typeof Avatar>[0]>
const render = (props: Props = {}) => renderToStaticMarkup(createElement(Avatar, { name: '도윤', seed: 'bot-x', size: 40, ...props }))
const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory() ? sources(join(dir, entry.name)) : /\.(ts|tsx|css)$/.test(entry.name) ? [join(dir, entry.name)] : [])
const rgba = (hex: string): Rgba => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16), 1]

describe('avatar', () => {
  it('is an image or an initial at every size, and never a canvas, a drawn wave or a gradient', () => {
    for (const size of SIZES) {
      const initial = render({ size })
      expect(initial).toMatch(exact(`${opening('initial', size)}도</span>`))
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

  it('draws each bot as its own character: a solid shape and two eye pills from the bot\'s seed, in its coat, with the thinking dots and the alert mark it turns into; no stroke, gradient or literal colour', () => {
    const seeds = Array.from({ length: 200 }, (_, n) => `bot-${n}`)
    for (const seed of seeds.slice(0, 40)) {
      const svg = character(seed)
      expect(svg).toMatch(/^<svg viewBox="0 0 100 100" aria-hidden="true" data-art="true"><g class="avatar-body"><path class="avatar-coat" d="[^"]+"><\/path><g class="avatar-look"><g class="avatar-lids">(<rect x="[\d.]+" y="[\d.]+" width="12" height="22" rx="6" transform="rotate\(12 [\d.]+ [\d.]+\)"><\/rect>){2}<\/g><\/g><g class="avatar-dots">(<circle cx="\d+" cy="52" r="7"><\/circle>){3}<\/g><g class="avatar-bang"><rect [^>]+><\/rect><circle [^>]+><\/circle><\/g><\/g><\/svg>$/)
      expect(svg).toContain(`d="${AVATAR_SHAPES[avatarShape(seed)]}"`)
      expect(svg).not.toMatch(/#[0-9a-f]{3,8}\b|stroke|gradient|fill=/i)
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
    expect(css).toContain('.avatar-lids, .avatar-dots, .avatar-bang { fill: var(--paper); }')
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
    const lids = [...FACE.matchAll(/<rect ([^>]*transform[^>]*)><\/rect>/g)].map(match => `<rect ${match[1]} fill="${/--paper: (#[0-9A-F]{6});/.exec(tokens)![1]}"/>`)
    expect(lids).toHaveLength(2)
    for (const lid of lids) expect(icon).toContain(lid)
  })

  it('moves by its state alone: each of the six states has its own motion from tokens, a state that changes is marked so its one-off reaction plays then and not when a room opens, and reduced motion leaves a still face per state', () => {
    const css = readFileSync(join(SRC, 'answer.css'), 'utf8')
    for (const state of BOT_STATES) expect(css, state).toMatch(new RegExp(`\\.avatar\\[data-state='${state}'\\][^{]*\\{[^}]*animation: avatar-[a-z]+ var\\(--motion-avatar-`))
    for (const once of ['avatar-shake', 'avatar-cheer']) for (const rule of css.split('\n').filter(line => line.includes(`${once} var`))) expect(rule, once).toContain("[data-motion='react']")
    for (const rule of css.split('\n').filter(line => line.startsWith('.avatar') && line.includes('animation'))) expect(rule.replace(/var\(--[\w-]+\)/g, ''), rule).not.toMatch(/\d(?:ms|s)\b/)
    expect(css).toContain(".avatar[data-state='waiting'] .avatar-lids { animation: none; transform: scaleY(0.3); }")
    expect(css).toContain(".avatar[data-state='thinking'] .avatar-dots { opacity: 1; }")
    expect(css).toContain(".avatar[data-state='blocked'] .avatar-bang { opacity: 1; }")
    expect(readFileSync(join(SRC, 'motion.css'), 'utf8')).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\*[^{]*\{ animation: none !important; transition: none !important; \}/)
    const quiet = render({ name: '', state: 'working' })
    expect(quiet).toContain('data-state="working"')
    expect(quiet).not.toContain('data-motion')
    expect(renderToStaticMarkup(createElement(Avatar, { name: '', seed: 'bot-x', size: 40 }))).toContain('data-state="idle"')
  })

  it('takes the default face from one drawing in one component everywhere: the main process, preload and shared code draw none, and nothing else holds a face', () => {
    const app = join(SRC, '../..'), avatar = join('components', 'Avatar.tsx')
    const named = sources(app).filter(file => /mascot|assets\/avatar|viewBox="0 0 100 100"/i.test(readFileSync(file, 'utf8')))
    expect(named.map(file => file.slice(app.length + 1))).toEqual([join('renderer/src', avatar)])
    const source = readFileSync(join(SRC, avatar), 'utf8')
    expect(source.match(/<path|<svg/g)).toEqual(['<svg', '<path'])
    expect(source.match(/\bface\(/g)).toHaveLength(2)
    expect(source).toContain("export const BotMark = ({ size }: { size: number }) => face('bot-mark', size, '')")
    expect(renderToStaticMarkup(createElement(BotMark, { size: 15 }))).toBe(FACE.replace('<svg ', '<svg class="bot-mark" width="15" height="15" '))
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
    expect(rules.join('\n')).not.toMatch(/transition|gradient|box-shadow|border:|#[0-9a-f]{3,8}\b/i)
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
    for (const size of SIZES) {
      const font = Number(new RegExp(`\\.avatar\\[data-size='${size}'\\] \\{[^}]*font-size: (\\d+)px;`).exec(css)?.[1])
      expect(font, `${size}px`).toBeGreaterThanOrEqual(10)
      expect(font / size, `${size}px`).toBeLessThanOrEqual(0.5)
      expect(font / size, `${size}px`).toBeGreaterThanOrEqual(0.4)
    }
    expect(css).toMatch(/\.avatar \{[^}]*overflow: hidden;[^}]*line-height: 1;/)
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
