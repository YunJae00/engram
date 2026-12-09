import { beforeEach, expect, test } from 'vitest'
import { lineOf } from '../../../packages/core/src/list-rows.js'
import { fakeClock } from './helpers/fake-clock.js'

beforeEach(() => { fakeClock() })

test('a list row line removes formatting, keeps the first said line and bounds long text', () => {
  expect(lineOf('**Hello** [site](https://example.com)\nagain')).toBe('Hello site')
  expect(lineOf('\n\n# Title\n- item')).toBe('Title')
  expect(lineOf('> quoted `code` ~~gone~~ | cell')).toBe('quoted code gone cell')
  expect(lineOf('1. first step')).toBe('first step')
  expect(lineOf('![chart](a.png) done')).toBe('chart done')
  expect(lineOf(String.raw`Open C:\My notes\n\nfile.txt`)).toBe(String.raw`Open C:\My notes\n\nfile.txt`)
  expect(lineOf('word '.repeat(1_000_000))).toHaveLength(120)
  expect(lineOf('   \n  ')).toBe('')
})

test('a long malformed message is bounded work, not a stalled list', () => {
  for (const text of ['['.repeat(60_000), '[a]('.repeat(15_000)]) {
    const started = performance.now()
    expect(lineOf(text)).toHaveLength(120)
    expect(performance.now() - started).toBeLessThan(200)
  }
})

test('a link becomes its text only', () => {
  expect(lineOf('See [the page](https://example.com/page) now')).toBe('See the page now')
})
