import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Avatar, avatarHue, BotMark, MASCOT } from '../src/renderer/src/components/Avatar.js'
import { BotEmpty } from '../src/renderer/src/components/BotEmpty.js'
import type { BotDto } from '../src/shared/types.js'

const SRC = join(__dirname, '../src')
const read = (path: string) => readFileSync(join(SRC, path), 'utf8')

describe('bot avatar ui', () => {
  it('one avatar component draws the list row, my profile, the room chip, the bubble run and the empty room, each at its size', () => {
    expect(read('renderer/src/list/ListWindow.tsx')).toContain('<Avatar name={row.name} seed={row.room} {...avatarFace(row.avatar)} size={40} />')
    expect(read('renderer/src/list/ListWindow.tsx')).toContain('<Avatar name={me} seed={me} size={28} />')
    expect(read('renderer/src/list/Sheets.tsx')).toContain('<Avatar name={name} seed={name} size={72} />')
    expect(read('renderer/src/list/Sheets.tsx')).toContain('<Avatar name={row.name} seed={row.room} {...avatarFace(row.avatar)} size={72} />')
    expect(read('renderer/src/views/RoomView.tsx')).toContain('<Avatar name={row.name} seed={row.room} {...avatarFace(row.avatar)} size={20} />')
    expect(read('renderer/src/components/BotMessages.tsx')).toContain('<Avatar name={speaker.name} seed={speaker.id} {...avatarFace(speaker.avatar)} size={28} />')
    for (const file of ['list/ListWindow.tsx', 'list/Sheets.tsx', 'views/RoomView.tsx', 'components/BotMessages.tsx', 'components/BotEmpty.tsx']) expect(read(`renderer/src/${file}`).match(/from '[^']*\/Avatar\.js'/g), file).toHaveLength(1)
  })

  it('a friend bot keeps its own face and its on or off dot together in the list row, the @ list and the room head', () => {
    const list = read('renderer/src/list/ListWindow.tsx')
    expect(list).toContain('<Avatar name={row.name} seed={row.room} {...avatarFace(row.avatar)} size={40} />{row.kind === \'friend\' ? <i className="list-dot" data-on={row.connected || undefined} role="img" aria-label={t(row.connected ? \'list.online\' : \'list.offline\')} /> : <Presence of={presenceOf(row)} />}')
    const composer = read('renderer/src/components/ChatComposer.tsx')
    expect(composer).toContain('<Avatar name={one.name} seed={one.id} {...avatarFace(one.avatar)} size={20} />{one.owner !== undefined ? <i className="list-dot" data-on={one.on || undefined} role="img" aria-label={t(one.on ? \'list.online\' : \'list.offline\')} /> : <Presence of={presenceOf(one)} />}')
    const room = read('renderer/src/views/RoomView.tsx')
    expect(room).toContain('<Avatar name={row.name} seed={row.room} {...avatarFace(row.avatar)} size={20} />')
    expect(room).toMatch(/data-testid="room-status">.*room\.friendOn.*room\.friendOff.*room\.friendSeen/)
    expect(room).toContain('mentionNotices(')
  })

  it('an empty room shows the bot large, as the mascot until it has its own image, with its name and label', () => {
    const bot = { id: 'bot-x', name: 'Helper', label: 'Notes', primary: true, createdAt: '2026-01-01T00:00:00.000Z' } as unknown as BotDto
    const html = renderToStaticMarkup(createElement(BotEmpty, { bot }))
    expect(html).toBe(`<div class="bot-empty" data-testid="bot-empty"><span class="avatar" data-face="mascot" data-size="72" data-hue="${avatarHue('bot-x')}" aria-hidden="true">${renderToStaticMarkup(createElement(BotMark, { size: 15 })).replace(' class="bot-mark" width="15" height="15"', '')}</span><h2 class="bot-empty-name">Helper</h2><p class="bot-empty-label">Notes</p></div>`)
    expect(renderToStaticMarkup(createElement(BotEmpty, { bot: { ...bot, label: undefined } as unknown as BotDto }))).not.toContain('bot-empty-label')
  })
})

it('bots with no picture or colour of their own still look different: the default face takes a colour from each bot, the same every time', () => {
  const hues = ['bot-openus', 'bot-seoyeon', 'bot-doyun', 'bot-jimin'].map(seed => renderToStaticMarkup(createElement(Avatar, { name: seed, seed, image: MASCOT, size: 40 })).match(/data-hue="(\d)"/)?.[1])
  expect(hues).toEqual(['bot-openus', 'bot-seoyeon', 'bot-doyun', 'bot-jimin'].map(seed => String(avatarHue(seed))))
  expect(new Set(hues).size).toBeGreaterThan(1)
  expect(renderToStaticMarkup(createElement(Avatar, { name: 'x', seed: 'bot-openus', image: MASCOT, hue: 2, size: 40 }))).toContain('data-hue="2"')
})
