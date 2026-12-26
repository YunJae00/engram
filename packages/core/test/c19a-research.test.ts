import { expect, test } from 'vitest'
import type { AgentTool } from '../src/agent-loop.js'
import { SPEAK_RULE } from '../src/prompt.js'
import { judged, JUDGED, openRuleLines } from './rules.js'
import { continuationPrompt, type DelegatedTask, type TeamMember } from '../src/delegated-tasks.js'
import { inside, unwrapped } from './outside-text.js'
import { withoutRepeats } from '../src/search-template.js'
import { keepSources, MEMBER_RULE, memberPersona, settleMember } from '../src/team-hire-tools.js'
import { runToolSession } from '../src/agent-session.js'
import type { Engine, EngineCwd, ToolSessionJob } from '../src/engine/types.js'
import { link } from './result-card.js'

const helper = (id: string, topic: string, rest: Partial<TeamMember> = {}): TeamMember => ({ id, parentId: null, depth: 1, role: `${topic} 조사`, title: topic, brief: `${topic} 알려줘`, lookup: true, state: 'working', sessionKey: `s-${id}`, hiredAt: '', ...rest })
const settled = (id: string, topic: string, answer: string, sources: string[] = [], rest: Partial<TeamMember> = {}): TeamMember => { const one = helper(id, topic, rest); settleMember(one, { answer: '', handBack: { items: [{ text: answer, sources }], status: 'done' } }, 'now'); return one }
const job = (members: TeamMember[]): DelegatedTask => ({ id: 't', goal: '', botId: 'lead', state: 'running', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [], team: { members: members.map(m => ({ ...m, background: true as const })), hires: members.length, maxHires: 8, maxDepth: 3, big: false } })
const card = (members: TeamMember[]): string => continuationPrompt(job(members), 'report')
const rows = (text: string): string[] => text.split('\n').filter(line => line.startsWith('- '))
const page = (name: string): string => `https://${name}.example/info`
const searching = (out: string): AgentTool => ({ name: 'search_web', effect: 'read', description: '', argsSchema: {}, run: async () => out })

test('1. four helpers each citing a page they were shown: four values and four links reach the lead in one hand-back, and nothing is judged on the way', () => {
  const topics = [['약수터', '입장은 무료예요.'], ['케이블카', '왕복 1만 5천 원이에요.'], ['여객선', '첫 배는 6시 40분이에요.'], ['도서관', '평일 9시에 열어요.']] as const
  const members = topics.map(([topic, said], i) => settled(`m${i + 1}`, topic, `${said} [${topic}](${page(`p${i}`)})`, [page(`p${i}`)]))
  const back = card(members)
  expect(rows(back)).toEqual(topics.map(([topic], i) => `- helper ${i + 1} (${topic}) [done]:`))
  expect(topics.map(([topic]) => inside(back, `${topic} 조사`))).toEqual(topics.map(([topic, said], i) => `${said} [${topic}](${page(`p${i}`)})[${i + 1}:${link(page(`p${i}`))}]`))
  expect(back).not.toContain('못 찾았어요')
})

test('2. a part added mid-work is on the result card with the others: nothing is dropped', () => {
  const first = settled('m1', '약수터', `입장은 무료예요. ${page('spring')}`, [page('spring')])
  const added = settled('m2', '둘레길', `2구간은 4월까지 막혀요. ${page('trail')}`, [page('trail')])
  const back = card([first, added])
  expect(rows(back)).toEqual(['- helper 1 (약수터) [done]:', '- helper 2 (둘레길) [done]:'])
  expect(inside(back, '둘레길 조사')).toBe(`2구간은 4월까지 막혀요. ${page('trail')}[2:${link(page('trail'))}]`)
})

test('3. one helper that handed back nothing is in the hand-back once, as unfinished with no words, beside the others; the lead\'s "모두" is the lead\'s to write', () => {
  const none = helper('m2', '케이블카')
  settleMember(none, { answer: '' }, 'now')
  const back = card([settled('m1', '약수터', `입장은 무료예요. ${page('spring')}`, [page('spring')]), none])
  expect(rows(back)).toEqual(['- helper 1 (약수터) [done]:', '- helper 2 (케이블카) [ended without a result: it finished empty-handed; nobody is working on it]'])
  expect(inside(back, '약수터 조사')).toBe(`입장은 무료예요. ${page('spring')}[1:${link(page('spring'))}]`)
  expect(inside(back, '케이블카 조사')).toBeUndefined()
  expect([none.state, none.unfinished]).toEqual(['done', true])
})

test('4. a link the helper was never shown stays in its sentence as the helper wrote it: the host takes no link out, and the rule to copy an address is the model\'s', () => {
  const said = `케이블카는 왕복 1만 5천 원이에요. [요금표](${page('unseen')})`
  const one = settled('m1', '케이블카', said, [page('seen')])
  expect(one.result).toBe(said)
  expect(one.sources).toEqual([page('seen')])
  expect(openRuleLines().join('\n')).toContain(SPEAK_RULE)
})

test('5. a counted ask searches again only by the member\'s own rule: one more search and never a third, each call running until the part is told to finish', async () => {
  expect(judged(MEMBER_RULE, memberPersona({ role: 'r', lookup: true } as TeamMember))).toEqual(JUDGED)
  expect(MEMBER_RULE).not.toMatch(/\p{Script=Hangul}/u)
  const rows = 'results for "새 빵집" at https://search.example/?q=bakery:\n- 밀밭 빵집 개점 — https://bakery.example/a — 3월 4일'
  let calls = 0
  const search: AgentTool = { name: 'search_web', effect: 'read', description: '', argsSchema: {}, run: async () => { calls += 1; return rows } }
  const got: string[] = []
  const engine = { id: 'claude', runTools: async (job: ToolSessionJob) => { for (const query of ['새 빵집', '빵집 개점']) got.push(unwrapped(String(await job.tools[0]!.run({ query })))); return { answer: 'ok' } } } as unknown as Engine
  await runToolSession({ engine, workdir: 'C:/tmp' as EngineCwd, tools: [search] }, '새 빵집 알려줘', { lookup: true, finishNow: new AbortController().signal })
  expect(got).toEqual([rows, rows])
  expect(calls).toBe(2)
})

test('6. a helper\'s "3% 올랐어요" is its own sentence: settled and handed back with no relabel, and no writer is involved', () => {
  const said = `여객선 요금은 지난달보다 3% 올랐어요. [항만](${page('harbor')})`
  const one = settled('m1', '여객선 요금', said, [page('harbor')])
  expect(one.result).toBe(said)
  expect(inside(card([one]), '여객선 요금 조사')).toBe(`${said}[1:${link(page('harbor'))}]`)
})

test('8. one teammate\'s hand-back gets no host attribution: the words are theirs alone, under their name', () => {
  const said = `도서관은 평일 9시에 열어요. ${page('library')}`
  const sol = settled('m1', '도서관', said, [page('library')], { role: '솔', botId: 'bot-m1', background: true })
  const back = card([sol])
  expect(rows(back)).toEqual(['- 솔 (도서관) [done]:'])
  expect(inside(back, '솔')).toBe(`${said}[1:${link(page('library'))}]`)
})

test('rule 7: a part still at work is handed back as still working with no words and no source', () => {
  const still = card([helper('m1', '케이블카', { sources: undefined })])
  expect(rows(still)).toEqual(['- helper 1 (케이블카) [still working]'])
  expect(inside(still, '케이블카 조사')).toBeUndefined()
  expect(still).toContain('Still running: helper 1 (케이블카).')
  expect(openRuleLines().join('\n')).not.toContain('A part still being worked on')
})

test('r2 #1: no kind check stands between a teammate and the lead: every line they brought is handed back', () => {
  const lines = [`밀밭 빵집이 3월 4일에 열어요. ${page('a')}`, `호두 과자점이 3월 9일에 열어요. ${page('b')}`, `빵 굽기 통계가 나왔어요. ${page('c')}`]
  const one = settled('m1', '새 빵집', lines.join('\n'), [page('a')])
  expect(inside(card([one]), '새 빵집 조사')).toBe(`${lines.join('\n')}[1:${link(page('a'))}]`)
})

test('r2 #2: a teammate with three finds on three pages hands back all three with their links, whatever a draft later keeps', () => {
  const lines = ['a', 'b', 'c'].map(name => `- ${name} 구간 소식이에요. [공지](${page(name)})`)
  const back = inside(card([settled('m1', '둘레길', lines.join('\n'), [page('a')])]), '둘레길 조사')
  for (const name of ['a', 'b', 'c']) expect(back).toContain(`](${page(name)})`)
})

test('r2 #3: in a merged hand-back every find sits under its own teammate\'s name, and the note has the lead name each one', () => {
  const sol = settled('m1', '약수터', `입장은 무료예요. ${page('spring')}`, [], { role: '솔', botId: 'bot-m1' }), byeol = settled('m2', '여객선', `첫 배는 6시 40분이에요. ${page('harbor')}`, [], { role: '별', botId: 'bot-m2' })
  const back = card([sol, byeol])
  expect(rows(back)).toEqual(['- 솔 (약수터) [done]:', '- 별 (여객선) [done]:'])
  expect(['솔', '별'].map(who => inside(back, who)).map(said => [said!.includes(page('spring')), said!.includes(page('harbor'))])).toEqual([[true, false], [false, true]])
})

test('r2 #4: a later search\'s rows are kept in the order the search gave them: nothing reads them by position or leaves one out', async () => {
  const rows = ['- 오늘 연 빵집 — https://bakery.example/new — 3월 4일', '- 작년에 연 빵집 — https://bakery.example/old — 2025년 3월 4일', '- 오늘 연 빵집 또 한 곳 — https://bakery.example/new2 — 3월 4일']
  const out = `results for "새 빵집" at https://search.example/?q=bakery:\n${rows.join('\n')}`
  const seen = new Set<string>()
  const got = await keepSources(searching(out), seen).run({ query: '새 빵집' }, { task: '' })
  expect(got).toBe(out)
  expect(got.split('\n').slice(1).map(line => line.match(/https:\/\/\S+/)![0])).toEqual(['https://bakery.example/new', 'https://bakery.example/old', 'https://bakery.example/new2'])
  expect([...seen]).toEqual(['https://search.example/?q=bakery'])
})

test('r2 #5: a helper whose only citation is a page it was never shown keeps its words and its own link; no page it merely saw is put in its place', () => {
  const said = `산정호수 둘레는 3.2킬로미터예요. [군청](${page('county')})`
  const one = settled('m1', '호수 둘레', said, [page('blog')])
  const back = inside(card([one]), '호수 둘레 조사')
  expect(back).toBe(`${said}[1:${link(page('blog'))}]`)
  expect(back!.slice(0, said.length)).not.toContain(page('blog'))
})

test('r3 #1: two different events stay two rows of a search, and only the same event found twice is one', () => {
  const opening = { title: '밀밭 빵집 3월 4일 개점 확정', url: 'https://news.example/1', snippet: '', date: '2월 20일' }
  const hike = { title: '산악회 봄 산행 4월 5일 출발', url: 'https://news.example/2', snippet: '', date: '2월 20일' }
  expect(withoutRepeats([opening, hike, { ...opening, url: 'https://other.example/1' }], '동네 소식')).toEqual([opening, hike])
})

test('r3 #2: two facts read on one page carry its link twice in what the teammate hands back', () => {
  const said = `첫 배는 6시 40분이에요. [항만](${page('harbor')})\n막배는 저녁 7시예요. [항만](${page('harbor')})`
  const back = inside(card([settled('m1', '여객선', said, [page('harbor')])]), '여객선 조사')
  expect(said.split(`](${page('harbor')})`)).toHaveLength(3)
  expect(back!.split(`](${page('harbor')})`)).toHaveLength(4)
  expect(back).toBe(`${said}[1:${link(page('harbor'))}]`)
})

test('r3 #3: a sentence whose page turned out dead keeps that page in what the teammate hands back, never the page of the sentence next to it', () => {
  const one = settled('m1', '케이블카', `왕복 요금은 15,000원이에요. ${page('gone')}\n운행은 오전 9시부터예요. ${page('live')}`, [page('live')])
  expect(inside(card([one]), '케이블카 조사')).toBe(`왕복 요금은 15,000원이에요. ${page('gone')}\n운행은 오전 9시부터예요. ${page('live')}[1:${link(page('live'))}]`)
})
