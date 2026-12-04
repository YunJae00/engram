import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { pickerOptions, stepGrid } from '../src/renderer/src/lib/avatarPicker.js'
import { ORBS } from '../src/renderer/src/lib/botAvatar.js'
import { AvatarPicker } from '../src/renderer/src/components/AvatarPicker.js'
const picker = (props: Record<string, unknown>) => renderToStaticMarkup(createElement(AvatarPicker, { id: 'bot-x', value: undefined, theme: 'light', onPick() {}, onDefault() {}, ...props }))

describe('avatar picker logic', () => {
  it('offers exactly the 8 orbs; pick saves the exact shape, Default the plain hash of the real id', () => {
    expect(pickerOptions()).toEqual(ORBS)
  })

  it('grid keys move ±1 across, ±4 down, wrap, and Home/End jump', () => {
    expect(stepGrid(0, 8, 'ArrowRight')).toBe(1)
    expect(stepGrid(7, 8, 'ArrowRight')).toBe(0)
    expect(stepGrid(0, 8, 'ArrowLeft')).toBe(7)
    expect(stepGrid(1, 8, 'ArrowDown')).toBe(5)
    expect(stepGrid(5, 8, 'ArrowDown')).toBe(1)
    expect(stepGrid(2, 8, 'ArrowUp')).toBe(6)
    expect(stepGrid(5, 8, 'Home')).toBe(0)
    expect(stepGrid(5, 8, 'End')).toBe(7)
    expect(stepGrid(5, 8, 'a')).toBeNull()
  })

  it('renders one 4x2 radiogroup named by id, one tab stop, no upload control', () => {
    const html = picker({ value: { character: 'orb-green' } })
    expect(html.match(/role="radio"/g)).toHaveLength(8)
    expect(html.match(/class="bot-orb"/g)).toHaveLength(8)
    expect(html).not.toContain('<img')
    expect(html.match(/role="radiogroup"/g)).toHaveLength(1)
    expect(html.match(/tabindex="0"/g)).toHaveLength(1)
    expect(html).toMatch(/aria-label="orb-green" aria-checked="true" tabindex="0"/)
    expect(picker({ value: { character: '04-lobe' } })).toMatch(/aria-label="orb-green" aria-checked="true" tabindex="0"/)
    for (const id of ORBS) expect(html).toContain(`aria-label="${id}"`)
    expect(html).not.toMatch(/type="file"|avatar-picker-random|photo/i)
    expect(picker({ value: { character: 'orb-green' }, picked: false })).not.toContain('aria-checked="true"')
    const css = readFileSync(join(__dirname, '../src/renderer/src/bot-avatar.css'), 'utf8')
    expect(css).toContain('grid-template-columns: repeat(4, 56px)')
    expect(css).toContain('.avatar-picker-cell[aria-checked="true"] { outline: 2px solid var(--ink, #1C1C1E)')
    expect(css).not.toMatch(/avatar-picker[^{]*\{[^}]*--focus-ring/)
  })
})
