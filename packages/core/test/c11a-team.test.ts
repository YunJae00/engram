import { expect, test } from 'vitest'
import { SPEAK_RULE, whoLine } from '../src/prompt.js'
import { openRuleLines } from './rules.js'
import { createBot, updateBot } from '../src/bots.js'
import * as company from '../src/company-tools.js'
import { assignTool, handedFrom, handoffBrief, lateParts, partOutcome, teammateOf, type AssignHost } from '../src/company-tools.js'
import { MEMBER_RULE, memberPersona, memberTask, peerPersona, teamNote } from '../src/team-hire-tools.js'
import { continuationPrompt, handedText, type DelegatedTask, type TeamMember } from '../src/delegated-tasks.js'
import { settleMember } from '../src/team-hire-tools.js'
import { initVault } from '../src/vault.js'
import { tmpVaultRoot, peerEnds } from './helpers.js'
import { link, readCard, type CardPart } from './result-card.js'
import { outside } from '../src/outside.js'

const NOW = new Date('2026-11-18T03:00:00Z')
const at = new Date(NOW.getTime() - 5_000).toISOString()
const member = (over: Partial<TeamMember> & Pick<TeamMember, 'id' | 'role' | 'brief'>): TeamMember => ({ parentId: null, depth: 1, botId: `bot-${over.id}`, lookup: true, background: true, state: 'hired', sessionKey: `s-${over.id}`, hiredAt: at, ...over })
const settled = (m: TeamMember, answer: string, sources: string[] = []): TeamMember => {
  settleMember(m, { answer: '', handBack: { items: [{ text: answer, sources }], status: 'done' } }, NOW.toISOString())
  return m
}
const links = (text: string): string[] => [...text.matchAll(/\[([^\]]+)\]\((https?:[^)]+)\)/g)].map(one => one[1]!)
const job = (members: TeamMember[]): DelegatedTask => ({ id: 't', goal: 'g', botId: 'lead', state: 'waiting', turns: 1, createdAt: at, updatedAt: at, approvals: [], log: [], team: { members, hires: members.length, maxHires: 8, maxDepth: 3, big: false } })
const card = (members: TeamMember[]): CardPart[] => readCard(continuationPrompt(job(members), 'report')).parts

const BRANCHES: Record<string, { topic: string; answer: string; page: string }> = {
  민준: { topic: '중앙도서관', answer: '중앙도서관은 11월 6일부터 열람실을 밤 10시까지 열어요. [중앙도서관](https://central-lib.example.kr/notice/1123)', page: 'https://central-lib.example.kr/notice/1123' },
  지아: { topic: '강변도서관', answer: '강변도서관은 이번 달 바뀐 게 없어요. 10월 21일 휴관일 안내가 마지막이에요. [강변도서관](https://river-lib.example.kr/news/501)', page: 'https://river-lib.example.kr/news/501' },
  하율: { topic: '숲속도서관', answer: '숲속도서관은 11월 3일에 어린이실을 새로 열었어요. [숲속도서관](https://forest-lib.example.kr/open/2026)', page: 'https://forest-lib.example.kr/open/2026' },
}

test('the lead says who has what before it hands work out and adds no round after it, the assign text is no longer than before the one-result change, and an empty team adds no team line', async () => {
  const paths = await initVault(await tmpVaultRoot('c11a-say-first'), { git: false })
  const task = { id: 't0', goal: '동네 수영장 두 곳 자유수영 시간', botId: 'lead', state: 'running', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [] } as DelegatedTask
  const host: AssignHost = {
    change: async work => work(task),
    release: async () => undefined, later: async () => undefined, running: async () => [], ...peerEnds(paths, task), job: () => ({ change: async () => undefined, later: async () => undefined }),
  }
  const tool = assignTool(paths, host, () => undefined)
  expect(tool.description).toContain('One merged result comes here.')
  expect(tool.description).not.toMatch(/\p{Script=Hangul}|before this call/u)
  expect(tool.closes).toBeUndefined()
  expect(tool.description.length).toBeLessThanOrEqual(220)
  expect(await company.teamContext(paths, 'lead', [task])).toBe('')
  expect(Object.keys(company)).not.toContain('companyNote')
})

test('a split research ask: assign starts each part in the background and the result step gets each part as the teammate wrote it, links and all, and the merged answer is the lead\'s own to write', async () => {
  const paths = await initVault(await tmpVaultRoot('c11a-assign'), { git: false })
  const lead = await createBot(paths, { name: '엔그램' })
  const task = { id: 't1', goal: '도서관 세 곳 이번 달 변경 사항', botId: lead.id, state: 'running', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [] } as DelegatedTask
  const later: string[][] = []
  const host: AssignHost = {
    change: async work => work(task),
    release: async ids => { for (const m of task.team!.members) if (ids.includes(m.id)) m.state = 'released' },
    later: async ids => { later.push(ids) }, running: async () => [], ...peerEnds(paths, task), job: () => ({ change: async () => undefined, later: async () => undefined }),
  }
  const tool = assignTool(paths, host, () => undefined)
  const args = { ask: '도서관 세 곳 이번 달 변경 사항', parts: Object.entries(BRANCHES).map(([who, one]) => ({ who, brief: `이번 달 ${one.topic} 변경 사항 조사` })) }
  const reply = await tool.run(args, { task: '' })
  expect(tool.closes).toBeUndefined()
  expect(Object.keys(JSON.parse(reply)).join(' ')).not.toMatch(/[가-힣]/)
  expect(JSON.parse(reply).started).toEqual(Object.entries(BRANCHES).map(([who, one]) => ({ who, part: `이번 달 ${one.topic} 변경 사항 조사` })))
  expect(later).toEqual([task.team!.members.map(m => m.id)])
  for (const m of task.team!.members) settled(m, BRANCHES[m.role]!.answer, [BRANCHES[m.role]!.page])
  const prompt = continuationPrompt(task, 'report'), { parts: reports, sources } = readCard(prompt)
  expect(reports.map(r => [r.who, r.part, r.state, r.result])).toEqual(Object.entries(BRANCHES).map(([who, one]) => [who, `이번 달 ${one.topic} 변경 사항 조사`, 'done', one.answer]))
  expect(reports.flatMap(r => links(r.result ?? ''))).toEqual(['중앙도서관', '강변도서관', '숲속도서관'])
  expect(reports.map(r => r.sources)).toEqual(Object.values(BRANCHES).map(one => [one.page]))
  expect(sources).toEqual(Object.values(BRANCHES).map(one => one.page))
  expect(task.team!.members.map(m => m.data)).toEqual([undefined, undefined, undefined])
  expect(prompt).toContain('Write the one result from the ask card')
  expect(prompt).toContain('what was handed back, crediting each named teammate or friend by name, not how it was made')
  expect(prompt).not.toMatch(/더라고요|네요|in every sentence/)
})

test('a two-step chain: the result step gets the second teammate\'s finished text as it was handed back and is asked for each part\'s result, not an account of how it was made', () => {
  const page = 'https://bakery.example.kr/recipe/7', store = 'https://bakery.example.kr/keep'
  const first = settled(member({ id: 'm1', role: '하린', brief: '반죽 발효 시간', then: { botId: 'bot-m2', who: '도경', brief: '보관 온도' } }), '반죽은 40분 발효해요.', [page])
  first.state = 'done'
  const second = settled(member({ id: 'm2', role: '도경', brief: '보관 온도' }), '40분 발효한 반죽은 실온 25도에 두세요.', [store, page])
  second.state = 'done'
  const prompt = continuationPrompt(job([first, second]), 'report'), { parts } = readCard(prompt)
  expect(parts.map(part => [part.who, part.result])).toEqual([['하린', '반죽은 40분 발효해요.'], ['도경', '40분 발효한 반죽은 실온 25도에 두세요.']])
  expect(prompt.split('\n')[0]).toMatch(/what was handed back, crediting each named teammate or friend by name, not how it was made/)
  expect(prompt.split('\n')[0]).not.toMatch(/what is below|a table when comparing/)
})

test('what the structure check refused is now asked of the lead in the hand-back note: no name-and-colon line, every teammate named, each source linked from what was handed back; no check is left to refuse an answer', () => {
  const parts = card(Object.entries(BRANCHES).map(([who, one], i) => member({ id: `m${i + 1}`, role: who, brief: one.topic, title: one.topic, state: 'done', result: one.answer })))
  expect(parts).toEqual(Object.entries(BRANCHES).map(([who, one]) => ({ who, part: one.topic, state: 'done', result: one.answer })))
  expect(parts.flatMap(r => links(r.result!))).toEqual(Object.values(BRANCHES).map(one => one.topic))
  expect(Object.entries(company).filter(([name, value]) => typeof value === 'function' && /report|answer|check|merge|written|kind|period/i.test(name)).map(([name]) => name).sort()).toEqual([])
})

test('a handoff that makes copy: the copy\'s brief holds the find as written, and the receiver\'s hand-back is its result exactly, and the receiver works under the one member rule', () => {
  const find = '망원시장 안 고로케 가게가 요즘 줄 서는 곳이에요. — https://market.example.kr/food/123'
  const giver = settled(member({ id: 'm1', role: '민준', brief: '망원시장 근처 간식 가게 찾기', then: { botId: 'bot-m2', who: '지아', brief: '가게 소개 글 두 편 써' } }), find, ['https://market.example.kr/food/123'])
  const brief = handoffBrief('가게 소개 글 두 편 써', '민준', giver.result!, giver.brief)
  expect(brief).toContain(find)
  expect(handedFrom(brief)).toMatchObject({ from: '민준', result: find })
  const raw = '망원시장 고로케, 줄 서도 아깝지 않은 한 입\n시장 골목 끝에서 만나는 갓 튀긴 고로케'
  const copy = settled(member({ id: 'm2', role: '지아', brief }), raw)
  expect(copy.result).toBe(raw)
  expect(copy.data).toBeUndefined()
  expect(card([giver, copy]).map(r => r.result)).toEqual([find, raw])
  expect(memberPersona(copy).rule).toBe(MEMBER_RULE)
})

test('a list job: every item the teammate hands back reaches the lead as written, an item whose only link is a search page included', () => {
  const answer = ['12월 4일 한강 야간 달리기 모임 https://run.example.kr/events/5521', '12월 6일 강변 요가 모임 https://yoga.example.com/class/88', '12월 11일 새벽 달리기 모임 https://search.naver.com/search.naver?query=%EB%8B%AC%EB%A6%AC%EA%B8%B0', '12월 15일 초보 달리기 교실 https://www.meetup.com/han-run/events/77'].join('\n')
  const runs = settled(member({ id: 'm1', role: '하율', brief: '다음 달 한강 달리기 모임 일정 정리', title: '한강 달리기' }), answer)
  const handed = card([runs])[0]!.result!
  expect(handed).toBe(answer)
  expect(handed.match(/https:\/\/\S+/g)).toHaveLength(4)
  expect(handed).toContain('강변 요가 모임')
})

test('a compare job: both parts reach the lead with their figures and pages, a table is the lead\'s choice only when asked to compare', () => {
  const a = settled(member({ id: 'm1', role: '민준', brief: '제주행 여객선 요금이랑 첫 배 시간', title: '제주행' }), '요금은 3만 2천 원이에요. [한일고속](https://ferry-a.example.com/jeju)\n첫 배는 오전 9시예요. [항만공사](https://port.example.kr/timetable/jeju)')
  const b = settled(member({ id: 'm2', role: '지아', brief: '울릉도행 여객선 요금이랑 첫 배 시간', title: '울릉도행' }), '요금은 6만 8천 원이에요. [ferry-b.example.com](https://ferry-b.example.com/ulleung)')
  const out = card([a, b])
  expect(out.flatMap(r => links(r.result!))).toEqual(['한일고속', '항만공사', 'ferry-b.example.com'])
  for (const figure of ['3만 2천 원', '오전 9시', '6만 8천 원']) expect(JSON.stringify(out)).toContain(figure)
})

test('no writer stands in for the lead: a part still at work is handed back as working with no words, a finished one with its words, and nothing is handed back while a part needs the person', () => {
  const done = settled(member({ id: 'm4', role: '도윤', brief: '이번 달 마을문고 변경 사항 조사', title: '마을문고' }), '마을문고는 11월 9일에 토요일 운영을 시작했어요. https://village-lib.example.kr/x', ['https://village-lib.example.kr/x'])
  const still = member({ id: 'm5', role: '서아', brief: '이번 달 책마루 변경 사항 조사', title: '책마루', state: 'working' })
  const out = card([done, still])
  expect(out.map(r => [r.part, r.who, r.state, r.result])).toEqual([['마을문고', '도윤', 'done', done.result], ['책마루', '서아', 'working', undefined]])
  expect([done, still].map(partOutcome)).toEqual(['found', 'working'])
  const asking = member({ id: 'm6', role: '온유', brief: '대출 기록 확인', state: 'waiting', result: '어느 지점 기록을 볼까요?' })
  const waits = readCard(continuationPrompt(job([done, asking]), 'report'))
  expect(waits.parts[1]).toEqual({ who: '온유', state: 'asking', result: '어느 지점 기록을 볼까요?' })
  expect(waits.fact).toContain("waiting on the person's answer: 온유")
  expect(card([])).toEqual([])
})

test('persona: no temperament the host picked, never "in every sentence", and no teammate is asked for a report block', async () => {
  const paths = await initVault(await tmpVaultRoot('c11a-team'), { git: false })
  await createBot(paths, { name: '엔그램' })
  const bot = await createBot(paths, { name: '지아', purpose: '글 담당' })
  await updateBot(paths, bot.id, { label: '글 담당' })
  const self = whoLine({ name: bot.name, role: '글 담당' })
  expect(self).toBe('You are 지아, a capable, friendly colleague on this person\'s team, talking with them on a messenger. 글 담당 is your work, not a limit on what you talk about.')
  const mate = await teammateOf(paths, bot.id, '', NOW)
  expect(mate).toEqual({ role: '글 담당' })
  const plain = peerPersona('지아', mate), helper = memberPersona({ role: '지아' } as TeamMember), turn = memberTask({ role: '지아', brief: '글 쓰기', want: 3 } as TeamMember, '글 써줘', undefined, NOW, mate)
  for (const note of [self, SPEAK_RULE, turn, plain.who, plain.rule, helper.who]) expect(note).not.toMatch(/in every sentence|더라고요|…네요|확인해 보니|temperament/)
  for (const note of [self, SPEAK_RULE, turn, plain.who, plain.rule, helper.who]) expect(note).not.toMatch(/```report|"facts"|"items"|"note"|JSON/)
  expect(plain.rule).toBe(MEMBER_RULE)
  expect(plain.who).toContain('지아, 글 담당')
  expect(helper.who).not.toContain('글 담당')
})

test('a teammate\'s answer is its result whatever its shape: prose, numbered lines or a fenced block are all kept as written and none becomes data', () => {
  const answers = ['강변도서관은 바뀐 게 없더라고요.', '1. 하나\n2. 둘\n3. 셋', '```report\n{"facts":[{"text":"열람실 연장","url":"https://a.example/p"}]}\n```', '열람실 연장 https://a.example/p']
  for (const [i, answer] of answers.entries()) {
    const m = settled(member({ id: `m${i}`, role: '지아', brief: '강변도서관 변경 사항 조사' }), answer)
    expect(m.result).toBe(answer)
    expect(m.data).toBeUndefined()
    expect(m.state).toBe('done')
  }
})

test('r2: inner words a page used are not rewritten by the host: the teammate\'s line is handed back as written, and never saying them to the person is the voice rule', () => {
  const answer = '상담 AI 에이전트와 프롬프트 편집기가 나왔고, 대화 세션 기록이 길어졌어요. https://helpdesk.example.kr/blog/new'
  const m = settled(member({ id: 'm1', role: '소희', brief: '이번 주 고객센터 툴 신기능 조사', title: '고객센터 툴' }), answer, ['https://helpdesk.example.kr/blog/new'])
  expect(m.result).toBe(answer)
  expect(card([m])[0]!.result).toBe(answer)
  expect(openRuleLines().join('\n')).toContain(SPEAK_RULE)
  expect(openRuleLines().join('\n')).not.toContain('a non-developer uses')
})

test('r2: a hand-off whose receiver ended with nothing still hands the lead the giver\'s sourced find, and the receiver as unfinished with no words', () => {
  const find = '성수에서 향수 팝업 전시가 토요일까지 열려요. https://popup.example.kr/seongsu/77'
  const giver = settled(member({ id: 'g', role: '태오', brief: '이번 주말 성수 팝업 전시 조사', then: { botId: 'bot-r', who: '윤서', brief: '소개 문장 두 개 써' } }), find, ['https://popup.example.kr/seongsu/77'])
  const receiver = member({ id: 'r', role: '윤서', brief: handoffBrief('소개 문장 두 개 써', '태오', giver.result!, giver.brief) })
  settleMember(receiver, { answer: '' }, NOW.toISOString())
  expect([receiver.state, receiver.unfinished, receiver.result]).toEqual(['done', true, undefined])
  expect(partOutcome(receiver)).toBe('unfinished')
  const out = card([giver, receiver])
  expect(out[0]).toMatchObject({ who: '태오', state: 'done', result: find })
  expect(out[0]!.sources).toEqual(['https://popup.example.kr/seongsu/77'])
  expect(out[1]).toEqual({ who: '윤서', state: 'ended:no-result' })
})

test('r2: nothing judges the kind of what a teammate brought (c19a r2: it drops nothing the teammate brought): each line with its own page stays', () => {
  const brief = '이번 달 강남 와인 시음회 목록'
  const lines = ['청담에서 내추럴 와인 시음회가 열려요. https://wine.example.kr/e/1', '자동차 셀프 정비 강좌가 열려요. https://car.example.kr/c/9', '논현에서 부르고뉴 와인 시음 모임이 있어요. https://wine.example.kr/e/2']
  const m = settled(member({ id: 'k', role: '다온', brief }), lines.join('\n'))
  expect(m.result).toBe(lines.join('\n'))
  const text = card([m])[0]!.result!
  for (const word of ['내추럴 와인', '부르고뉴', '정비']) expect(text).toContain(word)
  expect(partOutcome(m)).toBe('found')
})

test('r3: tool names, ids and paths in a teammate\'s words are not cut by the host; keeping them from the person is the voice rule, and a page address reaches the lead whole', () => {
  const answer = 'fetch_page_text 호출로 보니 task-9be1c 기록은 ~/notes/wiki_log.md에 있고 개편은 금요일이에요. https://wiki.example.kr/news/re_design'
  const m = settled(member({ id: 't', role: '하린', brief: '이번 주 사내 위키 개편 소식 조사' }), answer, ['https://wiki.example.kr/news/re_design'])
  const handed = card([m])[0]!
  expect(handed.result).toBe(answer)
  expect(handed.sources).toEqual(['https://wiki.example.kr/news/re_design'])
  expect(openRuleLines().join('\n')).toContain(SPEAK_RULE)
  expect(openRuleLines().join('\n')).not.toContain('never by its folder path')
})

test('r3 → stack-11: no item is dropped by wording: a right item worded unlike the job stays, with or without list marks', () => {
  const brief = '다음 달 대전 보드게임 모임 일정'
  const items = ['둔산동 보드게임카페에서 정기 모임이 있어요. https://board.example.kr/m/3', '다음 달 유성 온천 축제가 열려요. https://fest.example.kr/f/1', '카탄 좋아하는 사람들 토요일 번개, 은행동 카페예요. https://board.example.kr/m/8']
  for (const mark of ['', '- ', '1) ']) {
    const text = items.map(item => `${mark}${item}`).join('\n')
    const m = settled(member({ id: 'b', role: '세아', brief }), text)
    expect(m.result).toBe(text)
  }
})

const sentReport = (ask: string, members: TeamMember[]): string => {
  const task = { ...job(members), goal: ask }
  task.team!.ask = ask
  return continuationPrompt(task, 'report')
}
const handing = (id: string, role: string, items: { text: string; sources: string[]; date?: string }[], over: Partial<TeamMember> = {}): TeamMember => ({ ...member({ id, role, brief: role, state: 'released', result: items.map(handedText).join('\n'), handBack: { items, status: 'done' } }), ...over })

const BASE_REPORT_LEAD = 655
const baseReport = (goal: string, parts: { role: string; result: string }[]): number => [BASE_REPORT_LEAD, '\n\nTheir reports:', ...parts.flatMap(p => [`\n- ${p.role} [done]: ${p.result}`, outside('', p.role).length]), '\n\nThe delegated task, verbatim:\n', goal].reduce<number>((n, piece) => n + (typeof piece === 'number' ? piece : piece.length), 0)

const urlOf = (head: string, size: number): string => `${head}?q=${'w'.repeat(size - head.length - 3)}`
const markAllowance = (parts: { items: { sources: string[] }[] }[]): number => {
  const listed: string[] = []
  let n = 0
  for (const url of parts.flatMap(p => p.items.flatMap(item => [...new Set(item.sources)]))) {
    if (listed.includes(url)) n += 2 + String(listed.indexOf(url) + 1).length
    else n += listed.push(url) && link(url).length + 6
  }
  return n
}
const pagesA = 'https://library.example.kr/a/hours', pagesB = 'https://library.example.kr/b/events', pagesC = 'https://library.example.kr/c/notice'
test('the report prompt sent is longer than the base report prompt for the same parts only by each page once with its first mark, plus a short mark per later citation', () => {
  const short = urlOf('https://ice.example.kr/a', 30), long = urlOf('https://market.example.kr/winter/notice/2026/12/13', 194), hall = urlOf('https://hall.example.kr/notice/12', 160)
  const combos = [[pagesA], [pagesB], [pagesC], [pagesA, pagesB], [pagesA, pagesC], [pagesB, pagesC], [pagesA, pagesB, pagesC]]
  const cases = [
    { ask: '이번 겨울 동네 스케이트장 개장일이랑 요금', parts: [{ role: '다온', topic: '스케이트장 개장일과 요금', items: [{ text: '구민 스케이트장은 12월 20일에 열고 한 시간에 3천 원이에요', sources: [short] }] }] },
    { ask: '이번 달 겨울 장터 언제 열려?', parts: [{ role: '소윤', topic: '겨울 장터 일정', items: [{ text: '겨울 장터는 12월 13일에 열려요', sources: [long], date: '2026-12-13' }] }] },
    { ask: '겨울 장터랑 구민회관 송년 행사, 가는 버스까지 한 번에 정리해줘', parts: [
      { role: '소윤', topic: '겨울 장터 일정과 장소', items: [{ text: '겨울 장터는 12월 13일에 열려요', sources: [long], date: '2026-12-13' }, { text: '장소는 시청 앞 광장이에요\n오후 2시부터 9시까지 해요', sources: [long, hall] }] },
      { role: '태오', topic: '구민회관 송년 음악회', items: [{ text: '구민회관은 12월 20일에 송년 음악회를 해요', sources: [hall, long] }] },
      { role: '라온', topic: '행사장 가는 버스 노선', items: [{ text: '7번 버스가 장터와 구민회관을 다 지나가요', sources: [hall] }] },
    ] },
    { ask: '구립 도서관 세 곳 이번 달 운영시간이랑 행사 다 정리해줘', parts: ['한별', '유진', '시우', '나래'].map((role, r) => ({ role, topic: `도서관 ${r + 1}`, items: Array.from({ length: 12 }, (_, i) => ({ text: `${role} ${i + 1}번 소식`, sources: combos[(i + r) % combos.length]! })) })) },
  ]
  const sent = cases.map(one => sentReport(one.ask, one.parts.map((p, i) => handing(`m${i}`, p.role, p.items, { brief: p.topic, title: p.topic }))))
  expect(sent.map(prompt => prompt.length)).toEqual(cases.map((one, i) => Math.min(sent[i]!.length, baseReport(one.ask, one.parts.map(p => ({ role: p.role, result: p.items.map(handedText).join('\n') }))) + markAllowance(one.parts))))
  const unsourced = cases.map(one => sentReport(one.ask, one.parts.map((p, i) => handing(`m${i}`, p.role, p.items.map(item => ({ ...item, sources: [] })), { brief: p.topic, title: p.topic }))))
  expect(sent.map((prompt, i) => prompt.length - unsourced[i]!.length)).toEqual(cases.map((one, i) => Math.min(sent[i]!.length - unsourced[i]!.length, markAllowance(one.parts))))
  cases.forEach((one, i) => {
    const prompt = sent[i]!
    const pages = [...new Set(one.parts.flatMap(p => p.items.flatMap(item => item.sources)))]
    for (const url of pages) expect(prompt.split(url)).toHaveLength(2)
    const base = baseReport(one.ask, one.parts.map(p => ({ role: p.role, result: p.items.map(handedText).join('\n') })))
    expect(prompt.length).toBeLessThanOrEqual(base + markAllowance(one.parts))
    expect(prompt.endsWith(`Ask card:\n${one.ask}`)).toBe(true)
    expect(prompt.split(one.ask)).toHaveLength(2)
    expect(prompt).not.toMatch(/[{}"]|\(none\)|verbatim/)
    expect(readCard(prompt).parts.map(p => p.result)).toEqual(one.parts.map(p => p.items.map(handedText).join('\n')))
  })
  const plain = sentReport('연말 가족 모임 식당 예약 되는지', [settled(member({ id: 'e', role: '이든', brief: '단체석 예약 확인', title: '단체석 예약 확인' }), '단체석은 12월 28일 저녁만 남았어요')])
  expect(plain.length).toBeLessThanOrEqual(baseReport('연말 가족 모임 식당 예약 되는지', [{ role: '이든', result: '단체석은 12월 28일 저녁만 남았어요' }]))
  expect(readCard(plain).parts).toEqual([{ who: '이든', part: '단체석 예약 확인', state: 'done', result: '단체석은 12월 28일 저녁만 남았어요' }])
})

test('a multi-part result: each page appears once in the report prompt however many parts and items cite it, and each part keeps its own pages', () => {
  const market = 'https://market.example.kr/winter', hall = 'https://hall.example.kr/notice/12', bus = 'https://bus.example.kr/route/7'
  const prompt = sentReport('이번 달 동네 겨울 장터랑 구민회관 행사, 셔틀버스까지 정리해줘', [
    handing('a', '소윤', [{ text: '겨울 장터는 13일에 열려요', sources: [market], date: '2026-12-13' }, { text: '장터 셔틀은 7번 버스가 다녀요', sources: [market, bus] }]),
    settled(member({ id: 'b', role: '태오', brief: '구민회관 행사' }), '구민회관은 12월 20일에 송년 음악회를 해요', [hall, market]),
    handing('c', '라온', [{ text: '7번 버스는 20분마다 와요', sources: [bus] }], { want: 2 }),
  ])
  for (const url of [market, hall, bus]) expect(prompt.split(url)).toHaveLength(2)
  expect(readCard(prompt).parts).toEqual([
    { who: '소윤', state: 'done', result: '겨울 장터는 13일에 열려요 (2026-12-13)\n장터 셔틀은 7번 버스가 다녀요', sources: [market, market, bus] },
    { who: '태오', state: 'done', result: '구민회관은 12월 20일에 송년 음악회를 해요', sources: [hall, market] },
    { who: '라온', state: 'partial', missing: 1, result: '7번 버스는 20분마다 와요', sources: [bus] },
  ])
})

test('items reach the result step in the order the teammate handed them back, whatever pages they cite', () => {
  const ferry = 'https://ferry.example.kr/timetable', port = 'https://port.example.kr/notice'
  const items = [
    { text: '첫 배는 7시 10분에 떠요', sources: [ferry], date: '2026-12-05' },
    { text: '9시 배는 기상 때문에 쉬어요', sources: [port], date: '2026-12-05' },
    { text: '마지막 배는 17시 40분이에요', sources: [ferry], date: '2026-12-05' },
    { text: '주말에는 11시 배가 하나 더 있어요', sources: [port, ferry] },
  ]
  const prompt = sentReport('이번 주말 섬 들어가는 배 시간 알려줘', [handing('f', '하린', items)])
  const card = readCard(prompt)
  expect(card.parts[0]!.result).toBe(items.map(handedText).join('\n'))
  expect(card.parts[0]!.sources).toEqual(items.flatMap(item => item.sources))
  expect(prompt.length).toBeLessThanOrEqual(baseReport('이번 주말 섬 들어가는 배 시간 알려줘', [{ role: '하린', result: items.map(handedText).join('\n') }]) + markAllowance([{ items }]))
})

test('a long counted hand-back costs one short mark per later citation, never a repeated page', () => {
  const pool = 'https://pool.example.kr/lanes/winter-schedule', gym = 'https://gym.example.kr/classes', park = 'https://park.example.kr/rink'
  const slots = Array.from({ length: 40 }, (_, i) => ({ text: `${i + 1}번째 자유수영은 오전 ${6 + (i % 4)}시예요`, sources: [i % 3 === 0 ? gym : i % 3 === 1 ? pool : park], date: `2026-12-${String(1 + (i % 28)).padStart(2, '0')}` }))
  const crossed = Array.from({ length: 30 }, (_, i) => ({ text: `강습 ${i + 1}반`, sources: i % 2 ? [pool, gym] : [gym] }))
  const ask = '이번 달 동네 수영장이랑 체육관 시간표 다 모아줘'
  const parts = [{ role: '보람', items: slots }, { role: '하윤', items: crossed }]
  const prompt = sentReport(ask, parts.map((p, i) => handing(`p${i}`, p.role, p.items)))
  for (const url of [pool, gym, park]) expect(prompt.split(url)).toHaveLength(2)
  const base = baseReport(ask, parts.map(p => ({ role: p.role, result: p.items.map(handedText).join('\n') })))
  expect(prompt.length).toBeLessThanOrEqual(base + markAllowance(parts))
  expect(prompt.length - sentReport(ask, parts.map((p, i) => handing(`p${i}`, p.role, p.items.map(item => ({ ...item, sources: [] }))))).length).toBeLessThanOrEqual(markAllowance(parts))
  const card = readCard(prompt)
  expect(card.parts.map(p => p.result)).toEqual(parts.map(p => p.items.map(handedText).join('\n')))
  expect(card.parts.map(p => p.sources)).toEqual(parts.map(p => p.items.flatMap(item => item.sources)))
})

test('the turns after the result: a later turn of the job carries no hand-back, and the result step after a late part lands carries every part again, the one already told marked', () => {
  const ask = '이번 주 동네 도서관 두 곳 휴관일 알려줘', early = 'https://lib-a.example.kr/closed', late = 'https://lib-b.example.kr/closed'
  const task = { ...job([settled(member({ id: 'a', role: '도하', brief: '가람도서관 휴관일' }), '가람도서관은 월요일에 쉬어요', [early]), member({ id: 'b', role: '이안', brief: '누리도서관 휴관일', late: true })]), goal: ask }
  task.team!.ask = ask
  expect(continuationPrompt(task, 'report')).toContain('- 이안 [still working]')
  task.team!.lateTold = true
  for (const reason of ['limit', 'restart', 'answer', 'approved'] as const) {
    const next = continuationPrompt(task, reason)
    expect(next).not.toContain('Results:')
    expect(next).not.toContain(early)
    expect(next).not.toContain('가람도서관은 월요일에 쉬어요')
  }
  settled(task.team!.members[1]!, '누리도서관은 화요일에 쉬어요', [late])
  const second = continuationPrompt(task, 'report')
  expect(readCard(second).parts).toEqual([{ who: '도하', state: 'done', result: '가람도서관은 월요일에 쉬어요', sources: [early] }, { who: '이안', state: 'done', result: '누리도서관은 화요일에 쉬어요', sources: [late] }])
  expect(second).toContain('This replaces your earlier result message where it stands')
})

test('a teammate who takes a hand-over and also has a part of their own: the card shows the hand-over still being written as at work next to the finished find, never holding either back', () => {
  const ask = '갈 만한 캠핑장 찾으면 그걸로 안내 문자 써주고, 장비 대여 가격도 알아봐줘'
  const site = 'https://camp.example.kr/site/42', rent = 'https://rent.example.kr/tent'
  const giver = settled(member({ id: 'g', role: '하람', brief: '가평 캠핑장 찾기', then: { botId: 'bot-w', who: '소윤', brief: '안내 문자 써' } }), '가평 솔숲캠핑장이 계곡 옆이에요', [site])
  const writing = member({ id: 'w', role: '소윤', botId: 'bot-w', brief: handoffBrief('안내 문자 써', '하람', giver.result!, giver.brief), givenBy: { task: 't', part: 'g' } })
  const own = member({ id: 'o', role: '소윤', botId: 'bot-w', brief: '텐트 대여 가격 조사' })
  const task = { ...job([giver, own, writing]), goal: ask }
  task.team!.ask = ask
  expect(readCard(continuationPrompt(task, 'report')).parts.map(p => [p.who, p.state])).toEqual([['하람', 'done'], ['소윤', 'working'], ['소윤', 'working']])
  settled(writing, '이번 주말 가평 솔숲캠핑장으로 가요. 계곡 바로 옆이에요.')
  const card = readCard(continuationPrompt(task, 'report')).parts
  expect(card.map(p => [p.who, p.state])).toEqual([['하람', 'done'], ['소윤', 'working'], ['소윤', 'done']])
  expect(card[2]!.result).toBe('이번 주말 가평 솔숲캠핑장으로 가요. 계곡 바로 옆이에요.')
  settled(own, '텐트 대여는 하루 3만 원이에요', [rent])
  expect(readCard(continuationPrompt(task, 'report')).parts.map(p => p.state)).toEqual(['done', 'done', 'done'])
})

const gave = (m: TeamMember, to: string, brief: string): TeamMember => ({ ...m, then: { botId: `bot-${to}`, who: to, brief } })
const took = (id: string, role: string, from: TeamMember, brief: string, over: Partial<TeamMember> = {}): TeamMember => member({ id, role, botId: `bot-${role}`, brief: handoffBrief(brief, from.role, from.result ?? '', from.brief), givenBy: { task: 't', part: from.id }, ...over })
const HAND_OVERS: { shape: string; parts: () => TeamMember[]; card: string[][]; late: string[] }[] = [
  {
    shape: 'the receiver also has a part of its own still working',
    parts: () => { const g = gave(settled(member({ id: 'g', role: '지민', brief: '근처 수목원 찾기' }), '물향기수목원이 가까워요'), '서연', '소개글 써'); return [g, member({ id: 'o', role: '서연', botId: 'bot-서연', brief: '수목원 입장료 조사' }), settled(took('w', '서연', g, '소개글 써'), '물향기수목원에서 산책해요')] },
    card: [['지민', 'done', '물향기수목원이 가까워요'], ['서연', 'working', ''], ['서연', 'done', '물향기수목원에서 산책해요']], late: ['o'],
  },
  {
    shape: 'one giver hands two parts to two receivers and one of them finishes',
    parts: () => {
      const a = gave(settled(member({ id: 'a', role: '하람', brief: '도자기 공방 찾기' }), '흙손공방은 토요일에 열어요'), '소윤', '체험 안내 써')
      const b = gave(settled(member({ id: 'b', role: '하람', brief: '야시장 찾기' }), '달빛야시장은 금요일 밤에 열려요'), '지아', '홍보 문구 써')
      return [a, b, settled(took('ra', '소윤', a, '체험 안내 써'), '토요일에 흙손공방에서 만들어 봐요'), took('rb', '지아', b, '홍보 문구 써')]
    },
    card: [['하람', 'done', '흙손공방은 토요일에 열어요'], ['하람', 'done', '달빛야시장은 금요일 밤에 열려요'], ['소윤', 'done', '토요일에 흙손공방에서 만들어 봐요'], ['지아', 'working', '']], late: ['rb'],
  },
  {
    shape: 'two givers with the same name',
    parts: () => {
      const one = gave(settled(member({ id: 'x', role: '하람', botId: 'bot-x', brief: '꽃시장 찾기' }), '양재꽃시장은 새벽에 열어요'), '소윤', '안내 써')
      const two = gave(settled(member({ id: 'y', role: '하람', botId: 'bot-y', brief: '동물원 휴관일' }), '동물원은 월요일에 쉬어요'), '소윤', '공지 써')
      return [one, two, settled(took('rx', '소윤', one, '안내 써'), '새벽 양재꽃시장 가요'), took('ry', '소윤', two, '공지 써')]
    },
    card: [['하람', 'done', '양재꽃시장은 새벽에 열어요'], ['하람', 'done', '동물원은 월요일에 쉬어요'], ['소윤', 'done', '새벽 양재꽃시장 가요'], ['소윤', 'working', '']], late: ['ry'],
  },
  {
    shape: 'a chain of three where the middle one has handed on',
    parts: () => {
      const a = gave(settled(member({ id: 'a', role: '도윤', brief: '전시 일정 찾기' }), '12월 5일에 판화전이 열려요'), '서연', '소개 써')
      const b = gave(settled(took('b', '서연', a, '소개 써'), '판화전 소개예요'), '지아', '한 줄로 줄여')
      return [a, b, took('c', '지아', b, '한 줄로 줄여')]
    },
    card: [['도윤', 'done', '12월 5일에 판화전이 열려요'], ['서연', 'done', '판화전 소개예요'], ['지아', 'working', '']], late: ['c'],
  },
  {
    shape: 'a hand-over stored before the link existed is a plain part',
    parts: () => { const g = gave(settled(member({ id: 'g', role: '하람', brief: '캠핑장 찾기' }), '솔숲캠핑장이 좋아요'), '소윤', '문자 써'); const w = took('w', '소윤', g, '문자 써'); delete w.givenBy; return [g, w] },
    card: [['하람', 'done', '솔숲캠핑장이 좋아요'], ['소윤', 'working', '']], late: ['w'],
  },
  {
    shape: 'a link to a part of another job never matches a part of this one',
    parts: () => { const g = gave(settled(member({ id: 'g', role: '하람', brief: '수영장 찾기' }), '시민수영장이 가까워요'), '소윤', '안내 써'); return [g, took('w', '소윤', g, '안내 써', { givenBy: { task: 'other', part: 'g' } })] },
    card: [['하람', 'done', '시민수영장이 가까워요'], ['소윤', 'working', '']], late: ['w'],
  },
]

test.each(HAND_OVERS)('the card shows every part as it stands, and at the due time every part still at work is late, a taken-over part like any other: $shape', ({ parts, card, late }) => {
  const members = parts(), task = job(members)
  expect(readCard(continuationPrompt(task, 'report')).parts.map(p => [p.who, p.state, p.result ?? ''])).toEqual(card)
  expect(lateParts(task)).toEqual(late)
})

test('which parts are late at the due time is decided from their state only, never from a name, a bot, the brief or a hand-over link', () => {
  expect(String(lateParts)).not.toMatch(/handedFrom|\.role\b|\.brief\b|\.who\b|\.topic\b|givenBy|\.then\b/)
})

test('a part that started on one page and followed its link to the answer lists only the page its hand-back cites, so the result card never offers the starting page as a source', () => {
  const start = 'https://museum.example.kr/hall-a', followed = 'https://museum.example.kr/hall-b'
  const m = member({ id: 'm', role: '하늘', brief: '박물관 B관 휴관일', state: 'working' })
  settleMember(m, { answer: '', handBack: { items: [{ text: 'B관은 화요일에 쉬어요.', sources: [followed] }], status: 'done' } }, at)
  expect(m.sources).toEqual([followed])
  const card = sentReport('박물관 B관 휴관일 알려줘', [m])
  expect(card).toContain(followed)
  expect(card).not.toContain(start)
  const none = member({ id: 'n', role: '바다', brief: '박물관 C관 야간 개장', state: 'working' })
  settleMember(none, { answer: '', handBack: { items: [{ text: '지난달 야간 개장', sources: [followed] }], status: 'nothing' } }, at)
  expect(none.sources).toEqual([followed])
  const blank = member({ id: 'b', role: '구름', brief: '박물관 D관', state: 'working' })
  settleMember(blank, { answer: 'D관 안내가 없어요.' }, at)
  expect([blank.sources, blank.result, blank.unfinished]).toEqual([undefined, undefined, true])
})

test('a part whose hand-back cites more pages than the opened-page limit keeps every cited page in the order its items give them', () => {
  const pages = ['https://trail.example.org/north', 'https://trail.example.org/east', 'https://parks.example.net/south', 'https://weather.example.com/ridge', 'https://trail.example.org/east']
  const m = member({ id: 'h', role: '별', brief: '둘레길 구간별 통제 현황', state: 'working' })
  settleMember(m, { answer: '', handBack: { items: pages.map((url, i) => ({ text: `${i + 1}구간은 열려 있어요.`, sources: [url] })), status: 'done' } }, at)
  expect(m.sources).toEqual(pages)
  const card = sentReport('둘레길 구간별 통제 현황 알려줘', [m])
  for (const url of pages) expect(card).toContain(url)
})

test('a part one teammate asked of another is a part of the job: the result step and the lead\'s team note list it by the asked teammate\'s name with its own source, while a helper a teammate started itself stays inside that teammate\'s row', () => {
  const nursery = 'https://garden.example.kr/seedlings', soil = 'https://garden.example.kr/soil'
  const asker = settled(member({ id: 'm1', role: '하린', brief: '모종 입고일' }), '토마토 모종은 4월 9일에 들어와요.', [nursery])
  const asked = settled(member({ id: 'm2', parentId: 'm1', depth: 2, role: '도경', brief: '흙 포대 남은 수량', askedBy: 'bot-m1' }), '배양토는 14포대 남았어요.', [soil])
  const helper = settled(member({ id: 'm3', parentId: 'm1', depth: 2, role: 'helper', brief: '비료 가격', botId: undefined }), '비료는 한 포대 9천 원이에요.', [soil])
  for (const one of [asker, asked, helper]) one.state = 'done'
  const task = job([asker, asked, helper]), { parts } = readCard(continuationPrompt(task, 'report'))
  expect(parts.map(part => [part.who, part.result, part.sources])).toEqual([['하린', '토마토 모종은 4월 9일에 들어와요.', [nursery]], ['도경', '배양토는 14포대 남았어요.', [soil]]])
  const note = teamNote(task.team)
  expect(note).toContain('도경 handed back:\n배양토는 14포대 남았어요.')
  expect(note).not.toContain('helper handed back')
})

test('a job with one part, a friend\'s bot, reaches the result step under its name with the rule to credit it by name', async () => {
  const { friendPart, friendLanded } = await import('../src/company-tools.js')
  const { HANDED_BACK } = await import('../src/prompt.js')
  const task = job([])
  task.team!.hires = 0
  const part = friendPart(task, { id: 'f-dodam' }, { id: '', name: '도담봇', lead: true }, '창고 선반 재배치 일정 알려줄래', at, [task], false)
  if ('refused' in part) throw new Error(part.refused)
  expect(friendLanded(task, part.id, { answer: '목요일 오후에 끝나요.' }, NOW.toISOString())).toBe('joined')
  const step = continuationPrompt(task, 'report')
  expect(step.startsWith(HANDED_BACK)).toBe(true)
  expect(readCard(step).parts.map(one => [one.who, one.result])).toEqual([['도담봇', '목요일 오후에 끝나요.']])
  expect(HANDED_BACK.split(/(?<=\.) /).find(one => one.includes('by name'))).not.toMatch(/two or more/)
  expect(HANDED_BACK).not.toMatch(/teammates' parts/)
})
