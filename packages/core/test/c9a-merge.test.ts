import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { continuationPrompt, isSearchPage, settleMember, type TeamMember } from '../src/index.js'
import { readCard, type CardPart } from './result-card.js'

const r2 = JSON.parse(readFileSync(new URL('./fixtures/c9a-r2-helpers.json', import.meta.url), 'utf8')) as { members: TeamMember[] }
const host = (url: string): string => new URL(url).hostname
const search = (words: string): string => `https://search.naver.com/search.naver?query=${encodeURIComponent(words)}`

async function hired(helpers: readonly Pick<TeamMember, 'role' | 'brief' | 'result' | 'sources'>[]): Promise<CardPart[]> {
  const members = helpers.map((from, i): TeamMember => {
    const m: TeamMember = { id: `m${i + 1}`, parentId: null, depth: 1, role: from.role, brief: from.brief, lookup: true, background: true, state: 'working', sessionKey: `s${i}`, hiredAt: '2026-11-17T00:00:00Z' }
    Object.assign(m, { state: 'done', result: from.result, ...(from.sources ? { sources: from.sources } : {}) })
    return m
  })
  return readCard(continuationPrompt({ id: 't', goal: '새 폰 세 대 가격과 출시일', botId: 'lead', state: 'waiting', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [], team: { members, hires: members.length, maxHires: 8, maxDepth: 3, big: false } }, 'report')).parts
}

test('c9a R2 → k1: the stored three helpers reach the lead as three results with the pages each wrote, and a platform post is named by its platform', async () => {
  const out = await hired(r2.members)
  expect(out.map(m => [m.who, m.state])).toEqual(r2.members.map((_, i) => [`helper ${i + 1}`, 'done']))
  expect(out.map(m => m.result)).toEqual(r2.members.map(m => m.result))
  expect(out.map(m => m.sources)).toEqual(r2.members.map(m => m.sources))
  const written = out.flatMap(m => m.result!.match(/https?:\/\/[^\s),]+/g) ?? [])
  expect(written).toContain('https://smartstore.naver.com/main/products/12990053235')
  expect(written).toContain('https://cafe.naver.com/appletouch/2303631')
  expect(written.some(isSearchPage)).toBe(false)
  expect(new Set(written.map(host)).size).toBeGreaterThanOrEqual(3)
  for (const m of out) expect(m.result, m.who).toMatch(/\d.*(원|달러)/)
})

test('c9a R2 → k1: a hand-back keeps its words and addresses byte for byte, in the order the teammate gave them', () => {
  const ferry: TeamMember = { id: 'm1', parentId: null, depth: 1, role: 'ferry', brief: '목포 제주 여객선 요금과 첫 배 시간 조사', lookup: true, state: 'working', sessionKey: 's1', hiredAt: '' }
  const items = [{ text: '요금: 일반석 3만 2천 원', sources: ['https://www.hankyung.com/article/2026111700021'] }, { text: '첫 배: 오전 9시 출항', sources: ['https://blog.naver.com/port/7'] }]
  settleMember(ferry, { answer: '', handBack: { items, status: 'done' } }, '2026-11-17T00:00:00Z')
  expect(ferry.result).toBe('요금: 일반석 3만 2천 원\n첫 배: 오전 9시 출항')
  expect(ferry.handBack!.items).toEqual(items)
  expect(ferry.sources).toEqual(['https://www.hankyung.com/article/2026111700021', 'https://blog.naver.com/port/7'])
  expect(isSearchPage(search('목포 제주 여객선 요금'))).toBe(true)
})

test('c9a r3 (Codex r2) → k1: only the addresses the teammate handed back are its sources; pages it merely read are not added', () => {
  const m: TeamMember = { id: 'm1', parentId: null, depth: 1, role: 'ferry', brief: '완도 여객선 요금', lookup: true, state: 'working', sessionKey: 's1', hiredAt: '' }
  const article = 'https://www.hankyung.com/article/2026111700033'
  settleMember(m, { answer: '', handBack: { items: [{ text: '요금: 2만 8천 원', sources: [article] }], status: 'done' } }, '2026-11-17T00:00:00Z')
  expect(m.sources).toEqual([article])
  expect(m.review).toEqual({ ok: true, note: 'auto: sourced lookup' })
})

test('c9a R2: a search page is told from a real page', () => {
  expect(isSearchPage(search('x'))).toBe(true)
  expect(isSearchPage('https://cafe.naver.com/a/1')).toBe(false)
})
