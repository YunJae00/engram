import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { MemberStrip } from '../src/renderer/src/components/MemberStrip.js'
import type { BotDto } from '../src/shared/types.js'
import { onScreen, roomScreens } from '../src/shared/bot-state.js'
import { place } from '../src/shared/place.js'

const SRC = join(__dirname, '../src/renderer/src')
const open = [place('kiln', 'clay').channel, place('kiln', 'glaze').channel, place('brush', 'brush').channel, 'default']

it('two members of one group keep their own lanes, and a bot\'s 1:1 lane is never offered in a group nor the reverse', () => {
  expect(roomScreens(open, 'kiln')).toEqual(['bot-kiln@clay', 'bot-kiln@glaze'])
  expect(roomScreens(open, 'brush')).toEqual(['bot-brush'])
  expect(roomScreens(open, 'clay')).toEqual([])
  expect(roomScreens([place('clay', 'clay').channel], 'kiln')).toEqual([])
})

it('the mark follows the lanes that have a page: anywhere for the list row, only that room for a room', () => {
  expect(onScreen(open, 'clay')).toBe(true)
  expect(onScreen(open, 'clay', 'kiln')).toBe(true)
  expect(onScreen(open, 'clay', 'clay')).toBe(false)
  expect(onScreen(open, 'brush', 'brush')).toBe(true)
  expect(onScreen(open, 'moss')).toBe(false)
  expect(onScreen(open.filter(lane => lane !== 'bot-kiln@clay'), 'clay')).toBe(false)
  expect(onScreen([], 'brush')).toBe(false)
})

it('the mark sits beside the bot\'s face on its list row, in the room head and on the group\'s member strip', () => {
  expect(readFileSync(join(SRC, 'list/ListWindow.tsx'), 'utf8')).toContain("{row.kind === 'bot' && onScreen(screens, row.room) && <ScreenMark />}")
  expect(readFileSync(join(SRC, 'views/RoomView.tsx'), 'utf8')).toContain("{row.kind === 'bot' && screen && <ScreenMark />}")
  expect(readFileSync(join(SRC, 'components/MemberStrip.tsx'), 'utf8')).toContain('onClick={() => screen ? onWatch(lane) : onOpen?.(id)}')
  const bots = [{ id: 'clay', name: '흙손' }, { id: 'glaze', name: '유약' }, { id: 'moss', name: '이끼' }] as unknown as BotDto[]
  const html = renderToStaticMarkup(createElement(MemberStrip, { room: 'kiln', seats: ['clay', 'glaze', 'moss'], bots, rows: null, screens: roomScreens([...open, place('glaze', 'glaze').channel], 'kiln').filter(lane => lane !== 'bot-kiln@clay'), onWatch: () => undefined }))
  expect([...html.matchAll(/data-testid="member-(?!strip)(\w+)"[^]*?<\/button>/g)].map(m => [m[1], m[0].includes('data-testid="screen-mark"')])).toEqual([['clay', false], ['glaze', true], ['moss', false]])
})
