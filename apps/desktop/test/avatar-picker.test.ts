import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Avatar, AVATAR_HUES, avatarHue } from '../src/renderer/src/components/Avatar.js'

const SRC = join(__dirname, '../src/renderer/src')
const face = (props: Parameters<typeof Avatar>[0]) => renderToStaticMarkup(createElement(Avatar, props))

describe('faces', () => {
  it('give a person a circle in one of 8 hues that always follows from the seed', () => {
    expect(AVATAR_HUES).toBe(8)
    const hues = ['윤재', '하람', 'Mina', 'Openus', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(avatarHue)
    for (const hue of hues) expect(hue >= 0 && hue < 8 && Number.isInteger(hue)).toBe(true)
    expect(new Set(hues).size).toBeGreaterThan(1)
    expect(avatarHue('윤재')).toBe(avatarHue('윤재'))
    const html = face({ name: ' 윤재', seed: ' 윤재', size: 40 })
    expect(html).toMatch(new RegExp(`^<span class="avatar" data-face="initial" data-size="40" data-hue="${avatarHue(' 윤재')}" data-state="idle" data-beat="(?:[0-9]|1[01])" aria-hidden="true"><span class="avatar-initial">윤</span></span>$`))
    expect(face({ name: '😀 Joy', seed: 'joy', size: 28 })).toContain('>😀</span>')
  })

  it('give a bot and a friend the same kind of circle, and no picker or upload control exists', () => {
    const bot = face({ name: 'Helper', seed: 'bot-x', size: 40 }), friend = face({ name: 'Friend', seed: 'friend-aa', size: 40 })
    expect(bot).toContain(`data-hue="${avatarHue('bot-x')}"`)
    expect(friend).toContain(`data-hue="${avatarHue('friend-aa')}"`)
    for (const html of [bot, friend]) expect(html).toMatch(/^<span class="avatar" data-face="initial" data-size="40" data-hue="\d" data-state="idle" data-beat="(?:[0-9]|1[01])" aria-hidden="true"><span class="avatar-initial">[HF]<\/span><\/span>$/)
    for (const gone of ['components/AvatarPicker.tsx', 'lib/avatarPicker.ts', 'list/Face.tsx']) expect(existsSync(join(SRC, gone)), gone).toBe(false)
    for (const file of ['list/ListWindow.tsx', 'list/Sheets.tsx', 'views/RoomView.tsx']) expect(readFileSync(join(SRC, file), 'utf8'), file).not.toMatch(/AvatarPicker|type="file"|avatar-picker/)
  })
})
