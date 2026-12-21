import { expect, it } from 'vitest'
import { answerHtml, streamParts } from '../src/renderer/src/markdown.js'

const textOf = (html: string) => html.replace(/<[^>]+>/g, '')

it('keeps finished blocks still while the open paragraph, heading, or code fence grows', () => {
  const early = streamParts('첫째 단락.\n\n둘')
  const later = streamParts('첫째 단락.\n\n둘째 문장')
  expect(early.settled).toBe(later.settled)
  expect(early.settled).toBe('첫째 단락.\n\n')
  expect(later.tail).toBe('둘째 문장')
  expect(answerHtml(early.settled)).toBe(answerHtml(later.settled))
  expect(textOf(answerHtml(later.settled) + answerHtml(later.tail))).toContain('첫째 단락.')
  expect(textOf(answerHtml(later.tail))).not.toContain('첫째')

  const heading = streamParts('# 제목\n본문')
  expect(heading.settled).toBe('# 제목\n')
  expect(heading.tail).toBe('본문')

  const open = streamParts('설명.\n\n```ts\nconst a = 1')
  expect(open.settled).toBe('설명.\n\n')
  expect(open.tail.startsWith('```ts')).toBe(true)
  const inside = streamParts('```\n\nstill code')
  expect(inside.settled).toBe('')
  expect(inside.tail).toContain('still code')

  const closed = streamParts('```ts\nconst a = 1\n```\n다음')
  expect(closed.tail).toBe('다음')
  expect(closed.settled).toContain('const a = 1')
  expect(closed.settled).not.toContain('다음')
  expect(answerHtml(closed.settled)).toContain('language-ts')
})

it('closes an open emphasis, code span or link at the streaming edge and drops a mark with nothing after it yet', () => {
  expect(streamParts('가격은 **1,385').tail).toBe('가격은 **1,385**')
  expect(streamParts('Use *only the ').tail).toBe('Use *only the*')
  expect(streamParts('run `npm i').tail).toBe('run `npm i`')
  expect(streamParts('was ~~old').tail).toBe('was ~~old~~')
  expect(streamParts('**a *b').tail).toBe('**a *b***')
  expect(streamParts('Done **').tail).toBe('Done')
  expect(streamParts('See [the ').tail).toBe('See [the]()')
  expect(streamParts('See [').tail).toBe('See')
  expect(streamParts('See [the page](https://exa').tail).toBe('See [the page]()')
  expect(streamParts('See [the page](https://example.com) and **more').tail).toBe('See [the page](https://example.com) and **more**')
  expect(streamParts('* item one\n* item **tw').tail).toBe('* item one\n* item **tw**')
  expect(streamParts('Kept `**` literal and \\*escaped').tail).toBe('Kept `**` literal and \\*escaped')
  expect(textOf(answerHtml(streamParts('See [the page](https://exa').tail)).trim()).toBe('See the page')
  expect(answerHtml(streamParts('See [the page](https://exa').tail)).not.toContain('href')
  expect(answerHtml(streamParts('가격은 **1,385').tail)).toContain('<strong>1,385</strong>')
  expect(streamParts('```\n**open').tail).toBe('```\n**open')
})

it('holds a streaming table back until its delimiter row has ended', () => {
  expect(streamParts('Two boats:\n\n| Boat | Leaves').tail).toBe('')
  expect(streamParts('Two boats:\n\n| Boat | Leaves |\n').tail).toBe('')
  expect(streamParts('Two boats:\n\n| Boat | Leaves |\n|---|--').tail).toBe('')
  expect(streamParts('Lead line\n| Boat | Leaves |').tail).toBe('Lead line')
  const ready = streamParts('Two boats:\n\n| Boat | Leaves |\n|---|---|\n| Gull')
  expect(ready.tail).toBe('| Boat | Leaves |\n|---|---|\n| Gull')
  expect(answerHtml(ready.tail)).toContain('<table>')
  expect(answerHtml(streamParts('| Boat | Leaves |\n|---|---|\n').tail)).toContain('>Boat</th>')
  expect(streamParts('| a |\n| b |\n| c').tail).toBe('| a |\n| b |\n| c')
})
