import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { resolveCharacter } from '../../../packages/core/src/bot-character.js'
import { contrastRatio, type Rgba } from '../e2e/visual/spec.js'
import { Avatar, AVATAR_HUES, avatarHue, avatarImage } from '../src/renderer/src/components/Avatar.js'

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

  it('shows the first grapheme of the name, a Latin letter as a capital, and a neutral glyph for a bot with no name yet', () => {
    expect(render({ name: ' 서연' })).toContain('>서</span>')
    expect(render({ name: 'mina' })).toContain('>M</span>')
    expect(render({ name: '😀 Joy' })).toContain('>😀</span>')
    for (const name of ['', '   ']) {
      const blank = render({ name, size: 72 })
      expect(blank.match(/<svg/g)).toHaveLength(1)
      expect(blank).toContain('width="36"')
      expect(blank).not.toMatch(/<canvas|gradient/)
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

  it('draws only an image the app holds as data, and falls back to the initial for a path, an address or anything else', () => {
    expect(avatarImage({ image: PIXEL })).toBe(PIXEL)
    for (const bad of [{ image: 'avatars/a.png' }, { image: 'https://example.com/a.png' }, { image: 'javascript:alert(1)' }, { image: 7 }, { character: 'orb-teal' }, { body: 1, face: 2, accessory: 3, palette: 4 }, null, undefined, 'x']) expect(avatarImage(bad), JSON.stringify(bad)).toBeUndefined()
    expect(render({ image: avatarImage({ image: 'avatars/a.png' }) })).toContain('>도</span>')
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

  it('is one small component with no state, effect, timer or observer', () => {
    const source = readFileSync(join(SRC, 'components/Avatar.tsx'), 'utf8')
    expect(source).not.toMatch(/useState|useEffect|useLayoutEffect|useRef|requestAnimationFrame|setInterval|setTimeout|Observer|<canvas/)
    expect(source.match(/^import /gm)).toHaveLength(1)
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
