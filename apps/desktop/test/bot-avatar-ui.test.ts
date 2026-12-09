import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { MASCOT } from '../src/renderer/src/components/Avatar.js'
import { BotEmpty } from '../src/renderer/src/components/BotEmpty.js'
import type { BotDto } from '../src/shared/types.js'

const SRC = join(__dirname, '../src')
const read = (path: string) => readFileSync(join(SRC, path), 'utf8')

describe('bot avatar ui', () => {
  it('one avatar component draws the list row, my profile, the room chip, the bubble run and the empty room, each at its size', () => {
    expect(read('renderer/src/list/ListWindow.tsx')).toContain('<Avatar name={row.name} seed={row.room} image={avatarImage(row.avatar)} size={40} />')
    expect(read('renderer/src/list/ListWindow.tsx')).toContain('<Avatar name={me} seed={me} size={72} />')
    expect(read('renderer/src/list/Sheets.tsx')).toContain('<Avatar name={row.name} seed={row.room} image={avatarImage(row.avatar)} size={72} />')
    expect(read('renderer/src/views/RoomView.tsx')).toContain('<Avatar name={row.name} seed={row.room} image={avatarImage(row.avatar)} size={20} />')
    expect(read('renderer/src/components/BotMessages.tsx')).toContain('<Avatar name={speaker.name} seed={speaker.id} image={avatarImage(speaker.avatar)} size={28} />')
    for (const file of ['list/ListWindow.tsx', 'list/Sheets.tsx', 'views/RoomView.tsx', 'components/BotMessages.tsx', 'components/BotEmpty.tsx']) expect(read(`renderer/src/${file}`).match(/from '[^']*\/Avatar\.js'/g), file).toHaveLength(1)
  })

  it('an empty room shows the bot large, as the mascot until it has its own image, with its name and label', () => {
    const bot = { id: 'bot-x', name: 'Helper', label: 'Notes', primary: true, createdAt: '2026-01-01T00:00:00.000Z' } as unknown as BotDto
    const html = renderToStaticMarkup(createElement(BotEmpty, { bot }))
    expect(html).toBe(`<div class="bot-empty" data-testid="bot-empty"><span class="avatar" data-size="72" aria-hidden="true"><img src="${MASCOT}" alt="" draggable="false"/></span><h2 class="bot-empty-name">Helper</h2><p class="bot-empty-label">Notes</p></div>`)
    expect(renderToStaticMarkup(createElement(BotEmpty, { bot: { ...bot, label: undefined } as unknown as BotDto }))).not.toContain('bot-empty-label')
  })
})
