import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { repoName } from './helpers/repo.js'

const RENDERER = fileURLToPath(new URL('../src/renderer/', import.meta.url))
const OPT_OUT = /\btranslate=["'{]/

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory() ? files(join(dir, entry.name)) : /\.(tsx?|html)$/.test(entry.name) ? [join(dir, entry.name)] : [])

const optOuts = (read: (file: string) => string): string[] => files(RENDERER).flatMap(file =>
  read(file).split('\n').flatMap((line, at) => OPT_OUT.test(line) ? [`${repoName(file)}:${at + 1}`] : []))

it('no screen text is marked as outside the UI language, so machine text never reaches the screen under a language opt-out', () => {
  expect(optOuts(file => readFileSync(file, 'utf8'))).toEqual([])
})

it('a planted opt-out on any element is caught', () => {
  const planted = (file: string) => file.endsWith('Sheets.tsx') ? '<code translate="no">{token}</code>' : file.endsWith('App.tsx') ? '<span translate={false}>{id}</span>' : ''
  expect(optOuts(planted).sort()).toEqual(['apps/desktop/src/renderer/src/App.tsx:1', 'apps/desktop/src/renderer/src/list/Sheets.tsx:1'])
})
