import { expect, test } from 'vitest'
import { createBot } from '../src/bots.js'
import { teamTool } from '../src/team-tools.js'
import { askedCount, employeeWriteBack, handoffBrief, jobTitle, partOutcome, teamRecord } from '../src/company-tools.js'
import { continuationPrompt, type TeamMember } from '../src/delegated-tasks.js'
import { settleMember } from '../src/team-hire-tools.js'
import { initVault } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'
import { readCard, type CardPart } from './result-card.js'

const NOW = new Date('2026-11-18T03:00:00Z')
const at = new Date(NOW.getTime() - 5_000).toISOString()
const member = (over: Partial<TeamMember> & Pick<TeamMember, 'id' | 'role' | 'brief'>): TeamMember => ({ parentId: null, depth: 1, botId: `bot-${over.id}`, lookup: true, background: true, state: 'hired', sessionKey: `s-${over.id}`, hiredAt: at, ...over })
const settled = (m: TeamMember, answer: string, sources: string[] = []): TeamMember => {
  settleMember(m, { answer: '', handBack: { items: [{ text: answer, sources }], status: 'done' } }, NOW.toISOString())
  return m
}
const unhanded = (m: TeamMember, answer: string): TeamMember => {
  settleMember(m, { answer }, NOW.toISOString())
  return m
}
const prompt = (members: TeamMember[]): string => continuationPrompt({ id: 't', goal: 'g', botId: 'lead', state: 'waiting', turns: 1, createdAt: at, updatedAt: at, approvals: [], log: [], team: { members, hires: members.length, maxHires: 8, maxDepth: 3, big: false } }, 'report')
const back = (members: TeamMember[]): CardPart[] => readCard(prompt(members)).parts
const count = (text: string, piece: string): number => text.split(piece).length - 1

test('A2: a part that stopped mid-way without a hand-back reaches the lead as unfinished with no words, beside the finished parts; the host writes no line for it', () => {
  const yeosu = settled(member({ id: 'm1', role: '민준', brief: '이번 달 여수 여객선 시간표 변경 조사', title: '여수' }), '여수는 11월 6일부터 첫 배가 7시 40분이에요. https://ferry.example.kr/yeosu/11234', ['https://ferry.example.kr/yeosu/11234'])
  const mokpo = unhanded(member({ id: 'm2', role: '지아', brief: '이번 달 목포 여객선 시간표 변경 조사', title: '목포' }), '목포 터미널 공지를 보고 있었는데')
  const tongyeong = settled(member({ id: 'm3', role: '하율', brief: '이번 달 통영 여객선 시간표 변경 조사', title: '통영' }), '통영은 11월 3일부터 욕지도행이 한 편 늘었어요. https://ferry.example.kr/tongyeong/2026', ['https://ferry.example.kr/tongyeong/2026'])
  const out = back([yeosu, mokpo, tongyeong])
  expect(out.map(r => [r.who, r.state])).toEqual([['민준', 'done'], ['지아', 'ended:no-result'], ['하율', 'done']])
  expect(out[1]).toEqual({ who: '지아', part: '목포', state: 'ended:no-result' })
  expect([mokpo.state, mokpo.unfinished, mokpo.result]).toEqual(['done', true, undefined])
  expect(mokpo.review).toBeUndefined()
  expect([yeosu.review?.ok, tongyeong.review?.ok]).toEqual([true, true])
  expect(count(JSON.stringify(out), '지아')).toBe(1)
  expect(partOutcome(mokpo)).toBe('unfinished')
})

test('B1: a hand-off reaches the lead as who found what and who made what from it, each under the one label its card row shows and nowhere a second time', () => {
  const find = '서면 골목 밀면집이 줄 서는 곳이에요. https://busan.example.kr/eat/77'
  const giver = settled(member({ id: 'm1', role: '하율', brief: '이번 주 부산 맛집 찾아봐', title: '이번 주 부산 맛집 찾기', then: { botId: 'bot-m2', who: '지아', brief: '소개 글 두 편 써줘' } }), find, ['https://busan.example.kr/eat/77'])
  const lines = '시원한 육수 한 모금에 여름이 물러가요\n줄 서도 아깝지 않은 한 그릇'
  const writer = settled(member({ id: 'm2', role: '지아', title: '소개 글 두 편 쓰기', brief: handoffBrief('소개 글 두 편 써줘', '하율', giver.result!, giver.brief) }), lines)
  const text = prompt([giver, writer])
  expect(readCard(text).parts).toEqual([{ who: '하율', part: '이번 주 부산 맛집 찾기', state: 'done', result: find, sources: ['https://busan.example.kr/eat/77'] }, { who: '지아', part: '소개 글 두 편 쓰기', state: 'done', result: lines }])
  expect(text.match(/쓰기|찾기/g)).toEqual(['찾기', '쓰기'])
  expect(['다음 달 대전 보드게임 모임 일정', '이번 주 광주 날씨 알아봐', '지난달 판교 밋업 정리'].map(jobTitle)).toEqual(['다음 달 대전 보드게임 모임 일정', '이번 주 광주 날씨 알아보기', '지난달 판교 밋업 정리'])
})

test('B2: a date a teammate wrote once is there once, in the hand-off brief and in what the lead is handed, whatever wording the text uses', () => {
  const items = [
    { text: '부산 불꽃축제가 11월 8일 저녁에 열려요.', sources: ['https://fest.example.kr/fire'] },
    { text: '대전 보드게임 페어가 11월 3일부터 5일까지 열려요.', sources: ['https://game.example.kr/fair'] },
    { text: '청주 북페어가 열려요.', sources: ['https://book.example.kr/fair'], date: '11월 15일' },
  ]
  const m = member({ id: 'm1', role: '도윤', brief: '11월 축제 목록', title: '11월 축제' })
  settleMember(m, { answer: '', handBack: { items, status: 'done' } }, NOW.toISOString())
  expect(m.result).toBe(`${items[0]!.text}\n${items[1]!.text}\n청주 북페어가 열려요. (11월 15일)`)
  const shown = back([m])[0]!.result!
  for (const date of ['11월 8일', '11월 3', '11월 15일']) expect(shown.split(date)).toHaveLength(2)
  const brief = handoffBrief('홍보 문구 하나 써줘', '도윤', m.result!, m.brief)
  for (const date of ['11월 8일', '11월 3', '11월 15일']) expect(brief.split(date)).toHaveLength(2)
})

test('B3: a page that lists many, written beside the single items, stays in the teammate\'s result with its own address, so the lead can say where the whole list is', () => {
  const brief = '다음 달 대전 보드게임 모임 일정'
  const answer = ['- 12월 6일 둔산동에서 보드게임 모임이 열려요. https://board.example.kr/daejeon/1206', '- 12월 27일 유성에서 보드게임 모임이 열려요. https://board.example.kr/daejeon/1227', '- 나머지 모임은 카페 일정 페이지에 모여 있어요. https://board.example.kr/daejeon/schedule'].join('\n')
  const m = settled(member({ id: 'm1', role: '서아', brief, title: jobTitle(brief) }), answer, ['https://board.example.kr/daejeon/schedule'])
  expect(m.result).toBe(answer)
  const handed = back([m])[0]!
  expect(handed.result!.split('\n')).toHaveLength(3)
  expect(handed.result).toContain('https://board.example.kr/daejeon/schedule')
  expect(handed).toMatchObject({ who: '서아', state: 'done', sources: ['https://board.example.kr/daejeon/schedule'] })
  expect(m.review).toEqual({ ok: true, note: 'auto: sourced lookup' })
})

test('B4: the record line holds the job and one short clause; the team tool lists the job lines only', async () => {
  const paths = await initVault(await tmpVaultRoot('c12a-record'))
  const bot = await createBot(paths, { name: '서아' })
  const data = { facts: [{ text: '12월 6일 둔산동에서 보드게임 모임이 열려요.', url: 'https://a.example/1', site: 'a', name: '둔산동 보드게임 모임' }, { text: '12월 20일 유성에서 모임이 열려요.', url: 'https://a.example/2', site: 'a' }, { text: 'c', url: 'https://a.example/3', site: 'a' }, { text: 'd', url: 'https://a.example/4', site: 'a' }] }
  await employeeWriteBack(paths, { botId: bot.id, brief: '다음 달 대전 보드게임 모임 일정', result: '12월 6일 둔산동에서 보드게임 모임이 열려요. — https://a.example/1', title: '다음 달 대전 보드게임 모임 일정', data }, NOW)
  await employeeWriteBack(paths, { botId: bot.id, brief: '인스타 문구 2개 써줘', result: '1. 가\n2. 나', title: '인스타 문구 2개 쓰기', data: { facts: [], items: ['가', '나'] } }, NOW)
  const lines = (await teamRecord(paths)).facts.map(f => f.text)
  expect(lines).toEqual([`다음 달 대전 보드게임 모임 일정 → 둔산동 보드게임 모임 등 4개 찾았어요 (서아, 2026-11-18)`, `인스타 문구 2개 쓰기 → 2개 써 왔어요 (서아, 2026-11-18)`])
  const note = await teamTool(paths, () => undefined).run({ done: ['2026-11-18', '2026-11-18'] }, { task: '' })
  expect(note).toContain('다음 달 대전 보드게임 모임 일정 → 둔산동 보드게임 모임 등 4개 찾았어요 (서아, 2026-11-18)')
  expect(note).toContain('2개 써 왔어요 (서아, 2026-11-18)')
  expect(note).not.toMatch(/12월 6일|유성/)
})

test('A1 contract: a teammate cut off while it had only said what it was about to do is unfinished, and the host writes nothing for it', () => {
  const m = unhanded(member({ id: 'm1', role: '지아', brief: '이번 달 목포 여객선 시간표 변경 조사' }), '공지 게시판을 확인해 볼게요.')
  expect([m.state, m.unfinished, m.result, m.sources]).toEqual(['done', true, undefined, undefined])
  expect(back([m])).toEqual([{ who: '지아', state: 'ended:no-result' }])
  expect(partOutcome(m)).toBe('unfinished')
})

test('r2 B3: a lone page that lists many is handed back as the teammate wrote it, whatever the ask says; a counted ask is still read as its count', () => {
  const line = '광주 독서 모임 게시판에 이번 겨울 모임이 여럿 올라와 있어요. https://read.example.kr/gwangju/board'
  for (const [brief, asked] of [['광주 독서 모임 세 가지만 추려줘', 3], ['광주에서 갈 만한 독서 모임 하나 찾아봐', 0]] as const) {
    const m = settled(member({ id: 'g', role: '하람', brief }), line, ['https://read.example.kr/gwangju/board'])
    expect(askedCount(brief)).toBe(asked)
    expect(m.result).toBe(line)
    expect(back([m])[0]!.result).toBe(line)
    expect(partOutcome(m)).toBe('found')
  }
})

test('r2/r3 B3: in the team record a page that lists many, or the rest of one, is never counted as an item found', async () => {
  const paths = await initVault(await tmpVaultRoot('c12a-listing'))
  const bot = await createBot(paths, { name: '나래' })
  const page = { text: '울산 러닝 크루 페이지에 모임 네 개가 있어요.', url: 'https://run.example.kr/ulsan', site: '런크루', listing: true as const }
  const other = { text: '포항 러닝 크루 목록에 모임이 여럿 있어요.', url: 'https://run.example.kr/pohang', site: '런크루', listing: true as const, rest: true as const }
  const one = { text: '1월 9일 태화강에서 저녁 러닝이 있어요.', url: 'https://run.example.kr/ulsan/0109', site: '런크루', date: '1월 9일', name: '태화강 저녁 러닝' }
  await employeeWriteBack(paths, { botId: bot.id, brief: '울산 러닝 모임', result: one.text, title: '울산 러닝 모임', data: { facts: [one, page, other] } }, NOW)
  await employeeWriteBack(paths, { botId: bot.id, brief: '포항 러닝 모임', result: page.text, title: '포항 러닝 모임', data: { facts: [page] } }, NOW)
  expect((await teamRecord(paths)).facts.map(f => f.text)).toEqual(['울산 러닝 모임 → 태화강 저녁 러닝 찾았어요 (나래, 2026-11-18)', '포항 러닝 모임 → 찾았어요 (나래, 2026-11-18)'])
})
