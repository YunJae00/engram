import { expect, test } from 'vitest'
import { createBot } from '../src/bots.js'
import { employeeWriteBack, teamRecord } from '../src/company-tools.js'
import { continuationPrompt, type HandBack, type TeamMember } from '../src/delegated-tasks.js'
import { inside } from './outside-text.js'
import { initVault } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'
import { settleMember } from '../src/team-hire-tools.js'
import { link } from './result-card.js'

test('the record line counts single items, never a listing page or the full-list line', async () => {
  const paths = await initVault(await tmpVaultRoot('stack12-record'))
  const bot = await createBot(paths, { name: '나래' })
  const data = { facts: [
    { text: '12월 3일 광주에서 AI 밋업이 열려요.', url: 'https://g.example/1', site: 'g', name: '광주 AI 밋업' },
    { text: '12월 9일 광주에서 해커톤이 열려요.', url: 'https://g.example/2', site: 'g' },
    { text: '광주 IT 행사 모음이에요.', url: 'https://g.example/list', site: 'g', listing: true as const },
    { text: '', url: 'https://g.example/all', site: 'g', rest: true as const },
  ] }
  await employeeWriteBack(paths, { botId: bot.id, brief: '다음 달 광주 IT 행사 일정', result: 'x', title: '다음 달 광주 IT 행사 일정', data }, new Date('2026-11-18T10:00:00+09:00'))
  expect((await teamRecord(paths)).facts.map(f => f.text)).toEqual(['다음 달 광주 IT 행사 일정 → 광주 AI 밋업 등 2개 찾았어요 (나래, 2026-11-18)'])
})

test('a teammate who hands back a listing page beside its own items is passed on as written: no label, no item added or taken away', () => {
  const back: HandBack = { status: 'done', items: [
    { text: '12월 7일 강변 자전거 정비 교실이 열려요.', sources: ['https://bikeshop.example/class/7'] },
    { text: '12월 14일 초보 라이딩 모임이 있어요.', sources: ['https://bikeshop.example/ride/14'] },
    { text: '그 밖의 모임은 이 목록에 모여 있어요.', sources: ['https://bikeshop.example/events'] },
  ] }
  const m: TeamMember = { id: 'r1', parentId: null, depth: 1, role: '단비', botId: 'bot-r1', brief: '다음 달 자전거 가게 행사 일정', state: 'working', sessionKey: 'r1', hiredAt: '2026-11-18T00:00:00Z', lookup: true, background: true }
  settleMember(m, { answer: '', handBack: back }, '2026-11-18T00:00:09Z')
  expect(m.handBack).toEqual(back)
  const card = continuationPrompt({ id: 't', goal: m.brief, botId: 'lead', state: 'waiting', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [], team: { members: [m], hires: 1, maxHires: 6, maxDepth: 2, big: false } }, 'report')
  expect(card).toContain('- 단비 [done]:')
  expect(inside(card, '단비')).toBe(back.items.map((item, i) => `${item.text}[${i + 1}:${link(item.sources[0]!)}]`).join('\n'))
})
