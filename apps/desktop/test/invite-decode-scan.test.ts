import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const SCANNED = ['apps/desktop/src', 'packages/core/src']
const OWNERS = ['packages/core/src/friend-invite.ts', 'packages/core/src/friend-invite-text.ts']
const SECOND_ROUTE = [/:\\?\/\\?\/friend\b/, /OP0/, /base58/i, /\bopenLink\b/]

const files = (dir: string): string[] => readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory() ? files(`${dir}/${entry.name}`) : /\.tsx?$/.test(entry.name) && !entry.name.endsWith('.test.ts') ? [`${dir}/${entry.name}`] : [])

function secondRoutes(read: (file: string) => string = file => readFileSync(join(ROOT, file), 'utf8')): string[] {
  return SCANNED.flatMap(files).filter(file => !OWNERS.includes(file)).flatMap(file => read(file).split('\n').flatMap((line, at) => SECOND_ROUTE.some(one => one.test(line)) ? [`${file}:${at + 1}`] : []))
}

it('only the invite module and its link pattern know how an invite looks, so the sheet, the deep link, the chat tool, a scanned picture and the chat card all read through them', () => {
  expect(secondRoutes()).toEqual([])
})

it('a planted second reader is caught wherever it hides', () => {
  const planted = (file: string) => file.endsWith('list/Sheets.tsx') ? 'const mine = text.match(/openus:\\/\\/friend\\/(\\S+)/)' : file.endsWith('main/ipc.ts') ? 'if (text.startsWith(\'OP0\')) return' : ''
  expect(secondRoutes(planted)).toEqual(['apps/desktop/src/main/ipc.ts:1', 'apps/desktop/src/renderer/src/list/Sheets.tsx:1'])
})
