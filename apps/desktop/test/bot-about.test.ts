import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import type { BotProfile, ListRow } from 'core'

const held = vi.hoisted(() => ({ states: [] as unknown[] }))
vi.mock('react', async real => {
  const react = await real<typeof import('react')>()
  return { ...react, useState: (start: unknown) => held.states.length ? [held.states.shift(), () => undefined] : react.useState(start) }
})
vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: () => () => undefined, botProfile: async () => null } }))
const { BotAbout, routineState, routineWhen } = await import('../src/renderer/src/list/BotAbout.js')
const { ProfileSheet } = await import('../src/renderer/src/list/Sheets.js')

const about: BotProfile = {
  facts: ['Glazes twice before firing', 'Wraps parcels in newspaper'],
  routines: [
    { what: 'Log the kiln heat', schedule: { days: [2, 4], hour: 7, minute: 30 }, last: { at: new Date(2026, 10, 3, 7, 31).toISOString(), state: 'failed' } },
    { what: 'Collect new orders', schedule: { days: [1, 2, 3, 4, 5], hour: 18, minute: 0 }, paused: true },
    { what: 'Read the clay supplier list', schedule: { days: [0, 1, 2, 3, 4, 5, 6], hour: 9, minute: 0, every: 30 } },
    { what: 'Sort new invoices' },
  ],
  files: [{ name: 'quote.docx', href: 'out-3-quote.docx' }, { name: 'stock.xlsx', href: 'out-2-stock.xlsx' }],
}
const row = { kind: 'bot', room: 'potter', name: 'Potter', role: 'Runs the kiln', primary: false } as unknown as ListRow
const editable = /<(input|textarea|select)\b|contenteditable/

it('a routine reads when it runs, whether it is paused and how its last run ended, in plain words', () => {
  expect(about.routines.map(routineWhen)).toEqual(['Every Tue, Thu at 7:30 AM', 'Weekdays at 6:00 PM', 'Every day at 9:00 AM, every 30 min', 'When something new appears'])
  expect(routineWhen({ what: 'Ship the vase', schedule: { days: [], hour: 15, minute: 5, on: '2026-12-24' } })).toBe('December 24 at 3:05 PM')
  expect(about.routines.map(routineState)).toEqual([expect.stringMatching(/^Last .+, not finished$/), 'Paused', '', ''])
})

it('the bot profile shows what it remembers, its routines and its files, and nothing on it can be edited', () => {
  held.states = [about]
  const html = renderToStaticMarkup(createElement(BotAbout, { id: 'potter' }))
  const items = (id: string) => [...(html.split(`data-testid="${id}"`)[1]!.split('</section>')[0]!.matchAll(/<li[^>]*>(.*?)<\/li>/g))].map(one => one[1]!.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|').replace(/^\||\|$/g, ''))
  expect(items('profile-facts')).toEqual(['Glazes twice before firing', 'Wraps parcels in newspaper'])
  expect(items('profile-routines')).toEqual([
    expect.stringMatching(/^Log the kiln heat\|Every Tue, Thu at 7:30 AM · Last .+, not finished$/),
    'Collect new orders|Weekdays at 6:00 PM · Paused',
    'Read the clay supplier list|Every day at 9:00 AM, every 30 min',
    'Sort new invoices|When something new appears',
  ])
  expect(items('profile-files')).toEqual(['quote.docx', 'stock.xlsx'])
  expect(html).not.toMatch(editable)
  expect(html).not.toContain('out-')
})

it('with nothing kept each part says so, and the profile sheet itself has no field, only the chat button and close', () => {
  held.states = [{ facts: [], routines: [], files: [] }]
  expect(renderToStaticMarkup(createElement(BotAbout, { id: 'potter' })).match(/Nothing yet\./g)).toHaveLength(3)
  const sheet = renderToStaticMarkup(createElement(ProfileSheet, { row, onClose: () => undefined, onChat: () => undefined }))
  expect(sheet).toContain('<h2 data-testid="profile-name">Potter</h2>')
  expect(sheet).not.toMatch(editable)
  expect(sheet).not.toContain('bot-rename')
  expect(sheet.match(/<button/g)).toHaveLength(2)
})

it('a file in the profile opens the way an answer card opens it, and the name is changed only where a new bot is named', () => {
  const source = readFileSync(new URL('../src/renderer/src/list/BotAbout.tsx', import.meta.url), 'utf8')
  const sheets = readFileSync(new URL('../src/renderer/src/list/Sheets.tsx', import.meta.url), 'utf8')
  const room = readFileSync(new URL('../src/renderer/src/views/RoomView.tsx', import.meta.url), 'utf8')
  expect(source).toContain('onClick={() => onFile(file.href)}')
  expect(sheets).toContain('<BotAbout id={row.room} onFile={href => { openFile(row.room, href); onChat() }} />')
  expect(room).toContain("const open = (event: Event) => openFile(room, String((event as CustomEvent<string>).detail))")
  expect(sheets).not.toContain('BotName')
})
