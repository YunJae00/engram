import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

vi.mock('../src/renderer/src/api.js', () => ({ api: { chatAttachmentPreview: async () => ({}) } }))
const { Answer } = await import('../src/renderer/src/components/Answer.js')

const anchors = (html: string) => [...html.matchAll(/<a [^>]*>/g)].map(match => match[0])

it('every web link in an answer, inline, in a table or as a site chip, opens outside the app on a plain click', () => {
  const text = '부산 날씨는 [기상청 예보](https://www.weather.go.kr/w/busan) 기준이에요.\n\n| 도시 | 출처 |\n|---|---|\n| 광주 | [광주 시청 안내 페이지 전체 보기](http://gwangju.example.kr/notice?id=7) |\n\n자세한 건 https://news.example.org/a/1 이랑 http://data.example.net/b 에 있어요.'
  const links = anchors(renderToStaticMarkup(createElement(Answer, { text })))
  const web = links.filter(tag => /href="https?:/.test(tag))
  expect(links.filter(tag => tag.includes('class="answer-site"')).length).toBe(2)
  expect(web.length).toBeGreaterThanOrEqual(6)
  for (const tag of web) expect(tag).toMatch(/target="_blank" rel="noopener noreferrer"/)
})

it('an unsafe address stays plain words with no link at all', () => {
  const html = renderToStaticMarkup(createElement(Answer, { text: '[여기 눌러](javascript:alert(1)) 또는 [파일](file:///etc/hosts)', compact: true }))
  expect(anchors(html)).toEqual([])
  expect(html).toContain('여기 눌러')
})
