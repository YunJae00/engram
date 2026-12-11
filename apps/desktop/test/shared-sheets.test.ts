import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import type { ListRow, SharedView } from 'core'
import { ownerCard } from 'core'
import type { DelegatedTaskDto } from '../src/shared/types.js'

const held = vi.hoisted(() => ({ states: [] as unknown[] }))
vi.mock('react', async real => {
  const react = await real<typeof import('react')>()
  return { ...react, useState: (start: unknown) => held.states.length ? [held.states.shift(), () => undefined] : react.useState(start) }
})
vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: () => () => undefined, friendShared: async () => ({ items: [] }), tasksList: async () => [] } }))
const { MySheet, ProfileSheet } = await import('../src/renderer/src/list/Sheets.js')
const { TaskApprovals } = await import('../src/renderer/src/components/TaskApprovals.js')

const mine: SharedView = { items: [{ title: '작업대 치수', line: '가로 180 세로 75', to: ['누리(대패)', '끌'], ask: false, at: '2026-12-03T09:00:00.000Z' }, { title: '목재 단가', line: '참나무 한 장', to: null, ask: true, at: '2026-12-03T09:00:00.000Z' }] }
const friendRow: ListRow = { room: 'friend-aa', kind: 'friend', name: '대패', owner: '누리', connected: true, line: '', lang: 'ko', mine: false, unread: 0, working: false }
const editable = /<(input|textarea|select)\b|contenteditable|draggable="true"/

it('my profile lists what I share, each with the person who may ask, the gate and the day it was taken ahead of its first line, and nothing on it can be edited or pressed but close', () => {
  held.states = [[], undefined, mine]
  const html = renderToStaticMarkup(createElement(MySheet, { name: '소담', bots: 2, friends: 0, onClose: () => undefined }))
  expect(html).toContain('data-testid="my-shared"')
  expect(html).toContain('Shared info')
  expect(html).toContain('작업대 치수')
  expect(html).toContain('누리(대패), 끌 · December 3, 2026 · 가로 180 세로 75')
  expect(html).toContain('Everyone · Asks you first · December 3, 2026 · 참나무 한 장')
  expect(html.match(/<button/g)).toHaveLength(1)
  expect(html).not.toMatch(editable)
  held.states = [[], undefined, { items: [] }]
  expect(renderToStaticMarkup(createElement(MySheet, { name: '소담', bots: 2, friends: 0, onClose: () => undefined }))).toContain('Nothing yet. Tell me in chat to add something.')
})

it('a friend\'s profile shows what that friend can ask my bots, read only: work status, the shared titles, and the bots they see', () => {
  held.states = [undefined, { items: [mine.items[1]!], work: false, bots: ['톱밥', '사포'] }]
  const html = renderToStaticMarkup(createElement(ProfileSheet, { row: friendRow, onClose: () => undefined, onChat: () => undefined }))
  expect(html).toContain('What 누리 can ask about')
  expect(html).toMatch(/Work status<\/span><span class="shared-note">Off/)
  expect(html).toMatch(/목재 단가<\/span><span class="shared-note">Asks you first/)
  expect(html).not.toContain('작업대 치수')
  expect(html).toContain('톱밥, 사포')
  expect(html.match(/<button/g)).toHaveLength(2)
  expect(html).not.toMatch(editable)
})

it('the owner card in a friend\'s room says whose bot asked, the friend\'s own question, and what would go out; always tell is offered only for an ask-first item it can remember', () => {
  const card = (url: string): DelegatedTaskDto => ({ id: 't1', goal: '대패', botId: 'friend-aa', state: 'running', turns: 0, createdAt: '', updatedAt: '', log: [], approvals: [{ id: 'a1', words: '합판 얼마 주고 샀어요?', host: '', url, at: '' }] })
  const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map(one => one[1])
  held.states = [{ botId: 'friend-aa', task: card(ownerCard('누리', { item: '목재 단가' })) }, false, '']
  const html = renderToStaticMarkup(createElement(TaskApprovals, { botId: 'friend-aa' }))
  expect(html).toContain('누리&#x27;s bot asked')
  expect(html).toContain('합판 얼마 주고 샀어요?')
  expect(html).toContain('May I tell them “목재 단가”?')
  expect(buttons(html)).toEqual(['Don&#x27;t tell', 'Always tell', 'Tell'])
  held.states = [{ botId: 'friend-aa', task: card(ownerCard('누리', { says: '합판은 한 장 삼만 원에 샀다고 해도 될까요?' })) }, false, '']
  const plain = renderToStaticMarkup(createElement(TaskApprovals, { botId: 'friend-aa' }))
  expect(plain).toContain('누리&#x27;s bot asked')
  expect(plain).toContain('합판 얼마 주고 샀어요?')
  expect(plain).toContain('합판은 한 장 삼만 원에 샀다고 해도 될까요?')
  expect(plain).not.toContain('May I tell them')
  expect(buttons(plain)).toEqual(['Don&#x27;t tell', 'Tell'])
})

it('nothing on a shared-info list is clipped: every rule for it lets a long title, audience or first line wrap in full', () => {
  const css = readFileSync(new URL('../src/renderer/src/list.css', import.meta.url), 'utf8')
  const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter(([, selector]) => /\.shared\b/.test(selector!))
  expect(rules.length).toBeGreaterThan(3)
  for (const [, selector, body] of rules) expect(body, selector).not.toMatch(/nowrap|ellipsis|line-clamp|overflow:\s*hidden|max-height/)
  expect(rules.find(([, selector]) => selector!.trim() === '.shared')![2]).toMatch(/overflow-wrap:\s*anywhere/)
})

it('a decision card never clips its words: every rule lets a long question, label or option wrap in full', () => {
  const css = readFileSync(new URL('../src/renderer/src/decision-card.css', import.meta.url), 'utf8')
  const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter(([, selector]) => /\.decision-/.test(selector!))
  expect(rules.length).toBeGreaterThan(10)
  for (const [, selector, body] of rules) expect(body, selector).not.toMatch(/nowrap|ellipsis|line-clamp|overflow:\s*hidden/)
})
