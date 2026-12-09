import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it, vi } from 'vitest'
import type { ListRow, ListRows } from 'core'

vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: () => () => undefined, roomsList: async () => ({ people: [], chats: [] }) } }))
const { ListBody, matches } = await import('../src/renderer/src/list/ListWindow.js')
const { ProfileSheet } = await import('../src/renderer/src/list/Sheets.js')
const { avatarHue } = await import('../src/renderer/src/components/Avatar.js')

const now = new Date().toISOString()
const row = (over: Partial<ListRow>): ListRow => ({ room: 'r', kind: 'bot', name: 'r', line: '', lang: 'ko', mine: false, unread: 0, working: false, ...over })
const rows: ListRows = {
  people: [
    { rows: [row({ room: 'lead', name: 'Openus', primary: true, line: '셋 다 정리했어요.', at: now, unread: 3 }), row({ room: 'jimin', name: '지민', working: true }), row({ room: 'seoyeon', name: '서연', line: '강릉 바다 물때 봐줘', mine: true, at: now })] },
    { owner: '하람', connected: true, rows: [row({ room: 'friend-aa', kind: 'friend', name: '하늘', owner: '하람', connected: true })] },
  ],
  chats: [],
}
const render = (value: ListRows | null) => renderToStaticMarkup(createElement(ListBody, { rows: value, personName: '윤재', onSettings: () => undefined }))

it('shows my profile, my bots first with the lead on top, then one section per friend, and each row\'s line, time and unread count', () => {
  const html = render(rows)
  expect(html).toContain('data-testid="list-profile"')
  expect(html).toContain('윤재')
  const order = [...html.matchAll(/data-testid="list-row-([^"]+)"/g)].map(match => match[1])
  expect(order).toEqual(['lead', 'jimin', 'seoyeon', 'friend-aa'])
  expect(html.indexOf('data-testid="list-section-mine"')).toBeLessThan(html.indexOf('data-testid="list-section-friend"'))
  expect(html).toContain('My bots')
  expect(html).toContain('하람&#x27;s bots')
  expect(html).toContain('셋 다 정리했어요.')
  expect(html).toContain('You: 강릉 바다 물때 봐줘')
  expect(html).toContain('Working on it')
  expect(html.match(/data-testid="list-unread"[^>]*>3</g)).toHaveLength(1)
  expect(html).not.toContain('data-testid="list-no-friends"')
})

it('offers to add a friend when there is none, and never shows folders, pins, a hidden group or an editable field', () => {
  const html = render({ people: [rows.people[0]!], chats: [] })
  expect(html).toContain('data-testid="list-no-friends"')
  expect(html).not.toMatch(/<(input|textarea|select)\b|contenteditable|draggable="true"/)
  expect(html).not.toMatch(/folder|pinned|hidden-group/i)
  expect(render(null)).toContain('data-testid="list-profile"')
})

it('search keeps rows whose name or last line holds the words, in any case', () => {
  const lead = rows.people[0]!.rows[0]!
  expect(matches(lead, 'openus')).toBe(true)
  expect(matches(lead, '정리')).toBe(true)
  expect(matches(lead, '날씨')).toBe(false)
  expect(matches(lead, '  ')).toBe(true)
})

it('a profile shows who it is and one button to chat, and has no field to edit', () => {
  for (const one of [rows.people[0]!.rows[0]!, rows.people[1]!.rows[0]!]) {
    const html = renderToStaticMarkup(createElement(ProfileSheet, { row: one, onClose: () => undefined, onChat: () => undefined }))
    expect(html).toContain(one.name)
    expect(html.match(/<button/g)).toHaveLength(2)
    expect(html).toContain('data-testid="profile-chat"')
    expect(html).not.toMatch(/<(input|textarea|select)\b|contenteditable/)
  }
  expect(renderToStaticMarkup(createElement(ProfileSheet, { row: rows.people[1]!.rows[0]!, onClose: () => undefined, onChat: () => undefined }))).toContain('하람')
})

it('draws a face with no image as a circle in a colour that follows the name alone', () => {
  expect(avatarHue('하람')).toBe(avatarHue('하람'))
  expect(new Set(['하람', '지민', '서연', '도윤', 'Openus', 'Kim', 'Lee', 'Park'].map(avatarHue)).size).toBeGreaterThan(3)
})

it('product source holds no sidebar layout, folder, pin or split-view machinery', () => {
  const root = fileURLToPath(new URL('../src/', import.meta.url)), core = fileURLToPath(new URL('../../../packages/core/src/', import.meta.url))
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(one => one.isDirectory() ? files(join(dir, one.name)) : /\.(tsx?|css)$/.test(one.name) && !one.name.endsWith('.test.ts') ? [join(dir, one.name)] : [])
  const hits = [...files(root), ...files(core)].filter(file => /sidebar-layout|SidebarLayout|pin-item|fold-folder|create-folder|split-view|splitView|devLayout|sidebar:change/.test(readFileSync(file, 'utf8')))
  expect(hits).toEqual([])
})

it('a friend\'s bot from the wire shows its name as text, its drawn face, and its profile says only what its owner lets it talk about', () => {
  const sent = row({ room: 'friend-bb-bot-1', kind: 'friend', name: '<img src=x onerror=alert(1)>', owner: '<b>하람</b>', connected: false, tells: false, avatar: { character: 'orb-teal' } })
  const html = render({ people: [rows.people[0]!, { friend: 'bb', owner: sent.owner, connected: false, rows: [sent] }], chats: [] })
  expect(html).not.toContain('<img src=x')
  expect(html).not.toContain('<b>하람')
  expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
  const profile = renderToStaticMarkup(createElement(ProfileSheet, { row: sent, onClose: () => undefined, onChat: () => undefined }))
  expect(profile).toContain('data-testid="profile-tells"')
  expect(profile).toContain('talk about their work with you')
  expect(profile).not.toContain('<input')
  expect(profile).not.toContain('<textarea')
})
