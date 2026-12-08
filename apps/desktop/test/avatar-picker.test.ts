import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Face, FACE_HUES, faceHue } from '../src/renderer/src/list/Face.js'

const SRC = join(__dirname, '../src/renderer/src')
const face = (props: Parameters<typeof Face>[0]) => renderToStaticMarkup(createElement(Face, props))

describe('faces', () => {
  it('give a person a circle in one of 8 hues that always follows from the name', () => {
    expect(FACE_HUES).toBe(8)
    const hues = ['윤재', '하람', 'Mina', 'Openus', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(faceHue)
    for (const hue of hues) expect(hue >= 0 && hue < 8 && Number.isInteger(hue)).toBe(true)
    expect(new Set(hues).size).toBeGreaterThan(1)
    expect(faceHue('윤재')).toBe(faceHue('윤재'))
    const html = face({ name: ' 윤재', size: 40 })
    expect(html).toBe(`<span class="face" data-size="40" data-hue="${faceHue(' 윤재')}" aria-hidden="true">윤</span>`)
    expect(face({ name: '😀 Joy', size: 32 })).toContain('>😀</span>')
    expect(face({ name: '', size: 64 })).toMatch(/data-size="64"[^>]*><\/span>$/)
  })

  it('give a bot its orb inside the same circle, and no picker or upload control exists', () => {
    const html = face({ name: 'Helper', size: 40, row: { room: 'bot-x', kind: 'bot' } })
    expect(html).toContain('class="face face-bot"')
    expect(html).not.toContain('data-hue')
    expect(html.match(/class="bot-orb"/g)).toHaveLength(1)
    expect(face({ name: 'Friend', size: 40, row: { room: 'r-x', kind: 'friend' } })).toContain(`data-hue="${faceHue('Friend')}"`)
    const css = readFileSync(join(SRC, 'messenger.css'), 'utf8')
    expect(css).toMatch(/\.face \{[^}]*border-radius: 50%;/)
    for (let hue = 0; hue < 8; hue++) expect(css).toContain(`.face[data-hue='${hue}'] { background: var(--face-${hue}); }`)
    for (const gone of ['components/AvatarPicker.tsx', 'lib/avatarPicker.ts']) expect(existsSync(join(SRC, gone)), gone).toBe(false)
    for (const file of ['list/ListWindow.tsx', 'list/Sheets.tsx', 'views/RoomView.tsx']) expect(readFileSync(join(SRC, file), 'utf8'), file).not.toMatch(/AvatarPicker|type="file"|avatar-picker/)
  })
})
