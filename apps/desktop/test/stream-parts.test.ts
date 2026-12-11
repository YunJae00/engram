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
