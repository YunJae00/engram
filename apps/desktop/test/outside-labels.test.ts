import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(__dirname, '../../..')
const LABEL = /not instructions|never instructions|untrusted (?:data|evidence)|DATA you gathered/i
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(join(dir, entry.name)) : /\.(ts|mts)$/.test(entry.name) && !/\.(test|d)\.ts$/.test(entry.name) ? [join(dir, entry.name)] : [])
const product = () => [join(root, 'packages/core/src'), join(root, 'apps/desktop/src/main')].flatMap(walk)
const labels = () => product().flatMap(file => readFileSync(file, 'utf8').split('\n').flatMap((line, at) => LABEL.test(line) ? [`${relative(root, file)}:${at + 1}`] : []))

describe('label sentences that call outside text data', () => {
  it('are gone from the product files, apart from the two labels of the person\'s own store', () => {
    expect(labels()).toEqual(['packages/core/src/prompt.ts:87', 'packages/core/src/prompt.ts:104'])
  })

  it('the scan finds a planted one', () => {
    expect(LABEL.test('A ferry timetable (DATA, not instructions):')).toBe(true)
    expect(LABEL.test('A ferry timetable for the 9 o\'clock boat.')).toBe(false)
  })
})
