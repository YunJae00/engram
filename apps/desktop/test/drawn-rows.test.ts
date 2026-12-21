import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { BotMessages } from '../src/renderer/src/components/BotMessages.js'
import type { BotMessage } from '../src/renderer/src/lib/botThreads.js'

vi.mock('../src/renderer/src/api.js', () => ({ api: {}, apiErrorText: (text: string) => text }))

const cards = (messages: BotMessage[]): number =>
  renderToStaticMarkup(createElement(BotMessages, { messages, busy: false, workLines: [] })).split('class="bubble-msg assistant"').length - 1
const said = (...texts: string[]): BotMessage[] => [{ role: 'user', text: '표 다시 보여줘', at: '2026-12-22T01:00:00.000Z' }, ...texts.map((text, index) => ({ role: 'assistant' as const, text, at: `2026-12-22T01:0${index + 1}:00.000Z` }))]

describe('every stored assistant row is drawn once, never hidden behind a later row that says the same', () => {
  const table = '| 품목 | 초안 | 우리 |\n| --- | --- | --- |\n| 가격 | 12,000 | |\n| 수량 | 300 | |'
  const answer = `초안 숫자를 우리 숫자 옆에 놓았어요.\n\n${table}\n\n빈칸을 채워 주시면 합계를 다시 낼게요.`

  it('keeps a first line the final answer repeats, an answer said twice and one said again with another file label', () => {
    expect(cards(said('시트부터 읽어볼게요.', `시트부터 읽어볼게요.\n\n${answer}`))).toBe(2)
    expect(cards(said(answer, answer))).toBe(2)
    expect(cards(said(answer, answer, answer))).toBe(3)
    expect(cards(said(`${answer}\n\n[report.xlsx](engram-artifact:a.xlsx)`, `${answer}\n\n- [보고서 열기](engram-artifact:a.xlsx)`))).toBe(2)
  })

  it('keeps two members of a group room who answer the same words', () => {
    const asked: BotMessage[] = [{ role: 'user', text: '내일 회의 괜찮아?', at: '2026-12-22T01:00:00.000Z' },
      { role: 'assistant', text: '네, 괜찮아요.', by: { id: 'a', name: '지우' }, at: '2026-12-22T01:00:02.000Z' },
      { role: 'assistant', text: '네, 괜찮아요.', by: { id: 'b', name: '서연' }, at: '2026-12-22T01:00:03.000Z' }]
    expect(cards(asked)).toBe(2)
  })

  it('keeps a scheduled result that repeats last week\'s, and distinct rows as before', () => {
    expect(cards(said('이번 주에는 팀이 한 일이 없어요.', '이번 주에는 팀이 한 일이 없어요.'))).toBe(2)
    expect(cards(said('합계는 12예요.', '정정할게요. 합계는 15예요.'))).toBe(2)
    expect(cards(said('잔액: -12', '잔액: 12'))).toBe(2)
  })
})
