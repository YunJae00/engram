import { expect, test } from 'vitest'
import { AUTO_REVIEW, settleMember } from '../src/team-hire-tools.js'
import type { HandBack, TeamMember } from '../src/delegated-tasks.js'

const AT = '2026-11-20T02:00:00Z'
const hired = (over: Partial<TeamMember> = {}): TeamMember => ({ id: 'p1', parentId: null, depth: 1, role: '한결', brief: '동네 수영장 자유 수영 시간', state: 'working', sessionKey: 's', hiredAt: AT, lookup: true, botId: 'bot-p1', ...over })

test('a teammate\'s hand-back settles as written: its items with their days become the result, their pages the sources, and the part counts as reviewed', () => {
  const pool = hired()
  const back: HandBack = { status: 'done', items: [{ text: '자유 수영은 저녁 7시부터예요.', sources: ['https://pool.example/hours'] }, { text: '월요일은 쉬어요.', sources: ['https://pool.example/closed'], date: '2026-11-23' }] }
  settleMember(pool, { answer: '', handBack: back }, AT)
  expect(pool.state).toBe('done')
  expect(pool.handBack).toEqual(back)
  expect(pool.result).toBe('자유 수영은 저녁 7시부터예요.\n월요일은 쉬어요. (2026-11-23)')
  expect(pool.sources).toEqual(['https://pool.example/hours', 'https://pool.example/closed'])
  expect(pool.review).toEqual({ ok: true, note: AUTO_REVIEW })
  expect(pool.finishedAt).toBe(AT)
})

test('a part that ends without a hand-back is unfinished with no words of its own; a question waits for the person', () => {
  const plain = hired()
  settleMember(plain, { answer: '자유 수영은 저녁 7시부터예요. https://pool.example/hours' }, AT)
  expect(plain).toMatchObject({ state: 'done', unfinished: true })
  expect(plain.result).toBeUndefined()
  expect(plain.sources).toBeUndefined()
  expect(plain.review).toBeUndefined()
  const asking = hired()
  settleMember(asking, { answer: '어느 지점인지 알려 주세요.', asked: true }, AT)
  expect(asking.state).toBe('waiting')
  expect(asking.result).toBe('어느 지점인지 알려 주세요.')
})
