import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { BotAvatar, type BotAvatarProps } from '../src/renderer/src/components/BotAvatar.js'
import { BotEmpty } from '../src/renderer/src/components/BotEmpty.js'
import type { BotDto } from '../src/shared/types.js'
import { defaultCharacter } from '../../../packages/core/src/bot-character.js'

const SRC = join(__dirname, '../src')
const read = (path: string) => readFileSync(join(SRC, path), 'utf8')
const render = (props: Partial<BotAvatarProps>) => renderToStaticMarkup(createElement(BotAvatar, { id: 'bot-x', size: 36, state: 'idle', theme: 'light', ...props }))

describe('bot avatar ui', () => {
  it('one orb with badges; the list, room head and bubbles show it idle at their sizes', () => {
    const alert = render({ state: 'attention', override: { image: 'a.png' } })
    expect(alert.match(/class="bot-orb"/g)).toHaveLength(1)
    expect(alert).toContain(`data-character="${defaultCharacter('bot-x')}"`)
    expect(alert).toContain('class="bot-avatar-alert"')
    expect(alert).not.toContain('a.png')
    for (const size of [20, 24, 32, 36, 48, 64, 96] as const) {
      const html = render({ primary: true, size })
      expect(html).not.toContain('<img')
      expect(html).toContain(`data-motion="${size <= 32 ? 'static' : 'idle'}"`)
      expect(html.includes('bot-avatar-primary')).toBe(size >= 36)
    }
    expect(read('renderer/src/list/Face.tsx')).toContain('<BotAvatar id={row.room} override={row.avatar} size={size === 40 ? 48 : size} state="idle" theme={theme} />')
    expect(read('renderer/src/components/BotMessages.tsx')).toContain('<BotAvatar id={speaker.id} override={speaker.avatar} size={32} state="idle" theme={useAvatarTheme()} />')
    const css = read('renderer/src/bot-avatar.css')
    expect(css).toMatch(/prefers-reduced-motion: reduce\)\s*\{\s*\.bot-avatar, \.bot-avatar \* \{ animation: none !important; \}/)
    expect(css).toMatch(/:root:not\(\[data-window-focused='true'\]\) \.bot-avatar,[^{]*\{ animation-play-state: paused; \}/)
  })

  it('an empty room shows the bot large with its name and label', () => {
    const bot = { id: 'bot-x', name: 'Helper', label: 'Notes', primary: true, createdAt: '2026-01-01T00:00:00.000Z' } as unknown as BotDto
    const html = renderToStaticMarkup(createElement(BotEmpty, { bot }))
    expect(html).toMatch(/^<div class="bot-empty" data-testid="bot-empty"><span class="bot-avatar" data-size="64" data-state="idle"/)
    expect(html).toContain('bot-avatar-primary')
    expect(html).toContain('<h2 class="bot-empty-name">Helper</h2><p class="bot-empty-label">Notes</p>')
    expect(renderToStaticMarkup(createElement(BotEmpty, { bot: { ...bot, label: undefined, primary: undefined } as unknown as BotDto }))).not.toMatch(/bot-empty-label|bot-avatar-primary/)
  })
})
