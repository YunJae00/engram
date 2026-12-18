import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

const held = vi.hoisted(() => ({ states: [] as unknown[] }))
vi.mock('react', async real => {
  const react = await real<typeof import('react')>()
  return { ...react, useState: (start: unknown) => held.states.length ? [held.states.shift(), () => undefined] : react.useState(start) }
})
vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: () => () => undefined, personKnown: async () => [] } }))
const { MySheet } = await import('../src/renderer/src/list/Sheets.js')

const sheet = (known: string[] | null) => { held.states = [known]; return renderToStaticMarkup(createElement(MySheet, { name: '하린', bots: 3, friends: 1, onClose: () => undefined })) }
const editable = /<(input|textarea|select)\b|contenteditable/

it('my profile lists what my bots keep about me, in their words, and nothing on it can be edited or pressed but close', () => {
  const html = sheet(['자전거로 출퇴근해요.', '보고서는 표로 받는 걸 좋아해요.'])
  expect(html).toContain('하린')
  expect(html).toContain('My bots 3 · Friends 1')
  expect(html).toContain('What my bots know about me')
  expect([...html.matchAll(/<li>([^<]+)<\/li>/g)].map(one => one[1])).toEqual(['자전거로 출퇴근해요.', '보고서는 표로 받는 걸 좋아해요.'])
  expect(html.match(/<button/g)).toHaveLength(1)
  expect(html).not.toMatch(editable)
})

it('with nothing kept yet my profile says how it fills, and it waits quietly before the first read', () => {
  expect(sheet([])).toContain('Nothing yet. Tell your bots about yourself in chat and it shows up here.')
  expect(sheet(null)).not.toContain('data-testid="my-known"')
})

it('the person has one way into their profile, their face and name at the foot of the list beside settings, and no profile block above the search', () => {
  const list = readFileSync(new URL('../src/renderer/src/list/ListWindow.tsx', import.meta.url), 'utf8')
  expect(list.match(/setSheet\('me'\)/g)).toHaveLength(1)
  expect(list).toMatch(/<footer className="list-foot">\s*<button className="list-chip" data-testid="list-me"[^>]*onClick=\{\(\) => setSheet\('me'\)\}/)
  expect(list).not.toMatch(/list-profile|className="list-me"/)
  expect(readFileSync(new URL('../src/renderer/src/list.css', import.meta.url), 'utf8')).not.toMatch(/\.list-me\b/)
})
