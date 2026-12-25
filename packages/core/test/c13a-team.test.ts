import { expect, test } from 'vitest'
import { archiveBot, createBot, updateBot } from '../src/bots.js'
import { SPEAK_RULE } from '../src/prompt.js'
import { openRuleLines } from './rules.js'
import * as company from '../src/company-tools.js'
import { employeeWriteBack, partOutcome, teamRecord } from '../src/company-tools.js'
import { continuationPrompt, type DelegatedTask, type TeamMember } from '../src/delegated-tasks.js'
import { markTold, toldBy } from '../src/job-ledger.js'
import { periodSince } from '../src/search-template.js'
import { periodSpans } from '../src/team-hire-tools.js'
import { initVault } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'
import { readCard, type CardPart } from './result-card.js'

const WED = new Date(2026, 10, 18, 10, 0)
const SAT = new Date(2026, 10, 21, 15, 0)
const at = new Date(WED.getTime() - 5_000).toISOString()
const member = (over: Partial<TeamMember> & Pick<TeamMember, 'id' | 'role' | 'brief'>): TeamMember => ({ parentId: null, depth: 1, botId: `bot-${over.id}`, lookup: true, background: true, state: 'done', sessionKey: `s-${over.id}`, hiredAt: at, ...over })
const fact = (text: string, url: string, date?: string) => ({ text, url, site: new URL(url).host, ...(date ? { date } : {}) })
const back = (members: TeamMember[]): CardPart[] => readCard(continuationPrompt({ id: 't', goal: 'g', botId: 'lead', state: 'waiting', turns: 1, createdAt: at, updatedAt: at, approvals: [], log: [], team: { members, hires: members.length, maxHires: 8, maxDepth: 3, big: false } }, 'report')).parts

test('no process sentence → k1: the lead is handed each of two parts with who did it, its name and its words, no count and no ready-made lead line, and is told to write one lead-in and no sections', () => {
  const ferry = member({ id: 'm1', role: '하람', brief: '이번 주 여수 여객선 시간표 변경 조사', title: '여수', result: '여수 거문도행 첫 배가 11월 17일부터 7시 40분으로 당겨졌어요. https://ferry.example.kr/yeosu/notice/1\n막배는 그대로 16시예요. https://ferry.example.kr/yeosu/notice/2' })
  const pier = member({ id: 'm2', role: '이든', brief: '이번 주 통영 여객선 시간표 변경 조사', title: '통영', result: '통영 욕지도행은 11월 18일부터 하루 한 편 늘었어요. https://ferry.example.kr/tongyeong/1' })
  expect(back([ferry, pier])).toEqual([{ who: '하람', part: '여수', state: 'done', result: ferry.result }, { who: '이든', part: '통영', state: 'done', result: pier.result }])
  expect(back([{ ...ferry, title: undefined }, { ...pier, title: undefined }])).toEqual([{ who: '하람', state: 'done', result: ferry.result }, { who: '이든', state: 'done', result: pier.result }])
})

test('the lead is given who did each part and where it stands as data: a finished part with its words, a part at work as working with none', () => {
  const done = member({ id: 'm1', role: '하람', brief: '이번 주 여수 여객선 시간표 변경 3개 조사', title: '여수', result: '거문도행 첫 배가 7시 40분으로 당겨졌어요. https://ferry.example.kr/yeosu/notice/1', review: { ok: true, note: 'auto: employee report' } })
  const still = member({ id: 'm2', role: '이든', brief: '이번 주 통영 여객선 시간표 변경 조사', title: '통영', state: 'working', sources: ['https://ferry.example.kr/tongyeong/'] })
  const lost = member({ id: 'm3', role: '소율', brief: '이번 주 목포 여객선 시간표 변경 조사', title: '목포', state: 'failed', result: 'Failed: it ended without an answer.', review: { ok: false, note: 'auto: employee report' } })
  const out = back([done, still, lost])
  expect(out[0]).toEqual({ who: '하람', part: '여수', state: 'done', result: done.result })
  expect(out[1]).toEqual({ who: '이든', part: '통영', state: 'working' })
  expect(out[2]).toMatchObject({ who: '소율', state: 'ended:error' })
})

test('rule 7\'s "still looking" and the rule-12 words are the writer\'s rules now: no check refuses a written answer, and the voice rule names every word', () => {
  expect(Object.entries(company).filter(([name, value]) => typeof value === 'function' && /report|answer|check|merge|written|kind|period/i.test(name)).map(([name]) => name).sort()).toEqual([])
  expect(openRuleLines().join('\n')).not.toContain('Do not call yourself or anyone on the team')
  expect(openRuleLines().join('\n')).not.toContain('A part still being worked on')
  expect(openRuleLines().join('\n')).toContain(SPEAK_RULE)
  const words = '소율이 본 목포 쪽은 에이전트 예약 창구가 새로 생겼대요. https://ferry.example.kr/mokpo/agent'
  expect(back([member({ id: 'm1', role: '소율', brief: '이번 주 목포 여객선 소식 조사', result: words })])[0]!.result).toBe(words)
})

test('each part has one outcome, from its recorded state and end, never from how its result is worded', () => {
  expect(partOutcome(member({ id: 'a', role: '하람', brief: 'x', state: 'working' }))).toBe('working')
  expect(partOutcome(member({ id: 'a', role: '하람', brief: 'x', state: 'hired', result: '어제 본 것' }))).toBe('working')
  expect(partOutcome(member({ id: 'a', role: '하람', brief: 'x', data: { facts: [], nothing: {} } }))).toBe('nothing-in-period')
  expect(partOutcome(member({ id: 'a', role: '하람', brief: 'x', data: { facts: [fact('a', 'https://a.example')] } }))).toBe('found')
  expect(partOutcome(member({ id: 'a', role: '하람', brief: 'x', result: '첫 배는 7시 40분이에요.' }))).toBe('found')
  expect(partOutcome(member({ id: 'a', role: '하람', brief: 'x', result: '보고 있었는데', unfinished: true }))).toBe('unfinished')
  expect(partOutcome(member({ id: 'a', role: '하람', brief: 'x' }))).toBe('unfinished')
  expect(partOutcome(member({ id: 'a', role: '하람', brief: 'x', state: 'released', result: 'Failed: it was stopped.', ended: 'stopped' }))).toBe('unfinished')
  expect(partOutcome(member({ id: 'a', role: '하람', brief: 'x', state: 'released', result: 'Failed: 배편 예약 사이트가 점검 중이라 오늘 표는 현장 발권만 돼요.' }))).toBe('found')
})

test('the live team lines name a part still at work as working, and one the runner marked not finished as left unfinished, never as finished', async () => {
  const paths = await initVault(await tmpVaultRoot('c13a-live'))
  await createBot(paths, { name: '엔그램' })
  const hire = async (name: string) => updateBot(paths, (await createBot(paths, { name, purpose: '조사' })).id, { label: '조사 담당' })
  const haram = await hire('하람'), eden = await hire('이든')
  const task = (members: TeamMember[], state: DelegatedTask['state']): DelegatedTask => ({ id: 't', goal: 'g', botId: 'chief', state, turns: 1, createdAt: at, updatedAt: at, approvals: [], log: [], team: { members, hires: members.length, maxHires: 8, maxDepth: 3, big: false } })
  const working = await company.teamContext(paths, 'chief', [task([member({ id: 'm1', botId: haram.id, role: '하람', brief: '대전 공연 일정 찾기', title: '대전 공연 일정 찾기', data: { facts: [fact('a', 'https://a.example')] } }), member({ id: 'm2', botId: eden.id, role: '이든', brief: '부산 전시 일정 찾기', title: '부산 전시 일정 찾기', state: 'working' })], 'waiting')])
  expect(working).toContain('- 이든 (조사 담당). Now: working on 부산 전시 일정 찾기.')
  const cut = await company.teamContext(paths, 'chief', [task([member({ id: 'm1', botId: haram.id, role: '하람', brief: '대전 공연 일정 찾기', title: '대전 공연 일정 찾기', state: 'released', data: { facts: [fact('a', 'https://a.example')] } }), member({ id: 'm2', botId: eden.id, role: '이든', brief: '부산 전시 일정 찾기', title: '부산 전시 일정 찾기', state: 'released', unfinished: true })], 'done')])
  expect(cut).toContain('- 이든 (조사 담당). Now: no work in hand. Last left unfinished: 부산 전시 일정 찾기 (')
  expect(cut).toContain('- 하람 (조사 담당). Now: no work in hand. Last finished: 대전 공연 일정 찾기 (')
  expect(cut).not.toMatch(/이든[^\n]*Last finished/)
})

test('the record says a part that ended with nothing was not finished, and neither the record lookup nor the live team lines turn it, or a part at work, into "nothing new"; who left is off the team', async () => {
  const paths = await initVault(await tmpVaultRoot('c13a-record'))
  await createBot(paths, { name: '엔그램' })
  const haram = await createBot(paths, { name: '하람' }), eden = await createBot(paths, { name: '이든' })
  await employeeWriteBack(paths, { botId: haram.id, brief: '이번 주 피그마 업데이트 조사', result: '', title: '이번 주 피그마 업데이트 조사' }, WED)
  await employeeWriteBack(paths, { botId: eden.id, brief: '이번 주 캔바 업데이트 조사', result: '', title: '이번 주 캔바 업데이트 조사', data: { facts: [], nothing: {} } }, WED)
  expect((await teamRecord(paths)).facts.map(f => f.text)).toEqual(['이번 주 피그마 업데이트 조사 → 다 못 끝냈어요 (하람, 2026-11-18)', '이번 주 캔바 업데이트 조사 → 새로 나온 게 없었어요 (이든, 2026-11-18)'])
  await updateBot(paths, haram.id, { label: '조사 담당' })
  await archiveBot(paths, eden.id)
  const soyul = await updateBot(paths, (await createBot(paths, { name: '소율', purpose: '조사' })).id, { label: '조사 담당' })
  const live: DelegatedTask = { id: 't', goal: 'g', botId: 'chief', state: 'waiting', turns: 1, createdAt: at, updatedAt: at, approvals: [], log: [], team: { members: [member({ id: 's', role: '소율', brief: '이번 주 미로 업데이트 조사', title: '이번 주 미로 업데이트 조사', botId: soyul.id, state: 'working' })], hires: 1, maxHires: 8, maxDepth: 3, big: false } }
  const team = await company.teamContext(paths, 'chief', [live])
  const record = (await company.teamDone(paths, '2026-11-16', '2026-11-22')).done.join('\n')
  expect(record).toContain('이번 주 피그마 업데이트 조사 → 다 못 끝냈어요 (하람, 2026-11-18)')
  expect(record).toContain('이번 주 캔바 업데이트 조사 → 새로 나온 게 없었어요 (이든, 2026-11-18)')
  expect(record).not.toMatch(/하람[^\n]*없었/)
  expect(team).toContain('- 소율 (조사 담당). Now: working on 이번 주 미로 업데이트 조사.')
  expect(team).toContain('- 하람 (조사 담당). Now: no work in hand.')
  expect(team).not.toContain('이든')
  expect(team).not.toMatch(/소율[^\n]*없었/)
})

test('a listing page ("부산 전시 일정 모음") is never counted as an item in the team record', async () => {
  const paths = await initVault(await tmpVaultRoot('c13a-listing'))
  const haram = await createBot(paths, { name: '하람' })
  const brief = '다음 달 부산 전시 일정 정리'
  const facts = [{ ...fact('12월 5일 벡스코에서 사진전이 열려요.', 'https://bexco.example/photo'), name: '벡스코 사진전' }, { ...fact('부산 전시 일정 모음 페이지에 다음 달 전시가 여럿 올라와 있어요.', 'https://art.example/busan/list'), listing: true as const }, fact('12월 12일 해운대에서 미디어아트전이 열려요.', 'https://art.example/media')]
  await employeeWriteBack(paths, { botId: haram.id, brief, result: facts.map(f => `${f.text} ${f.url}`).join('\n'), title: brief, data: { facts } }, WED)
  expect((await teamRecord(paths)).facts.map(f => f.text)).toEqual([`${brief} → 벡스코 사진전 등 2개 찾았어요 (하람, 2026-11-18)`])
})

test('the period searched matches the period asked, by date arithmetic, and the host\'s own calendar line is no period', () => {
  const week = periodSpans('이번 주 피그마 업데이트', WED).find(span => span.name === '이번 주')!
  expect(periodSince(week.from, WED)).toBe('week')
  const weekend = periodSpans('이번 주말 대전 공연', SAT).find(span => span.name === '이번 주말')!
  expect(periodSince(weekend.from, SAT)).toBe('week')
  expect(periodSince(periodSpans('이번 달 캔바 소식', WED)[0]!.from, WED)).toBe('month')
  const day = (span: { from: Date; to: Date }, d: Date): boolean => d >= span.from && d <= span.to
  expect([new Date(2026, 10, 20), new Date(2026, 10, 21), new Date(2026, 10, 22), new Date(2026, 10, 23)].map(d => day(weekend, d))).toEqual([false, true, true, false])
  expect([new Date(2026, 10, 15), new Date(2026, 10, 16), new Date(2026, 10, 20), new Date(2026, 10, 23)].map(d => day(week, d))).toEqual([false, true, true, false])
})

test('stack-13 (c13a r3 #1): a part added after the deadline answer is in the whole result written after it, with the late ones and the part already told marked', async () => {
  const { lateShown, lateOwed, markLate } = await import('../src/company-tools.js')
  const brief = (thing: string) => `이번 주 ${thing} 업데이트 조사`
  const team = { hires: 2, maxHires: 8, maxDepth: 2, big: false, members: [
    member({ id: 'm1', role: '하람', brief: brief('피그마'), title: '피그마', result: '피그마에 슬라이드 자동 정렬이 생겼어요. https://www.figma.com/release-notes/1' }),
    member({ id: 'm2', role: '이든', brief: brief('캔바'), title: '캔바', state: 'working' }),
  ] }
  const job = { id: 't9', goal: '피그마, 캔바 이번 주 업데이트 알아봐줘', botId: 'lead', state: 'waiting', turns: 1, createdAt: at, updatedAt: at, approvals: [], log: [], team } as DelegatedTask
  expect(markLate(job)).toEqual(['m2'])
  markTold(job, toldBy(job))
  lateShown(job)
  job.team!.members.push(member({ id: 'm3', role: '하람', brief: brief('미로'), title: '미로', state: 'working', late: true }))
  const added = job.team!.members[2]!
  expect(added.late).toBe(true)
  Object.assign(job.team!.members[1]!, { state: 'done', result: '캔바가 표로 차트를 만드는 기능을 냈어요. https://www.canva.com/newsroom/1' })
  Object.assign(added, { state: 'done', result: '미로에 회의 요약이 생겼어요. https://miro.com/changelog/1' })
  const after = continuationPrompt(job, 'report')
  expect(readCard(after).parts.map(r => [r.who, r.state, r.told])).toEqual([['하람', 'done', true], ['이든', 'done', undefined], [added.role, 'done', undefined]])
  expect(toldBy(job)).toEqual(['m2', 'm3'])
  expect(after).toContain('https://www.canva.com/newsroom/1')
  expect(after).toContain('https://miro.com/changelog/1')
  expect(after).toContain('https://www.figma.com/release-notes/1')
  expect(after).toContain('This replaces your earlier result message where it stands')
  lateShown(job)
  expect(lateOwed(job)).toBe(false)
})

test('each file a part made is attached to the result once, and a late part\'s file joins the same result when it is written again', async () => {
  const { teamFiles, lateShown, markLate } = await import('../src/company-tools.js')
  const poster = { name: '봄축제-포스터.pptx', href: 'aaaaaaaa-0000-4000-8000-000000000001-poster.pptx' }, budget = { name: '축제-예산표.xlsx', href: 'aaaaaaaa-0000-4000-8000-000000000002-budget.xlsx' }
  const team = { hires: 2, maxHires: 8, maxDepth: 2, big: false, members: [
    member({ id: 'm1', role: '나래', brief: '봄 축제 포스터 만들기', result: '포스터를 만들었어요', cards: [poster] }),
    member({ id: 'm2', role: '하온', brief: '봄 축제 예산표 만들기', state: 'working', cards: [{ name: '축제-예산표.xlsx', href: 'aaaaaaaa-0000-4000-8000-000000000003-budget.xlsx' }] }),
  ] }
  const job = { id: 't10', goal: '봄 축제 포스터랑 예산표 만들어줘', botId: 'lead', state: 'waiting', turns: 1, createdAt: at, updatedAt: at, approvals: [], log: [], team } as DelegatedTask
  markLate(job)
  expect(teamFiles(job)).toEqual([poster])
  expect(teamFiles(job, true).map(card => card.name)).toEqual(['봄축제-포스터.pptx', '축제-예산표.xlsx'])
  markTold(job, toldBy(job))
  lateShown(job)
  Object.assign(job.team!.members[1]!, { state: 'done', result: '예산표를 만들었어요', cards: [budget] })
  expect(teamFiles(job)).toEqual([poster, budget])
})
