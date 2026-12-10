import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { resolveCharacter } from '../../../packages/core/src/bot-character.js'
import { contrastRatio, type Rgba } from '../e2e/visual/spec.js'
import { Avatar, AVATAR_HUES, MASCOT, avatarFace, avatarHue } from '../src/renderer/src/components/Avatar.js'

const SRC = join(__dirname, '../src/renderer/src')
const SIZES = [20, 28, 40, 72] as const
const PIXEL = 'data:image/png;base64,iVBORw0KGgo='

type Props = Partial<Parameters<typeof Avatar>[0]>
const render = (props: Props = {}) => renderToStaticMarkup(createElement(Avatar, { name: '도윤', seed: 'bot-x', size: 40, ...props }))
const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory() ? sources(join(dir, entry.name)) : /\.(ts|tsx|css)$/.test(entry.name) ? [join(dir, entry.name)] : [])
const rgba = (hex: string): Rgba => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16), 1]

describe('avatar', () => {
  it('is an image or an initial at every size, and never a canvas, a drawn wave or a gradient', () => {
    for (const size of SIZES) {
      const initial = render({ size })
      expect(initial).toBe(`<span class="avatar" data-size="${size}" data-hue="${avatarHue('bot-x')}" aria-hidden="true">도</span>`)
      const image = render({ size, image: PIXEL })
      expect(image).toBe(`<span class="avatar" data-size="${size}" aria-hidden="true"><img src="${PIXEL}" alt="" draggable="false"/></span>`)
      for (const html of [initial, image]) expect(html).not.toMatch(/<canvas|<svg|<path|gradient|data-motion|data-character/)
    }
  })

  it('shows the first grapheme of the name, a Latin letter as a capital, and the mascot for a bot with no name yet', () => {
    expect(render({ name: ' 서연' })).toContain('>서</span>')
    expect(render({ name: 'mina' })).toContain('>M</span>')
    expect(render({ name: '😀 Joy' })).toContain('>😀</span>')
    for (const name of ['', '   ']) {
      const blank = render({ name, size: 72 })
      expect(blank).toBe(`<span class="avatar" data-size="72" data-hue="${avatarHue('bot-x')}" aria-hidden="true"><img src="${MASCOT}" alt="" draggable="false"/></span>`)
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

  it('draws a bot\'s own picture only as a small PNG or JPEG data address, a preset as the mascot on its tint, and the mascot for anything else', () => {
    expect(avatarFace({ image: PIXEL })).toEqual({ image: PIXEL })
    expect(avatarFace({ image: 'data:image/jpeg;base64,/9j/4AAQ' })).toEqual({ image: 'data:image/jpeg;base64,/9j/4AAQ' })
    for (const other of [{ image: 'avatars/a.png' }, { image: 'https://example.com/a.png' }, { image: 'javascript:alert(1)' }, { image: 'data:image/svg+xml;base64,PHN2Zz4=' }, { image: 'data:image/png;base64,iVBO"/><script>' }, { image: `data:image/jpeg;base64,${'A'.repeat(9_000)}` }, { image: 7 }, { tint: 8 }, { tint: -1 }, { tint: '2' }, { character: 'orb-teal' }, { body: 1, face: 2, accessory: 3, palette: 4 }, null, undefined, 'x']) expect(avatarFace(other), JSON.stringify(other)).toEqual({ image: MASCOT })
    expect(MASCOT).toMatch(/assets\/avatar\/mascot\.svg$/)
    for (const size of SIZES) expect(render({ size, ...avatarFace(undefined) })).toBe(`<span class="avatar" data-size="${size}" aria-hidden="true"><img src="${MASCOT}" alt="" draggable="false"/></span>`)
    for (let tint = 0; tint < AVATAR_HUES; tint++) {
      expect(avatarFace({ tint })).toEqual({ image: MASCOT, hue: tint })
      expect(render({ ...avatarFace({ tint }) })).toBe(`<span class="avatar" data-size="40" data-hue="${tint}" aria-hidden="true"><img src="${MASCOT}" alt="" draggable="false"/></span>`)
    }
  })

  it('ships the mascot as one flat drawing: a charcoal line and a white fill on no background, so the circle behind it comes from a token', () => {
    const svg = readFileSync(join(SRC, 'assets/avatar/mascot.svg'), 'utf8')
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 512 512">\n/)
    expect([...new Set(svg.match(/<\w+/g))].sort()).toEqual(['<polygon', '<svg'])
    expect([...new Set([...svg.matchAll(/fill="([^"]+)"/g)].map(match => match[1]))].sort()).toEqual(['#45423C', '#FFFFFF'])
    expect(readFileSync(join(SRC, '../../../build/icon.svg'), 'utf8')).toContain('fill="#45423C"')
    const reach = [...svg.matchAll(/points="([^"]+)"/g)].flatMap(match => match[1]!.split(' ').map(pair => Math.hypot(Number(pair.split(',')[0]) - 256, Number(pair.split(',')[1]) - 256)))
    expect(Math.max(...reach), 'the whole figure sits inside the circle').toBeLessThan(246)
    expect(Math.max(...reach), 'and fills it').toBeGreaterThan(200)
    const css = readFileSync(join(SRC, 'answer.css'), 'utf8'), tokens = readFileSync(join(SRC, 'tokens.css'), 'utf8')
    expect(css).toMatch(/\n\.avatar \{[^}]*background: var\(--avatar-bg\);/)
    for (const theme of ['light', 'dark']) expect(tokens, theme).toMatch(new RegExp(`\\[data-theme='${theme}'\\] \\{[^}]*--avatar-bg: #[0-9A-F]{6};`))
  })

  it('falls back to the initial on its colour when the image does not load, and tries again when the image changes', () => {
    const source = readFileSync(join(SRC, 'components/Avatar.tsx'), 'utf8')
    expect(source).toContain('const [failed, setFailed] = useState<string>()')
    expect(source).toContain('const shown = image === failed ? undefined : image')
    expect(source).toContain('onError={() => setFailed(shown)}')
    expect(source).toContain('data-hue={shown ? hue : avatarHue(seed)}')
    expect(render({ image: undefined })).toContain('>도</span>')
  })

  it('draws every avatar through the one component, and keeps no old avatar or icon art in the repo', () => {
    const tracked = execFileSync('git', ['ls-files'], { cwd: join(SRC, '../../../../..'), encoding: 'utf8' }).split('\n')
    expect(tracked.filter(file => /(?:^|[/_.-])orb(?:[/_.-]|$)|engram-chars|bot-avatar\.css|BotOrb|BotAvatar|orbWave/.test(file) && !file.includes('/e2e/') && !file.includes('/test/'))).toEqual([])
    expect(tracked.filter(file => /\.(png|jpe?g|gif|webp|svg|icns|ico)$/.test(file) && file.startsWith('apps/desktop/') && !file.includes('/fixtures/')).sort()).toEqual([
      ...['128x128', '128x128@2x', '16x16', '16x16@2x', '256x256', '256x256@2x', '32x32', '32x32@2x', '512x512', '512x512@2x'].map(size => `apps/desktop/build/Engram.xcassets/AppIcon.appiconset/icon_${size}.png`),
      'apps/desktop/build/icon-small.svg', 'apps/desktop/build/icon.icns', 'apps/desktop/build/icon.ico', 'apps/desktop/build/icon.png', 'apps/desktop/build/icon.svg',
      'apps/desktop/src/renderer/src/assets/avatar/mascot.svg',
    ])
    for (const master of ['icon.svg', 'icon-small.svg']) expect(readFileSync(join(SRC, '../../../build', master), 'utf8'), master).not.toMatch(/#4B8DF8|#1C1C1E/i)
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

  it('is one small component whose only state is the image that failed: no effect, timer or observer', () => {
    const source = readFileSync(join(SRC, 'components/Avatar.tsx'), 'utf8')
    expect(source).not.toMatch(/useEffect|useLayoutEffect|useRef|requestAnimationFrame|setInterval|setTimeout|Observer|<canvas/)
    expect(source.match(/useState/g)).toHaveLength(2)
    expect(source.match(/^import /gm)).toHaveLength(2)
    expect(source.split('\n').length).toBeLessThan(30)
  })

  it('styles every size and hue as a still circle from tokens, with no animation, gradient, shadow or border', () => {
    const css = readFileSync(join(SRC, 'answer.css'), 'utf8')
    const rules = css.split('\n').filter(line => line.startsWith('.avatar'))
    expect(rules.find(line => line.startsWith('.avatar {'))).toMatch(/border-radius: 50%;/)
    for (const size of SIZES) expect(css).toContain(`.avatar[data-size='${size}'] { width: ${size}px; height: ${size}px;`)
    for (let hue = 0; hue < AVATAR_HUES; hue++) expect(css).toContain(`.avatar[data-hue='${hue}'] { background: var(--avatar-${hue}); color: var(--avatar-ink-${hue}); }`)
    expect(rules.join('\n')).not.toMatch(/animation|transition|gradient|box-shadow|border:|#[0-9a-f]{3,8}\b/i)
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
