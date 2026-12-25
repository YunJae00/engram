import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { MessageMenu, copyMessage } from '../src/renderer/src/components/MessageMenu.js'
import { BotEmpty } from '../src/renderer/src/components/BotEmpty.js'
import { tIn } from '../src/renderer/src/i18n.js'

const copyText = vi.fn<(text: string) => Promise<void>>(async () => undefined)
vi.stubGlobal('window', { engram: { copyText }, innerWidth: 900, innerHeight: 700 })
afterEach(() => { copyText.mockClear() })

const FILE = '0b6f1c52-7d0e-4c1b-9a51-2f3e4d5c6b7a'
const mine = { role: 'user' as const, id: 'u1', text: '화분 물 주는 날을 달력에 적어 줘' }
const theirs = { role: 'assistant' as const, id: 'a1', text: '매주 **수요일**로 적어 둘게요.' }

const items = (onReply: (() => void) | undefined, at = { x: 880, y: 690 }) => renderToStaticMarkup(createElement(MessageMenu, { at, lang: 'ko', onCopy: () => undefined, onReply, onClose: () => undefined }))
const labels = (html: string) => [...html.matchAll(/role="menuitem"[^>]*>([^<]+)</g)].map(match => match[1])

it('the menu offers copy and reply, and copy alone where the room takes no reply, and stays inside the window', () => {
  expect(labels(items(() => undefined))).toEqual(['복사', '답장'])
  expect(labels(items(undefined))).toEqual(['복사'])
  expect(items(() => undefined)).toContain('role="menu"')
  expect(items(() => undefined)).toMatch(/left:760px;top:604px/)
  expect(items(() => undefined, { x: 40, y: 50 })).toMatch(/left:40px;top:50px/)
})

it('the turn gives the menu to my message and to a bot\'s alike, with reply only for a stored message the room can reply to', () => {
  const source = readFileSync(new URL('../src/renderer/src/components/BotMessages.tsx', import.meta.url), 'utf8')
  expect(source).toContain("const menus = kind === 'card' && !m.streaming && !failed(m)")
  expect(source).toContain('<MessageMenu at={menu} lang={lang} onCopy={() => copyMessage(m)} onReply={onReply && m.id ? () => onReply(m.id!) : undefined} onClose={() => setMenu(null)} />')
  expect(source.split('{menuBox}').length - 1).toBe(2)
})

it('copy puts the stored text on the clipboard as it is stored, on my message and on a bot\'s', () => {
  for (const message of [mine, theirs]) {
    copyMessage(message)
    expect(copyText).toHaveBeenLastCalledWith(message.text)
  }
  expect(copyText).toHaveBeenCalledTimes(2)
})

it('a message of files alone copies its file names', () => {
  copyMessage({ role: 'user', id: 'u2', text: '', attachments: [`${FILE}-모종 목록.xlsx`, `${FILE}-밭 사진.png`] })
  expect(copyText).toHaveBeenLastCalledWith('모종 목록.xlsx, 밭 사진.png')
})

it('a right-click opens the menu and never starts a reply by itself', () => {
  const source = readFileSync(new URL('../src/renderer/src/components/BotMessages.tsx', import.meta.url), 'utf8')
  const handler = /onContextMenu: \(event: MouseEvent\) => \{([^}]*)\}/.exec(source)![1]!
  expect(handler).toContain('setMenu(')
  expect(handler).not.toContain('onReply')
})

it('a bot with no role says what to write in its empty room, and one with a role or a purpose does not', () => {
  const bot = { id: 'bot-9', name: '새 봇', purpose: '', createdAt: '2026-12-25T00:00:00.000Z' }
  const ask = tIn('ko', 'bot.emptyAsk')
  expect(ask).toBe('무슨 일을 맡길까요? 여기에 적어 주세요.')
  const line = (html: string) => /data-testid="bot-empty-ask"/.test(html)
  expect(line(renderToStaticMarkup(createElement(BotEmpty, { bot })))).toBe(true)
  expect(line(renderToStaticMarkup(createElement(BotEmpty, { bot: { ...bot, label: '텃밭 일지 담당' } })))).toBe(false)
  expect(line(renderToStaticMarkup(createElement(BotEmpty, { bot: { ...bot, purpose: '텃밭 일지를 적어요' } })))).toBe(false)
  const room = readFileSync(new URL('../src/renderer/src/views/RoomView.tsx', import.meta.url), 'utf8')
  expect(room).toContain('{messages.length === 0 && loaded && !busy && empty}')
})
