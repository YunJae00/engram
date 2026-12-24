import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it, vi } from 'vitest'
import type { ListRow, ListRows } from 'core'
import type { ListProps } from '../src/renderer/src/list/ListWindow.js'

vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: () => () => undefined, roomsList: async () => ({ people: [], chats: [] }) } }))
const { ListBody, matches } = await import('../src/renderer/src/list/ListWindow.js')
const { ProfileSheet } = await import('../src/renderer/src/list/Sheets.js')
const { avatarHue } = await import('../src/renderer/src/components/Avatar.js')

const now = new Date().toISOString()
const row = (over: Partial<ListRow>): ListRow => ({ room: 'r', kind: 'bot', name: 'r', line: '', lang: 'ko', mine: false, unread: 0, working: false, ...over })
const rows: ListRows = {
  people: [
    { rows: [row({ room: 'lead', name: 'Openus', primary: true, line: '셋 다 정리했어요.', at: now, unread: 3 }), row({ room: 'jimin', name: '지민', working: true }), row({ room: 'doyun', name: '도윤', working: true, step: 'search_memory: 꽃집' }), row({ room: 'seoyeon', name: '서연', line: '강릉 바다 물때 봐줘', mine: true, at: now })] },
    { friend: 'aa', owner: '하람', connected: true, rows: [row({ room: 'friend-aa', kind: 'friend', name: '하늘', owner: '하람', connected: true })] },
  ],
  chats: [],
}
const render = (value: ListRows | null, selected: string | null = null, extra: Partial<ListProps> = {}) => renderToStaticMarkup(createElement(ListBody, { rows: value, personName: '윤재', selected, onPick: () => undefined, onDetach: () => undefined, onSettings: () => undefined, ...extra }))

it('shows search with + beside it at the top, me once with my face and name at the foot beside the voice button and settings, then my bots first with the lead on top and starred, one section per friend, and each row\'s line, time and unread count', () => {
  const html = render(rows)
  expect(html).not.toContain('data-testid="list-profile"')
  expect(html.match(/data-testid="list-me"/g)).toHaveLength(1)
  expect(html).toMatch(/<header class="list-head"><div class="list-tools"><label class="list-search">[^]*?data-testid="list-search"[^]*?<\/label><span class="list-anchor"><button [^>]*data-testid="list-plus"[^]*?<\/span><\/div><\/header>/)
  expect(html).toMatch(/<footer class="list-foot"><button [^>]*data-testid="list-me"[^>]*title="윤재"[^>]*>.*?<span class="list-chip-name">윤재<\/span><\/button><button [^>]*data-testid="list-voice"[^>]*aria-label="Speak a request"[^>]*><svg[^]*?<\/button><button [^>]*data-testid="list-settings"[^>]*><svg[^]*?<\/button><\/footer>/)
  expect(html.match(/data-testid="list-primary"/g)).toHaveLength(1)
  expect(html).toMatch(/data-testid="list-row-lead"[^]*?data-testid="list-primary"[^>]*aria-label="Your main bot"[^]*?data-testid="list-row-jimin"/)
  const order = [...html.matchAll(/data-testid="list-row-([^"]+)"/g)].map(match => match[1])
  expect(order).toEqual(['lead', 'jimin', 'doyun', 'seoyeon', 'friend-aa'])
  expect(html.indexOf('data-testid="list-section-mine"')).toBeLessThan(html.indexOf('data-testid="list-section-friend"'))
  expect(html).toContain('My bots')
  expect(html).toContain('하람&#x27;s bots')
  expect(html).toContain('셋 다 정리했어요.')
  expect(html).toContain('You: 강릉 바다 물때 봐줘')
  expect(html).toMatch(/data-testid="list-row-jimin"[^]*?Thinking[^]*?data-testid="list-row-doyun"/)
  expect(html).toMatch(/data-testid="list-row-doyun"[^]*?Looking back over earlier talks[^]*?data-testid="list-row-seoyeon"/)
  expect(html.match(/data-testid="list-unread"[^>]*>3</g)).toHaveLength(1)
  expect(html).not.toContain('data-testid="list-no-friends"')
})

it('offers to add a friend when there is none, and never shows folders, pins, a hidden group or an editable field', () => {
  const html = render({ people: [rows.people[0]!], chats: [] })
  expect(html).toContain('data-testid="list-no-friends"')
  expect(html).not.toMatch(/<(textarea|select)\b|contenteditable|draggable="true"/)
  expect(html.match(/<input[^>]*>/g)).toEqual([expect.stringContaining('data-testid="list-search"')])
  expect(html).not.toMatch(/folder|pinned|hidden-group/i)
  expect(render(null)).toContain('data-testid="list-me"')
})

it('a friend who shares none of their bots draws no empty section and still counts as a friend, so the list does not offer to add one', () => {
  const html = render({ people: [rows.people[0]!, { friend: 'q', owner: '누리', connected: true, rows: [] }], chats: [] })
  expect(html).not.toContain('data-testid="list-section-friend"')
  expect(html).not.toContain('data-testid="list-no-friends"')
})

it('search keeps rows whose name or last line holds the words, in any case', () => {
  const lead = rows.people[0]!.rows[0]!
  expect(matches(lead, 'openus')).toBe(true)
  expect(matches(lead, '정리')).toBe(true)
  expect(matches(lead, '날씨')).toBe(false)
  expect(matches(lead, '  ')).toBe(true)
})

it('search looks at exactly the words a row shows: its working, failed, own-message and role lines match, and a stored line the row does not show does not', async () => {
  const { rowPreview } = await import('../src/renderer/src/list/rowLine.js')
  const busy = row({ name: '다온', line: '어제 장본 목록이에요.', working: true }), saying = row({ name: '다온', line: '어제 장본 목록이에요.', working: true, saying: '기차표 두 장 찾는 중이에요.' })
  const failed = row({ name: '다온', line: '분갈이 흙 어디서 사', failed: true }), mine = row({ name: '다온', line: '분갈이 흙 어디서 사', mine: true }), idle = row({ name: '다온', role: '화분 돌보기' })
  for (const one of [busy, saying, failed, mine, idle]) {
    const shown = rowPreview(one)
    expect(shown).not.toBe('')
    expect(render({ people: [{ rows: [one] }], chats: [] })).toContain(shown.replaceAll('\'', '&#x27;'))
    expect(matches(one, shown.slice(0, 4).toUpperCase())).toBe(true)
  }
  expect(matches(busy, '장본')).toBe(false)
  expect(matches(saying, '기차표')).toBe(true)
  expect(matches(saying, '장본')).toBe(false)
  expect(matches(failed, '분갈이')).toBe(false)
  expect(matches(mine, 'you: 분갈이')).toBe(true)
  expect(matches(idle, '화분')).toBe(true)
})

it('a profile shows who it is and one button to chat, and nothing on it is editable or renames, for my own bot and a friend\'s bot alike', () => {
  for (const one of [rows.people[0]!.rows[0]!, rows.people[1]!.rows[0]!]) {
    const html = renderToStaticMarkup(createElement(ProfileSheet, { row: one, onClose: () => undefined, onChat: () => undefined }))
    expect(html).toContain(one.name)
    expect(html.match(/<button/g)).toHaveLength(2)
    expect(html).not.toContain('bot-rename')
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

it('the room shown beside the list is the one marked row, a failed last turn and a working bot\'s own sentence read in the row, and the words searched for are set apart in it', () => {
  const html = render({ people: [{ rows: [row({ room: 'a', name: '가람', line: '분리수거 요일 알려줘', mine: true, failed: true }), row({ room: 'b', name: '누리', working: true, saying: '구청 안내문을 읽는 중이에요.' }), row({ room: 'c', name: '다솜', role: '장보기 담당' })] }], chats: [] }, 'b')
  expect(html.match(/aria-current="true"/g)).toHaveLength(1)
  expect(html).toMatch(/data-testid="list-row-b"[^>]*><button[^>]*aria-current="true"/)
  expect(html).toContain('Couldn&#x27;t answer')
  expect(html).not.toContain('You: 분리수거')
  expect(html).toContain('data-working="true">구청 안내문을 읽는 중이에요.')
  expect(html).toContain('장보기 담당')
  expect(html).not.toContain('<mark>')
})

it('my own profile shows my name and how many bots and friends I have, with nothing to edit and nothing to press but close', async () => {
  const { MySheet } = await import('../src/renderer/src/list/Sheets.js')
  const html = renderToStaticMarkup(createElement(MySheet, { name: '윤재', bots: 4, friends: 2, onClose: () => undefined }))
  expect(html).toContain('윤재')
  expect(html).toContain('My bots 4 · Friends 2')
  expect(html.match(/<button/g)).toHaveLength(1)
  expect(html).not.toMatch(/<(input|textarea|select)\b|contenteditable/)
})

it('adding a friend reads as three numbered steps on both sides, with only the first one open at the start', async () => {
  const { AddFriendSheet } = await import('../src/renderer/src/list/Sheets.js')
  const html = renderToStaticMarkup(createElement(AddFriendSheet, { onClose: () => undefined }))
  expect([...html.matchAll(/class="friend-step" data-state="(\w+)"/g)].map(match => match[1])).toEqual(['now', 'next', 'next'])
  expect([...html.matchAll(/<h3>([^<]+)<\/h3>/g)].map(match => match[1])).toEqual(['Send the invite', 'Get the reply', 'Done'])
  expect(html).toMatch(/class="lucide[^"]* spin"/)
  expect(html).not.toContain('data-testid="friend-paste"')
})

it('nothing asks for the list or shows a room before the data folder is open: the shell that waits for it holds neither call', () => {
  const app = readFileSync(fileURLToPath(new URL('../src/renderer/src/App.tsx', import.meta.url)), 'utf8')
  const waiting = app.slice(app.indexOf('function MainShell()'), app.indexOf('export function App()'))
  expect(waiting).toContain('!vaultReady ?')
  expect(waiting).toContain('<MainPanes ')
  expect(waiting).not.toMatch(/useListRows\(|useShownRoom\(|roomShow\(|roomsList\(/)
})
