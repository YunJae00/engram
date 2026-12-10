import { expect, it } from 'vitest'
import { repoSources } from './helpers/repo.js'

const SCANNED = ['apps/desktop/src/main', 'apps/desktop/src/shared', 'packages/core/src']
const OWNERS = { sessions: 'apps/desktop/src/main/lan-relay.ts', here: 'packages/core/src/presence.ts' }
const RULES: [string, RegExp, string][] = [
  ['holds friend sessions', /Map<[^>]*\bSession\b/, OWNERS.sessions],
  ['makes connected from a connection', /\bconnected:\s*[^,}\n]*\bsessions?\b/i, OWNERS.here],
  ['decides a friend is on', /(?<![!=]==\s*|\|\s*)'online'(?!\s*\|)/, OWNERS.here],
]

function secondSources(read: (file: string, text: string) => string = (_, text) => text): string[] {
  return repoSources(SCANNED).filter(([file]) => !file.endsWith('.test.ts')).flatMap(([file, text]) => read(file, text).split('\n').flatMap((line, at) => RULES.filter(([, rule, owner]) => file !== owner && rule.test(line)).map(([what]) => `${file}:${at + 1} ${what}`)))
}

it('a friend\'s on or off state has one source: only the LAN adapter keeps connections and only presence says a friend is on', () => {
  expect(secondSources()).toEqual([])
})

it('a planted connection map, a connected flag read off a connection, and an on state made elsewhere are each caught, while a comparison or a type is not', () => {
  const planted = (file: string) => file.endsWith('main/rooms.ts') ? [
    'const open = new Map<string, Session>()',
    'rows.push({ connected: open.has(id) || sessions.has(id) })',
    'const state: Here = linked ? \'online\' : \'offline\'',
    'const fine = here.state(id) === \'online\'',
    'type Said = \'online\' | \'offline\'',
  ].join('\n') : ''
  expect(secondSources(planted)).toEqual([
    'apps/desktop/src/main/rooms.ts:1 holds friend sessions',
    'apps/desktop/src/main/rooms.ts:2 makes connected from a connection',
    'apps/desktop/src/main/rooms.ts:3 decides a friend is on',
  ])
})
