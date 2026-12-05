import { beforeEach, expect, test, vi } from 'vitest'
import { loadBotMemory, recordFacts } from '../src/bot-memory.js'
import { appendBotTurn, createBot, loadArchivedBots, loadBots, readBotTranscript } from '../src/bots.js'
import { writesFromHandover, employeesAnswer, jobTitle, teamRecord, TEAM_LINES_CHARS, TEAM_MEMORY } from '../src/company-tools.js'
import type { DelegatedTask, TeamMember } from '../src/delegated-tasks.js'
import { changeSidebarLayout, readSidebarLayout } from '../src/sidebar-layout.js'
import { MEMBER_BLOCKED, TAKEN_OFF } from '../src/team-hire-tools.js'
import { teamTool } from '../src/team-tools.js'
import { initVault } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-17T03:00:00Z') }) })

async function company() {
  const paths = await initVault(await tmpVaultRoot('company-tools'), { git: false })
  const chief = await createBot(paths, { name: '엔그램' })
  const changed = vi.fn()
  const tool = teamTool(paths, changed)
  const run = async (args: Record<string, unknown>): Promise<Record<string, unknown>> => JSON.parse(await tool.run(args, { task: '' }) as string) as Record<string, unknown>
  const named = async (name: string) => (await loadBots(paths)).find(bot => bot.name === name)
  return { paths, chief, changed, tool, run, named }
}

test('adding makes a plain teammate with a role and a way of working, the call returns the change as facts, and no way of speaking is picked for them', async () => {
  const { paths, run, named, changed, tool } = await company()
  expect(await run({ add: [{ name: '지민', role: '리서치 담당', how: '자료를 찾아 출처와 함께 정리한다' }] })).toEqual({ changed: true, added: [{ name: '지민', role: '리서치 담당' }] })
  const kim = (await named('지민'))!
  expect(kim).toMatchObject({ label: '리서치 담당', purpose: '자료를 찾아 출처와 함께 정리한다' })
  expect(kim.primary).toBeUndefined()
  expect(await teammateOf(paths, kim.id)).toEqual({ role: '리서치 담당', work: '자료를 찾아 출처와 함께 정리한다' })
  expect((await named('지민'))!.purpose).toBe('자료를 찾아 출처와 함께 정리한다')
  expect(changed).toHaveBeenCalledTimes(1)
  expect(tool.closes).toBeUndefined()
  expect(MEMBER_BLOCKED.test('team')).toBe(true)
  expect(MEMBER_BLOCKED.test('agents')).toBe(false)
  expect(Object.keys((tool.argsSchema as { properties: object }).properties)).toEqual(['add', 'rename', 'remove', 'restore', 'done'])
  expect(tool.description).not.toMatch(/CEO|chief|staff|employee|company|title|promot|department|hire|fire/i)
})

test('the team is flat: a second teammate is added beside the first, into no group, and a group that was made before stays as it is', async () => {
  const { paths, run, named } = await company()
  await run({ add: [{ name: '지민', role: '리서치 담당' }] })
  const ids = async () => ({ chat: (await loadBots(paths)).map(bot => bot.id) })
  const folder = (await changeSidebarLayout(paths, { kind: 'chat', change: { action: 'create-folder', name: '마케팅팀' } }, await ids())).chat.folders.at(-1)!
  await changeSidebarLayout(paths, { kind: 'chat', change: { action: 'move-item', id: (await named('지민'))!.id, folder: folder.id } }, await ids())
  expect(await run({ add: [{ name: '서연', role: '카피 담당' }] })).toEqual({ changed: true, added: [{ name: '서연', role: '카피 담당' }] })
  expect((await named('서연'))!.label).toBe('카피 담당')
  const layout = await readSidebarLayout(paths, await ids())
  expect(layout.chat.folders.map(one => one.name)).toEqual(['마케팅팀'])
  expect(layout.chat.items.filter(item => item.folder === folder.id).map(item => item.id)).toEqual([(await named('지민'))!.id])
  expect(await context(paths)).toBe('Your team now, from live state:\n- 지민 (리서치 담당). Now: no work in hand.\n- 서연 (카피 담당). Now: no work in hand.')
})

test('removing archives (memory and transcript kept, restorable) and a rename keeps id, memory, role and way of speaking', async () => {
  const { paths, run, named } = await company()
  await run({ add: [{ name: '지민', role: '리서치 담당', how: '조사한다' }, { name: '서연', role: '카피 담당', voice: '밝고 시원시원하게' }] })
  const kim = (await named('지민'))!, park = (await named('서연'))!
  await recordFacts(paths, kim.id, ['2026-11-16: 노션 신기능 조사를 마쳤다'])
  await recordFacts(paths, park.id, ['2026-11-16: 홍보 문구 3개를 썼다'])
  await appendBotTurn(paths, park.id, { role: 'assistant', text: '문구 3개입니다', at: new Date().toISOString() })

  expect(await run({ remove: ['서연'], rename: [{ who: '지민', name: '지우' }] })).toEqual({ changed: true, changedTeammates: [{ was: '지민', name: '지우' }], removed: ['서연'] })
  expect(await named('서연')).toBeUndefined()
  expect(await named('지민')).toBeUndefined()
  expect(await named('지우')).toMatchObject({ id: kim.id, label: '리서치 담당', purpose: '조사한다' })
  expect((await loadBotMemory(paths, kim.id)).facts.map(fact => fact.text).join()).toContain('노션')
  expect((await loadArchivedBots(paths)).map(bot => bot.id)).toEqual([park.id])
  expect((await loadBotMemory(paths, park.id)).facts).toHaveLength(1)
  expect(await readBotTranscript(paths, park.id)).toHaveLength(1)

  expect(await run({ add: [{ name: '서연', role: '글 담당' }] })).toEqual({ changed: true, added: [{ name: '서연', role: '글 담당', cameBack: true }] })
  expect(voiceOf(park)).toBe('밝고 시원시원하게')
  expect(await named('서연')).toMatchObject({ id: park.id, label: '글 담당', purpose: '글 담당\n말투: 밝고 시원시원하게' })
  expect(await teammateOf(paths, park.id)).toMatchObject({ role: '글 담당', how: '밝고 시원시원하게' })
  expect(JSON.stringify(await teammateOf(paths, park.id))).not.toContain('카피')
  expect((await loadBotMemory(paths, park.id)).facts).toHaveLength(1)
  await run({ remove: ['서연'] })
  expect(await run({ restore: ['서연'] })).toEqual({ changed: true, restored: ['서연'] })
  expect(await named('서연')).toMatchObject({ id: park.id, label: '글 담당' })
  expect(await run({ add: [{ name: '지민', role: '조사 담당' }] })).toEqual({ changed: true, added: [{ name: '지민', role: '조사 담당' }] })
  expect((await named('지민'))!.id).not.toBe(kim.id)
  expect(await named('지우')).toMatchObject({ id: kim.id })
  expect(await loadArchivedBots(paths)).toEqual([])
  expect(await run({ rename: [{ who: '지우', role: '뉴스 담당' }] })).toEqual({ changed: true, changedTeammates: [{ was: '지우', role: '뉴스 담당' }] })
  expect(await run({ rename: [{ who: '지우', how: '매일 아침 뉴스를 찾는다' }] })).toEqual({ changed: true, changedTeammates: [{ was: '지우', how: true }] })
  expect(await named('지우')).toMatchObject({ id: kim.id, label: '뉴스 담당', purpose: '매일 아침 뉴스를 찾는다' })
})

test('a taken name, an unknown name and removing the primary bot are refused as facts with no Korean sentence and change nothing', async () => {
  const { paths, run, changed } = await company()
  await run({ add: [{ name: '지민', role: '리서치 담당' }] })
  const before = JSON.stringify(await loadBots(paths))
  const taken = { who: '지민', reason: 'That name is already on the team.' }
  expect(await run({ add: [{ name: '지민', role: '영업 담당' }, { name: '하린', role: '디자인 담당' }] })).toEqual({ changed: false, onTeam: ['지민'], refused: [taken] })
  expect(await run({ remove: ['엔그램'] })).toEqual({ changed: false, onTeam: ['지민'], refused: [{ who: '엔그램', reason: 'This is one of the person\'s own chats, not a teammate.' }] })
  expect(await run({ remove: ['서연'], rename: [{ who: '지민', name: '엔그램' }] })).toEqual({ changed: false, onTeam: ['지민'], refused: [{ who: '서연', reason: 'No teammate by that name.' }, { who: '엔그램', reason: 'That name is already on the team.' }] })
  expect(await run({ restore: ['없는사람'] })).toEqual({ changed: false, onTeam: ['지민'], refused: [{ who: '없는사람', reason: 'Nobody by that name was removed.' }] })
  expect(JSON.stringify(await loadBots(paths))).toBe(before)
  expect(await run({ team: [{ name: '마케팅팀', members: ['지민'] }] })).toEqual({ team: [{ name: '지민', role: '리서치 담당', how: '리서치 담당' }] })
  expect((await readSidebarLayout(paths, { chat: (await loadBots(paths)).map(bot => bot.id) })).chat.folders).toEqual([])
  expect(changed).toHaveBeenCalledTimes(1)
  expect(JSON.stringify(await loadBots(paths))).toBe(before)
  await expect(run({ add: [{ name: '하린' }] })).rejects.toThrow('a role')
})

const LANE = ['takesCompanyLane', 'isStatusAsk', 'isCompanyAsk', 'isAssignAsk', 'isHireAsk', 'isDutyAsk', 'isDutyCancel', 'isTeamWorkAsk', 'isOutsideAsk', 'isPartsAsk', 'COMPANY_LANE_TOOLS', 'COMPANY_ASK_CHARS', 'companyNote', 'companyStatus', 'companyStatusTool', 'staffTool']
const noLane = () => expect(Object.keys(companyTools).filter(key => LANE.includes(key))).toEqual([])
const context = (paths: Parameters<typeof teamContext>[0], tasks: readonly DelegatedTask[] = []) => teamContext(paths, 'lead', tasks)
const record = async (paths: Parameters<typeof teamContext>[0], from = '2026-11-01', to = '2026-11-30'): Promise<{ done: string[]; team: { name: string; was?: string[] }[] }> => JSON.parse(await teamTool(paths, () => undefined).run({ done: [from, to] }, { task: '' })) as { done: string[]; team: { name: string; was?: string[] }[] }
const recordText = async (paths: Parameters<typeof teamContext>[0]): Promise<string> => (await record(paths)).done.join('\n')
const task = (over: Partial<DelegatedTask>): DelegatedTask => ({ id: 't', goal: '', botId: '', state: 'done', turns: 1, createdAt: '2026-11-16T01:00:00.000Z', updatedAt: '2026-11-16T01:00:00.000Z', approvals: [], log: [], ...over })
const member = (over: Partial<TeamMember>): TeamMember => ({ id: 'm1', parentId: null, depth: 1, role: 'r', brief: '', state: 'working', sessionKey: 'k', hiredAt: '2026-11-16T01:00:00.000Z', ...over })

test('an ordinary chat the person opened is not on the team: it is left out of the live lines and the roster, and removing, renaming or assigning to it is refused', async () => {
  const { paths, run } = await company()
  await run({ add: [{ name: '유나', role: '회계 담당' }] })
  const notes = await createBot(paths, { name: '독서 기록' })
  const chat = { who: '독서 기록', reason: 'This is one of the person\'s own chats, not a teammate.' }
  expect(await context(paths)).not.toContain('독서 기록')
  expect(await run({})).toEqual({ team: [{ name: '유나', role: '회계 담당', how: '회계 담당' }] })
  expect(await run({ remove: ['독서 기록'] })).toEqual({ changed: false, onTeam: ['유나'], refused: [chat] })
  expect(await run({ rename: [{ who: '독서 기록', role: '정리 담당' }] })).toEqual({ changed: false, onTeam: ['유나'], refused: [chat] })
  expect((await loadBots(paths)).find(bot => bot.id === notes.id)).toMatchObject({ name: '독서 기록' })
  expect((await loadBots(paths)).find(bot => bot.id === notes.id)!.label).toBeUndefined()
})

test('the live team lines give each teammate their state from stored tasks: working, waiting, or no work in hand with the last job; the host says no status sentence', async () => {
  const { paths, run, chief } = await company()
  expect(await context(paths)).toBe('')
  await run({ add: [{ name: '지민', role: '리서치 담당' }, { name: '서연', role: '카피 담당' }, { name: '도윤', role: '영업 담당' }, { name: '하린', role: '디자인 담당' }] })
  await createBot(paths, { name: '그냥 대화' })
  const bots = await loadBots(paths), id = (name: string) => bots.find(bot => bot.name === name)!.id
  const tasks = [
    task({ id: 'a', botId: id('지민'), state: 'running', goal: '다음 달 서울 IT 행사 일정 정리' }),
    task({ id: 'b', botId: id('서연'), state: 'done', goal: '옛 일', updatedAt: '2026-11-15T01:00:00.000Z' }),
    task({ id: 'c', botId: id('서연'), state: 'done', goal: '홍보 문구 3개' }),
    task({ id: 'd', botId: chief.id, state: 'running', goal: '경쟁사 조사', team: { members: [member({ botId: id('도윤'), brief: '리니어 신기능 조사' })], hires: 1, maxHires: 8, maxDepth: 3, big: false } }),
    task({ id: 'e', botId: id('하린'), state: 'waiting', goal: '로고 시안' }),
  ]
  const lines = (await context(paths, tasks)).split('\n')
  expect(lines[0]).toBe('Your team now, from live state:')
  expect(lines.find(line => line.startsWith('- 지민'))).toMatch(/^- 지민 \(리서치 담당\)\. Now: working on [^\n]*서울 IT 행사 일정[^\n]*\.$/)
  expect(lines.find(line => line.startsWith('- 도윤'))).toMatch(/^- 도윤 \(영업 담당\)\. Now: working on 리니어 신기능 조사/)
  expect(lines.find(line => line.startsWith('- 하린'))).toMatch(/^- 하린 \(디자인 담당\)\. Now: waiting for an answer on 로고 시안/)
  expect(lines.find(line => line.startsWith('- 서연'))).toMatch(/^- 서연 \(카피 담당\)\. Now: no work in hand\. Last finished: 홍보 문구 3개 \(2026-11-16\)\.$/)
  expect(lines.some(line => line.includes('그냥 대화'))).toBe(false)
  expect(lines.join('\n')).not.toMatch(/[가-힣]+(?:어요|에요|예요)\b/)
  noLane()
})

test('no status question skips the model: however the person asks what the team is doing, the lead gets the same live team lines and the same team tool', async () => {
  const { paths, run } = await company()
  await run({ add: [{ name: '지민', role: '리서치 담당' }, { name: '서연', role: '카피 담당' }, { name: '지우', role: '뉴스 담당' }] })
  const live = await context(paths)
  for (const name of ['지민', '서연', '지우']) expect(live).toContain(`- ${name} (`)
  expect(live.match(/Now: no work in hand/g)).toHaveLength(3)
  expect(Object.keys((teamTool(paths, () => undefined).argsSchema as { properties: object }).properties)).toEqual(['add', 'rename', 'remove', 'restore', 'done'])
  expect(live).not.toMatch(/CEO|chief|staff|employee|company|promot|department|직급|승진|마케팅팀/i)
  noLane()
})

test('picking or making things is never adding a teammate by a host guess: only the model\'s team call adds one, and a call with an artifact for a name is refused for its missing role', async () => {
  const { paths, run, changed } = await company()
  await expect(run({ add: [{ name: '로고 시안 4개' }] })).rejects.toThrow('a role')
  expect((await loadBots(paths)).map(bot => bot.name)).toEqual(['엔그램'])
  expect(await run({ add: [{ name: '김대리', role: '리서치 담당' }] })).toEqual({ changed: true, added: [{ name: '김대리', role: '리서치 담당' }] })
  expect(changed).toHaveBeenCalledTimes(1)
  noLane()
})

test('a hand-off to one teammate is the model\'s assign call however it is worded, and nothing in the host builds the assign call from the words', async () => {
  const o = await office()
  expect(facts(await o.assign({ ask: '등대 개방 시간 모아 둬', parts: [{ who: '지민', brief: '등대 개방 시간 모아 둬' }] })).started).toEqual([{ who: '지민', part: expect.any(String) as string }])
  expect(o.task.team!.members.map(m => m.role)).toEqual(['지민'])
  noLane()
  expect(Object.keys(companyTools)).not.toContain('plainHandoff')
})

test('anything that goes outside or names an app stays on the one path: the lead\'s team lines and menu do not depend on the words', async () => {
  const { paths, run } = await company()
  await run({ add: [{ name: '지민', role: '리서치 담당' }, { name: '서연', role: '카피 담당' }] })
  const before = await context(paths)
  await run({ add: [{ name: '도윤', role: '영업 담당' }] })
  await run({ remove: ['도윤'] })
  expect(await context(paths)).toBe(before)
  expect(MEMBER_BLOCKED.test('team')).toBe(true)
  noLane()
})

test('the live team lines list every teammate with their role and their last finished job, the same for any bot and any ask', async () => {
  const { paths, run, chief } = await company()
  expect(await context(paths)).toBe('')
  await run({ add: [{ name: '지우', role: '리서치 담당', how: '조사한다' }, { name: '서연', role: '카피 담당' }] })
  const bots = await loadBots(paths), kim = bots.find(bot => bot.name === '지우')!
  const tasks = [task({ botId: kim.id, goal: '다음 달 서울 IT 행사 일정 정리' })]
  const note = await context(paths, tasks)
  expect(note).toMatch(/- 지우 \(리서치 담당\)\. Now: no work in hand\. Last finished: [^\n]*서울 IT 행사 일정[^\n]*\(2026-11-16\)\./)
  expect(note).toContain('- 서연 (카피 담당). Now: no work in hand.')
  expect(await teamContext(paths, chief.id, tasks)).toBe(note)
  const own = await teamContext(paths, kim.id, tasks)
  expect(own).not.toContain('- 지우')
  expect(own).toContain('- 서연 (카피 담당)')
  for (const text of [note, own]) expect(text).not.toMatch(/CEO|chief of staff|employee|company|staff|promot|department|job title/i)
})

test('s1a round 2: the live team lines carry what each teammate is doing right now from live tasks, so a question about one busy teammate is answered from their current job', async () => {
  const { paths, run } = await company()
  await run({ add: [{ name: '하늘', role: '숙소 담당' }, { name: '보람', role: '통역 담당' }, { name: '다온', role: '가계부 담당' }] })
  const bots = await loadBots(paths), id = (name: string): string => bots.find(bot => bot.name === name)!.id
  const tasks = [
    task({ id: 'a', botId: id('하늘'), state: 'running', goal: '부산 캠핑장 세 곳 비교' }),
    task({ id: 'b', botId: id('하늘'), state: 'done', goal: '도서관 신착 도서 목록 정리' }),
    task({ id: 'c', botId: id('다온'), state: 'running', team: { members: [member({ botId: id('보람'), state: 'working', title: '셔틀 시간표 번역' })], hires: 1, maxHires: 3, maxDepth: 1, big: false } }),
  ]
  const note = await context(paths, tasks)
  expect(note).toContain('- 하늘 (숙소 담당). Now: working on 부산 캠핑장 세 곳 비교')
  expect(note).toContain('도서관 신착 도서 목록 정리')
  expect(note).toContain('- 보람 (통역 담당). Now: working on 셔틀 시간표 번역')
  const quiet = await context(paths, [])
  expect(quiet).toContain('- 다온 (가계부 담당)')
  expect(quiet.match(/Now: no work in hand/g)).toHaveLength(3)
})

test('a regular time or a question about what the team did is matched by no host words: the schedule tool and the team tool\'s record lookup are on every turn instead', async () => {
  const { paths, run } = await company()
  await run({ add: [{ name: '지민', role: '리서치 담당' }] })
  await employeeWriteBack(paths, { botId: (await loadBots(paths)).find(bot => bot.name === '지민')!.id, brief: '등대 개방 시간 조사', result: '토요일 10시에 열어요 https://lighthouse.example/open' }, new Date('2026-11-16T03:00:00Z'))
  expect(await context(paths)).not.toContain('등대')
  expect(await recordText(paths)).toMatch(/등대 개방 시간 조사 → [^\n]*\(지민, 2026-11-16\)/)
  noLane()
})

test('what the team did comes from the one team record, with the records kept per group before the team was flat read alongside and left on disk', async () => {
  const { paths, run } = await company()
  await run({ add: [{ name: '지민', role: '리서치 담당' }, { name: '서연', role: '카피 담당' }] })
  const bots = await loadBots(paths), kim = bots.find(bot => bot.name === '지민')!
  expect((await record(paths)).done).toEqual([])
  const old = '슬랙 신기능 조사 → 슬랙이 허들 요약을 냈다 https://example.com/slack (박사원, 2026-11-14)'
  await recordFacts(paths, '_team-folder1', [old], new Date('2026-11-14T03:00:00Z'))
  await employeeWriteBack(paths, { botId: kim.id, brief: '노션 신기능 조사', result: '노션이 AI 회의록을 냈다 https://example.com/notion' }, new Date('2026-11-16T03:00:00Z'))
  const now = '노션 신기능 조사 → 노션이 AI 회의록을 냈다 (지민, 2026-11-16)'
  expect((await loadBotMemory(paths, TEAM_MEMORY)).facts.map(fact => fact.text)).toEqual([now])
  expect((await teamRecord(paths)).facts.map(fact => fact.text).sort()).toEqual([now, old].sort())
  const note = await recordText(paths)
  expect(note).toContain(now)
  expect(note).toContain(old)
  expect((await loadBotMemory(paths, '_team-folder1')).facts.map(fact => fact.text)).toEqual([old])
})

import { assignTool, steerTool, stopTool, teammateOf, employeeWriteBack, handedFrom, chainPart, handoffBrief, teamContext, type AssignHost } from '../src/company-tools.js'
import { keptItems, memberTask, periodsIn, settleMember, sourceName, WRITER_RULE } from '../src/team-hire-tools.js'
import * as companyTools from '../src/company-tools.js'
import { CUT_SHORT, handBacks, lateOwed, partOutcome } from '../src/company-tools.js'
import { continuationPrompt, listTasks, TEAM_MAX_HIRES } from '../src/delegated-tasks.js'
import { runToolSession } from '../src/agent-session.js'
import { promptParts, SPEAK_RULE } from '../src/prompt.js'
import { judged, JUDGED, openRuleLines } from './rules.js'
import { MockEngine } from '../src/engine/mock.js'
import type { EngineCwd, ToolSessionResult } from '../src/engine/types.js'
import type { AgentTool } from '../src/agent-loop.js'

interface Handed { added?: string[]; reports: { who: string; part?: string; state: string; result: string; sources?: string[]; files?: string[]; id?: string; ask?: string }[]; note: string }
const handed = (members: readonly TeamMember[], added?: readonly string[]): Handed => JSON.parse(handBacks(members, added)) as Handed
class Typist extends MockEngine {
  constructor(private draft: string) { super() }
  runTools(): Promise<ToolSessionResult> { return Promise.resolve({ answer: this.draft }) }
}
const posted = async (draft: string, ask: string): Promise<string> => (await runToolSession({ engine: new Typist(draft), workdir: 'C:/tmp' as EngineCwd, tools: [] }, ask)).answer
const BAKERY = 'https://bakery.example/open', TRAIL = 'https://trail.example/notice', FERRY = 'https://ferry.example/timetable', LIBRARY = 'https://library.example/hours'
const quiet = (m: TeamMember, latest?: NonNullable<TeamMember['data']>['facts'][number]): TeamMember => { const data = { facts: [], nothing: latest ? { latest } : {} }; return { ...m, state: 'done', empty: true, data, result: '이번엔 새로 나온 게 없어요.' } }


async function office(work: (member: TeamMember) => { answer: string; asked?: boolean; error?: string } = member => ({ answer: member.writer ? `${member.role} 결과` : `${member.role} 결과 https://example.com/${member.id}` })) {
  const c = await company()
  await c.run({ add: [{ name: '지민', role: '리서치 담당', how: '자료를 찾아 출처와 함께 정리한다' }, { name: '서연', role: '카피 담당' }] })
  const task = { id: 't1', goal: '경쟁사 조사', botId: c.chief.id, state: 'running', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [] } as DelegatedTask
  const later: string[][] = []
  const away = { id: 't0', goal: '앞선 일', botId: c.chief.id, state: 'running', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [], team: { members: [{ id: 'm1', parentId: null, depth: 1, role: '지민', brief: '앞선 조사', botId: (await c.named('지민'))!.id, background: true, state: 'working', sessionKey: 's0', hiredAt: '2026-11-16T00:00:00.000Z' }], hires: 1, maxHires: TEAM_MAX_HIRES, maxDepth: 2, big: false } } as DelegatedTask
  let steerable = false, holding = false, whileAttaching = (): unknown => undefined
  const finish = (ids: string[]) => { for (const m of task.team!.members.filter(one => ids.includes(one.id))) settleMember(m, work(m), '2026-11-16T01:00:00.000Z') }
  const host: AssignHost = {
    change: async change => change(task, [...await listTasks(c.paths), task, away]),
    release: async ids => { for (const m of task.team!.members) if (ids.includes(m.id)) m.state = 'released' },
        later: async ids => { later.push(ids) },
    running: async () => steerable ? [{ parts: task.team?.members ?? [], change: host.change, later: host.later, release: host.release }] : [],
    held: botId => { const m = away.team!.members[0]!; return holding && m.botId === botId && !m.then && (m.state === 'hired' || m.state === 'working') ? { task: away, member: m } : undefined },
    job: () => ({ change: async work => { await whileAttaching(); return work(away, [away, task]) }, later: async ids => { later.push(ids) } }),
  }
  const tool = assignTool(c.paths, host, c.changed), steer = steerTool(c.paths, host, c.changed)
  return { ...c, task, away, later, finish, tool, assign: (args: Record<string, unknown>) => tool.run(args, { task: '' }), steer: (args: Record<string, unknown>) => steer.run(args, { task: '' }), holding: (on: boolean) => { holding = on }, duringAttach: (work: () => unknown) => { whileAttaching = work }, steerable: (on: boolean) => { steerable = on } }
}
interface Started { started: { who: string; part: string; thenTo?: string; from?: string }[]; addedToTeam?: string[]; handsOverWhenDone?: { from: string; to: string }[]; takenOff?: string[]; refused?: { who: string; reason: string }[]; runs?: string }
const facts = (reply: string): Started => {
  const out = JSON.parse(reply) as Started
  expect(JSON.stringify([Object.keys(out), out.runs ?? '', (out.refused ?? []).map(one => one.reason)])).not.toMatch(/[가-힣]/u)
  return out
}
const card = (t: DelegatedTask) => { const { ask, parts, sources } = readCard(continuationPrompt(t, 'report')); return { ask, backs: parts, sources } }
const RUNS = { runs: expect.any(String) as string }

test('steer changes handed-off work that is still running even after its turn ended: a new name joins it, a taken-off part keeps no result', async () => {
  const o = await office()
  await o.assign({ ask: '광주, 전주 맛집', parts: [{ who: '지민', brief: '광주 맛집 찾아줘' }, { who: '서연', brief: '전주 맛집 찾아줘' }] })
  o.task.state = 'waiting'
  for (const m of o.task.team!.members) { m.state = 'working'; m.result = '반쯤 찾은 목록' }
  o.steerable(true)
  expect(facts(await o.steer({ ask: '광주, 여수 맛집', job: '전주 맛집', replace: [{ who: '하린', brief: '여수 맛집 찾아줘' }] }))).toEqual({ started: [{ who: '하린', part: '여수 맛집' }], addedToTeam: ['하린'], takenOff: ['전주 맛집'], ...RUNS })
  expect(o.tool.closes).toBeUndefined()
  expect(o.task.team!.ask).toBe('광주, 여수 맛집')
  const members = o.task.team!.members
  expect(members.map(m => [m.role, m.topic, m.state, !!m.background])).toEqual([['지민', '광주 맛집', 'working', true], ['서연', '전주 맛집', 'released', true], ['하린', '여수 맛집', 'hired', true]])
  expect(members[1]).toMatchObject({ review: { ok: false, note: TAKEN_OFF } })
  expect(members[1]!.result).toBeUndefined()
  expect(o.later.at(-1)).toEqual(['m3'])
  expect(o.task.state).toBe('waiting')
})

test('steer never starts work of its own: with nothing handed off still running, or a stop that matches no running part, it changes nothing and says why', async () => {
  const o = await office()
  await expect(o.steer({ ask: '울산 날씨', job: '울산 날씨', add: [{ who: '지민', brief: '울산 날씨' }] })).rejects.toThrow(/No work handed off earlier is still running/)
  expect(o.task.team).toBeUndefined()
  await o.assign({ ask: '울산 날씨', parts: [{ who: '지민', brief: '울산 날씨' }] })
  for (const m of o.task.team!.members) m.state = 'working'
  o.steerable(true)
  await expect(o.steer({ ask: '창원 날씨', job: '김해', replace: [{ who: '서연', brief: '창원 날씨' }] })).rejects.toThrow('No work still running has a part named 김해. Running now: 지민 (울산 날씨).')
  await expect(o.steer({ ask: '창원 날씨', job: '마산', add: [{ who: '서연', brief: '창원 날씨' }] })).rejects.toThrow('No work still running has a part named 마산. Running now: 지민 (울산 날씨).')
  await expect(o.steer({ ask: '창원 날씨', job: '울산 날씨' })).rejects.toThrow('steer needs add or replace.')
  await expect(o.steer({ ask: '창원 날씨', job: '울산 날씨', add: [{ who: '서연', topic: '창원 날씨' }] })).rejects.toThrow('Each part needs a brief')
  expect(o.task.team!.members.map(m => [m.topic, m.state])).toEqual([['울산 날씨', 'working']])
})

test('a change that would go past the job\'s hire cap is refused before the new name joins the team', async () => {
  const o = await office()
  await o.assign({ ask: '속초, 강릉 숙소', parts: [{ who: '지민', brief: '속초 숙소 찾아줘' }, { who: '서연', brief: '강릉 숙소 찾아줘' }] })
  for (const m of o.task.team!.members) m.state = 'working'
  o.task.team!.maxHires = o.task.team!.hires
  o.steerable(true)
  expect(facts(await o.steer({ ask: '양양 숙소도', job: '속초 숙소', add: [{ who: '태오', brief: '양양 숙소 찾아줘' }] }))).toEqual({ started: [], refused: [{ who: '태오', reason: expect.stringMatching(/^Hire budget: 2 of 2 used, 0 left/) as string }] })
  expect(await o.named('태오')).toBeUndefined()
  expect(o.later).toHaveLength(1)
  expect(o.task.team!.members.map(m => [m.topic, m.state])).toEqual([['속초 숙소', 'working'], ['강릉 숙소', 'working']])
})

test('a replacement with no part named swaps out every part of the one running job, finished ones too, so the old scope leaves no words in its one result', async () => {
  const o = await office()
  await o.assign({ ask: '울릉도 배편 시간', parts: [{ who: '지민', brief: '포항-울릉도 배편 시간 찾아줘' }, { who: '서연', brief: '강릉-울릉도 배편 시간 찾아줘' }] })
  o.finish(['m1'])
  o.task.team!.members[1]!.state = 'working'
  o.steerable(true)
  expect(o.task.team!.members[0]!.result).toContain('지민 결과')
  expect(facts(await o.steer({ ask: '울릉도 말고 독도 배편 시간', replace: [{ who: '지민', brief: '울릉도-독도 배편 시간 찾아줘' }] }))).toEqual({ started: [{ who: '지민', part: '울릉도-독도 배편 시간' }], takenOff: ['포항-울릉도 배편 시간', '강릉-울릉도 배편 시간'], ...RUNS })
  expect(o.task.team!.ask).toBe('울릉도 말고 독도 배편 시간')
  expect(o.task.team!.members.map(m => [m.topic, m.state])).toEqual([['포항-울릉도 배편 시간', 'released'], ['강릉-울릉도 배편 시간', 'released'], ['울릉도-독도 배편 시간', 'hired']])
  o.finish(['m3'])
  const { backs } = card(o.task)
  expect(backs.map(one => one.who)).toEqual(['지민'])
  expect(JSON.stringify(backs)).not.toMatch(/포항|강릉/)
})

test('with two jobs running, a change that names neither is refused and changes nothing', async () => {
  const o = await office()
  await o.assign({ ask: '제주 렌터카', parts: [{ who: '지민', brief: '제주 렌터카 요금' }] })
  for (const m of o.task.team!.members) m.state = 'working'
  const job = (parts: TeamMember[]) => ({ parts, change: async <T>(work: (task: DelegatedTask) => T) => work(o.task), later: async () => undefined, release: async () => undefined })
  const tool = steerTool(o.paths, { change: async work => work(o.task, []), release: async () => undefined, later: async () => undefined, running: async () => [job(o.task.team!.members), job([{ ...o.task.team!.members[0]!, id: 'm9', topic: '부산 렌터카 요금' }])], held: () => undefined, job: () => ({ change: async work => work(o.task, []), later: async () => undefined }) }, o.changed)
  await expect(tool.run({ ask: '렌터카 말고 택시', replace: [] }, { task: '' })).rejects.toThrow(/^More than one running job is open; name the topic of a part in the one to change\. Running now: 지민 \(제주 렌터카 요금\), 지민 \(부산 렌터카 요금\)\.$/)
  expect(o.task.team!.members.map(m => m.state)).toEqual(['working'])
})

test('a change that names no part of the running job is refused before anyone new joins the team', async () => {
  const o = await office()
  await o.assign({ ask: '한강 야경 명소, 자전거 대여소', parts: [{ who: '지민', brief: '야경 명소' }, { who: '서연', brief: '자전거 대여소' }] })
  for (const m of o.task.team!.members) m.state = 'working'
  o.steerable(true)
  await expect(o.steer({ ask: '한강 캠핑장', job: '수영장', replace: [{ who: '유나', brief: '한강 캠핑장 찾아줘' }] })).rejects.toThrow('No work still running has a part named 수영장. Running now: 지민 (야경 명소), 서연 (자전거 대여소).')
  expect(await o.named('유나')).toBeUndefined()
  expect(o.task.team!.members.map(m => [m.topic, m.state])).toEqual([['야경 명소', 'working'], ['자전거 대여소', 'working']])
})

test('assign runs each agent as a member of their own, adds an unknown name on the spot, and the one result step gets each part under its teammate', async () => {
  const o = await office()
  const said = facts(await o.assign({ ask: '노션, 슬랙, 리니어 신기능', parts: [{ who: '지민', brief: '노션 신기능' }, { who: '서연', brief: '슬랙 신기능' }, { who: '도윤', brief: '리니어 신기능' }] }))
  const lee = (await o.named('도윤'))!
  expect(lee.label).toBe('리니어 신기능 담당')
  expect(said).toEqual({ started: [{ who: '지민', part: '노션 신기능' }, { who: '서연', part: '슬랙 신기능' }, { who: '도윤', part: '리니어 신기능' }], addedToTeam: ['도윤'], ...RUNS })
  o.finish(o.later.at(-1)!)
  const back = card(o.task)
  expect(back.ask).toBe('노션, 슬랙, 리니어 신기능')
  expect(back.backs.map(r => [r.who, r.part, r.state, r.result])).toEqual([['지민', undefined, 'done', '지민 결과 https://example.com/m1'], ['서연', undefined, 'done', '서연 결과 https://example.com/m2'], ['도윤', undefined, 'done', '도윤 결과 https://example.com/m3']])
  expect(o.task.team!.members.map(m => [m.botId === (m.role === '도윤' ? lee.id : m.botId), m.lookup, m.state, m.background])).toEqual([[true, true, 'done', true], [true, true, 'done', true], [true, true, 'done', true]])
  expect(o.task.team!.members[0]!.botId).toBe((await o.named('지민'))!.id)
  expect(o.tool.closes).toBeUndefined()
  const making = await office()
  facts(await making.assign({ ask: '노션 신기능 표, 슬랙 신기능', parts: [{ who: '지민', brief: '노션 신기능 표로 저장', make: true }, { who: '서연', brief: '슬랙 신기능' }] }))
  expect(making.task.team!.members.map(m => [m.role, m.lookup, m.make])).toEqual([['지민', undefined, true], ['서연', true, undefined]])
  making.finish(making.later.at(-1)!)
  const out = card(making.task)
  expect(out.backs.map(r => [r.who, r.state])).toEqual([['지민', 'failed'], ['서연', 'done']])
  expect(out.backs[1]!.result).toContain('https://example.com/m2')
  const step = continuationPrompt(making.task, 'report')
  expect(step).toContain('not how it was made')
  expect(step).toContain('its source link')
  expect(MEMBER_BLOCKED.test('assign')).toBe(true)
  noLane()
})

test('assign answers with what started as facts, never closes the turn, and leaves the work running in the background', async () => {
  const o = await office()
  expect(facts(await o.assign({ ask: '다음 달 서울 IT 행사 일정', parts: [{ who: '지민', brief: '다음 달 서울 IT 행사 일정 정리' }] }))).toEqual({ started: [{ who: '지민', part: '서울 IT 행사 일정' }], ...RUNS })
  expect(o.tool.closes).toBeUndefined()
  expect(o.later).toEqual([['m1']])
  expect(o.task.team!.members[0]).toMatchObject({ background: true, state: 'hired', role: '지민' })
  expect(facts(await o.assign({ ask: '조사하고 홍보 문구 3개', parts: [{ who: '지민', brief: '조사' }], then: { who: '서연', brief: '홍보 문구 3개' } }))).toEqual({ started: [{ who: '지민', part: '조사', thenTo: '서연' }], ...RUNS })
  expect(o.task.team!.members[1]!.then).toEqual({ botId: (await o.named('서연'))!.id, who: '서연', brief: '홍보 문구 3개' })
})

test('a failed part is said as failed, and an agent who needs the person is asked up', async () => {
  const failing = await office(member => member.role === '서연' ? { answer: '', error: 'no source' } : { answer: `${member.role} 결과 https://example.com/a` })
  await failing.assign({ ask: 'a, b', parts: [{ who: '지민', brief: 'a' }, { who: '서연', brief: 'b' }] })
  failing.finish(failing.later.at(-1)!)
  const out = card(failing.task)
  expect(out.backs.map(r => [r.who, r.state])).toEqual([['지민', 'done'], ['서연', 'failed']])
  expect(out.backs[0]!.result).toBe('지민 결과 https://example.com/a')
  expect(continuationPrompt(failing.task, 'report')).toContain('what was handed back, not how it was made')
  expect(failing.task.team!.members.map(m => m.state)).toEqual(['done', 'failed'])
  const asking = await office(() => ({ answer: '어느 달인가요?', asked: true }))
  await asking.assign({ ask: 'a', parts: [{ who: '지민', brief: 'a' }] })
  asking.finish(asking.later.at(-1)!)
  expect(asking.task.team!.members[0]).toMatchObject({ state: 'waiting', result: '어느 달인가요?' })
  expect(card(asking.task).backs.map(r => [r.who, r.state, r.result])).toEqual([['지민', 'asking', '어느 달인가요?']])
  expect(continuationPrompt(asking.task, 'report')).toContain('어느 달인가요?')
})

test('a handoff with no new brief joins the job the agent is on, or takes their last finished result', async () => {
  const o = await office()
  const hand = { ask: '지민이 한 걸로 홍보 문구 3개', then: { who: '서연', brief: '홍보 문구 3개', after: '지민' } }
  expect(facts(await o.assign(hand))).toEqual({ started: [], refused: [{ who: '지민', reason: expect.stringMatching(/no finished work/) as string }] })
  expect(o.task.team).toBeUndefined()
  o.holding(true)
  expect(facts(await o.assign(hand))).toEqual({ started: [], handsOverWhenDone: [{ from: '지민', to: '서연' }] })
  expect(o.away.team!.members[0]!.then).toMatchObject({ who: '서연', botId: (await o.named('서연'))!.id })
  expect(o.task.team).toBeUndefined()
  o.holding(false)
  const { createTask, updateTask } = await import('../src/delegated-tasks.js')
  const earlier = await createTask(o.paths, '행사 조사', o.chief.id)
  const kim = (await o.named('지민'))!
  await updateTask(o.paths, earlier.id, t => { t.state = 'done'; t.team = { members: [{ id: 'm1', parentId: null, depth: 1, role: '지민', brief: '행사', botId: kim.id, state: 'released', result: '11월 20일 서울 AI 서밋 https://example.com/summit', sessionKey: 's', hiredAt: '2026-11-16T00:00:00.000Z', finishedAt: '2026-11-16T00:01:00.000Z' }], hires: 1, maxHires: 8, maxDepth: 3, big: false } })
  expect(facts(await o.assign(hand))).toEqual({ started: [{ who: '서연', part: '홍보 문구 3개', from: '지민' }], ...RUNS })
  expect(o.task.team!.members[0]).toMatchObject({ writer: true, title: '홍보 문구 3개', background: true, givenBy: { task: earlier.id, part: 'm1' } })
  o.finish(o.later.at(-1)!)
  expect(card(o.task).backs.map(r => [r.who, r.state, r.result])).toEqual([['서연', 'done', '서연 결과']])
  expect(continuationPrompt(o.task, 'report')).toContain('Write the one result for the person from the ask card')
  expect(o.task.team!.members[0]!.lookup).toBeUndefined()
  expect(o.task.team!.members[0]!.brief).toBe(handoffBrief('홍보 문구 3개', '지민', '11월 20일 서울 AI 서밋 https://example.com/summit', '행사'))
  expect(handedFrom(o.task.team!.members[0]!.brief)).toEqual({ brief: '홍보 문구 3개', from: '지민', job: '행사', result: '11월 20일 서울 AI 서밋 https://example.com/summit' })
  expect(handedFrom(handoffBrief('문구', '지민', '결과'))).toEqual({ brief: '문구', from: '지민', job: '', result: '결과' })
  expect(handedFrom('그냥 일')).toBeUndefined()
})

test('a handoff with no new brief never takes a result from another thread', async () => {
  const o = await office()
  const { createBot } = await import('../src/bots.js'), { createTask, updateTask } = await import('../src/delegated-tasks.js')
  const kim = (await o.named('지민'))!, other = await createBot(o.paths, { name: '개인 메모' })
  const elsewhere = await createTask(o.paths, '사적인 일', other.id)
  await updateTask(o.paths, elsewhere.id, t => { t.state = 'done'; t.team = { members: [{ id: 'm1', parentId: null, depth: 1, role: '지민', brief: '사적인 조사', botId: kim.id, state: 'released', result: '다른 대화의 비공개 결과', sessionKey: 's', hiredAt: '2026-11-16T00:00:00.000Z', finishedAt: '2026-11-16T09:00:00.000Z' }], hires: 1, maxHires: 8, maxDepth: 3, big: false } })
  const hand = { ask: '지민이 한 걸로 홍보 문구 3개', then: { who: '서연', brief: '홍보 문구 3개', after: '지민' } }
  expect(facts(await o.assign(hand))).toEqual({ started: [], refused: [{ who: '지민', reason: expect.stringMatching(/no finished work/) as string }] })
  expect(o.task.team).toBeUndefined()
  const here = await createTask(o.paths, '행사 조사', o.chief.id)
  await updateTask(o.paths, here.id, t => { t.state = 'done'; t.team = { members: [{ id: 'm1', parentId: null, depth: 1, role: '지민', brief: '행사', botId: kim.id, state: 'released', result: '이 대화의 결과', sessionKey: 's', hiredAt: '2026-11-16T00:00:00.000Z', finishedAt: '2026-11-16T00:01:00.000Z' }], hires: 1, maxHires: 8, maxDepth: 3, big: false } })
  await o.assign(hand)
  expect(o.task.team!.members[0]!.brief).toBe(handoffBrief('홍보 문구 3개', '지민', '이 대화의 결과', '행사'))
  expect(JSON.stringify(o.task.team)).not.toContain('비공개')
})

test('a finished job waits for the agent\'s own turn to end and goes into their conversation whole', async () => {
  const o = await office()
  const { appendBotTurn } = await import('../src/bots.js')
  const kim = (await o.named('지민'))!, at = '2026-11-16T02:59:00.000Z'
  let busy = true
  await appendBotTurn(o.paths, kim.id, { role: 'user', text: '내 질문', at })
  const wrote = employeeWriteBack(o.paths, { botId: kim.id, brief: '노션 조사', result: '노션 결과' }, new Date('2026-11-16T03:00:00.000Z'), () => busy)
  await new Promise(resolve => setTimeout(resolve, 60))
  expect((await loadBotMemory(o.paths, kim.id)).facts).toHaveLength(1)
  expect((await readBotTranscript(o.paths, kim.id)).map(turn => turn.text)).toEqual(['내 질문'])
  await appendBotTurn(o.paths, kim.id, { role: 'assistant', text: '내 답', at })
  busy = false
  await wrote
  await appendBotTurn(o.paths, kim.id, { role: 'user', text: '다음 질문', at })
  expect((await readBotTranscript(o.paths, kim.id)).map(turn => [turn.role, turn.text])).toEqual([['user', '내 질문'], ['assistant', '내 답'], ['user', '노션 조사'], ['assistant', '노션 결과'], ['user', '다음 질문']])
})

test('assign refuses the primary bot and then starts nothing and brings nobody back', async () => {
  const o = await office()
  await o.run({ remove: ['서연'] })
  expect(facts(await o.assign({ ask: 'a, b', parts: [{ who: '서연', brief: 'a' }, { who: '엔그램', brief: 'b' }] }))).toEqual({ started: [], refused: [{ who: '엔그램', reason: expect.stringMatching(/own chats, not a teammate/) as string }] })
  expect(o.task.team).toBeUndefined()
  expect(o.later).toEqual([])
  expect(await o.named('서연')).toBeUndefined()
})

test('a teammate taken off earlier and named in assign is back on the team with their own memory and voice and has the part, so a line said before the call holds', async () => {
  const o = await office()
  const before = (await o.named('서연'))!
  await o.run({ remove: ['서연'] })
  expect(facts(await o.assign({ ask: '도서관 두 곳 휴관일', parts: [{ who: '서연', brief: '중앙도서관 이번 달 휴관일 찾아줘' }, { who: '지민', brief: '시립도서관 이번 달 휴관일 찾아줘' }] }))).toEqual({ started: [{ who: '서연', part: '중앙도서관 휴관일' }, { who: '지민', part: '시립도서관 휴관일' }], addedToTeam: ['서연'], ...RUNS })
  const back = (await o.named('서연'))!
  expect(back.id).toBe(before.id)
  expect(back.purpose).toBe(before.purpose)
  expect(o.task.team!.members.map(m => [m.role, m.botId])).toEqual([['서연', before.id], ['지민', (await o.named('지민'))!.id]])
  expect(o.later).toHaveLength(1)
})

test('every refusal assign can give leaves the team, the removed teammates and the jobs as they were', async () => {
  const cases: { why: string; setup?: (o: Awaited<ReturnType<typeof office>>) => void; args: Record<string, unknown>; throws?: true; steer?: true }[] = [
    { why: 'own bot', args: { ask: '꽃집, 빵집', parts: [{ who: '서연', brief: '시장 꽃집 영업시간' }, { who: '엔그램', brief: '시장 빵집 영업시간' }] } },
    { why: 'source not on the team', args: { ask: '서연이 하던 걸로 포스터 문구', then: { who: '하린', brief: '포스터 문구 한 줄', after: '서연' } } },
    { why: 'source has no work', args: { ask: '지민이 한 걸로 안내문', then: { who: '서연', brief: '안내문 두 줄 쓰기', after: '지민' } } },
    { why: 'source has no work, new recipient', args: { ask: '지민이 한 걸로 안내문', then: { who: '하린', brief: '안내문 두 줄 쓰기', after: '지민' } } },
    { why: 'job limit', setup: o => { o.task.turns = 999 }, args: { ask: '수영장 휴장일', parts: [{ who: '서연', brief: '구민 수영장 휴장일' }, { who: '하린', brief: '시립 수영장 휴장일' }] } },
    { why: 'job limit with only teammates on the team', setup: o => { o.task.turns = 999 }, args: { ask: '수영장 휴장일', parts: [{ who: '지민', brief: '구민 수영장 휴장일' }] } },
    { why: 'no running job', setup: o => { o.task.state = 'waiting' }, args: { ask: '전시 일정', parts: [{ who: '서연', brief: '미술관 전시 일정' }] } },
    { why: 'no running job for a hand-over', setup: o => { o.task.state = 'waiting' }, args: { ask: '전시 일정', parts: [{ who: '지민', brief: '미술관 전시 일정' }], then: { who: '서연', brief: '전시 소개 한 줄', after: '지민' } } },
    { why: 'missing brief', args: { ask: '전시', parts: [{ who: '서연', brief: '' }] }, throws: true },
    { why: 'then without who', args: { ask: '전시', parts: [{ who: '서연', brief: '미술관 전시 일정' }], then: { who: '', brief: '소개 한 줄' } }, throws: true },
    { why: 'then without after', args: { ask: '전시', parts: [{ brief: '미술관 전시 일정' }], then: { who: '서연', brief: '소개 한 줄' } }, throws: true },
    { why: 'hand-over to a removed teammate when the source job is full', setup: o => { o.holding(true); o.away.team!.hires = TEAM_MAX_HIRES }, args: { ask: '지민이 하던 꽃시장 조사로 지도 설명', then: { who: '서연', brief: '꽃시장 지도 설명 두 줄', after: '지민' } } },
    { why: 'hand-over to a new teammate when the source job is full', setup: o => { o.holding(true); o.away.team!.hires = TEAM_MAX_HIRES }, args: { ask: '지민이 하던 꽃시장 조사로 지도 설명', then: { who: '하린', brief: '꽃시장 지도 설명 두 줄', after: '지민' } } },
    { why: 'steer with nothing running', args: { ask: '전시', job: '전시 일정', add: [{ who: '서연', brief: '박물관 전시 일정' }] }, throws: true, steer: true },
  ]
  for (const one of cases) {
    const o = await office()
    await o.run({ remove: ['서연'] })
    one.setup?.(o)
    const { listTasks } = await import('../src/delegated-tasks.js')
    const state = async () => JSON.stringify([(await loadBots(o.paths)).map(bot => [bot.id, bot.name, bot.label]), (await loadArchivedBots(o.paths)).map(bot => bot.id), (await listTasks(o.paths)).map(t => [t.id, t.state, t.team]), o.task.team ?? null, o.later, o.away])
    const before = await state(), calls = o.changed.mock.calls.length
    const call = one.steer ? o.steer : o.assign
    if (one.throws) await expect(call(one.args), one.why).rejects.toThrow()
    else expect(facts(await call(one.args)), one.why).toMatchObject({ started: [], refused: [expect.anything()] })
    expect(await state(), one.why).toBe(before)
    expect(o.changed.mock.calls.length, one.why).toBe(calls)
  }
})

test('a hand-over to someone taken off earlier brings them back and says so, even when nothing new starts now', async () => {
  const o = await office()
  await o.run({ remove: ['서연'] })
  o.holding(true)
  const out = facts(await o.assign({ ask: '지민이 모은 캠핑장 목록으로 준비물 체크리스트', then: { who: '서연', brief: '준비물 체크리스트 만들기', after: '지민' } }))
  expect(out).toEqual({ started: [], addedToTeam: ['서연'], handsOverWhenDone: [{ from: '지민', to: '서연' }] })
  expect((await o.named('서연'))).toBeDefined()
  expect(o.away.team!.members[0]!.then).toMatchObject({ who: '서연', botId: (await o.named('서연'))!.id })
  expect(o.changed).toHaveBeenCalled()
})

test('a hand-over to someone still working holds its place in that job when assign answers, so it always starts when they finish', async () => {
  const o = await office()
  o.holding(true)
  o.away.team!.hires = TEAM_MAX_HIRES - 1
  const out = facts(await o.assign({ ask: '지민이 보고 있는 야시장 정보로 방문 순서 짜기', then: { who: '하린', brief: '야시장 방문 순서 세 줄', after: '지민' } }))
  expect(out).toEqual({ started: [], addedToTeam: ['하린'], handsOverWhenDone: [{ from: '지민', to: '하린' }] })
  expect(o.away.team!.hires).toBe(TEAM_MAX_HIRES)
  const kim = o.away.team!.members[0]!
  expect(kim.then).toMatchObject({ who: '하린', botId: (await o.named('하린'))!.id })
  settleMember(kim, { answer: '야시장 세 곳 https://night.example/markets' }, '2026-11-16T02:00:00.000Z')
  const id = chainPart(o.away, { ...kim, then: kim.then! }, '2026-11-16T02:00:01.000Z')
  expect(o.away.team!.hires).toBe(TEAM_MAX_HIRES)
  const next = o.away.team!.members.find(m => m.id === id)!
  expect(next).toMatchObject({ role: '하린', background: true, givenBy: { task: o.away.id, part: kim.id } })
  expect(handedFrom(next.brief)).toMatchObject({ from: '지민', result: '야시장 세 곳 https://night.example/markets' })
  settleMember(next, { answer: '1. 남문 야시장 2. 중앙 야시장 3. 강변 야시장' }, '2026-11-16T02:01:00.000Z')
  expect(card(o.away).backs.map(r => [r.who, r.state])).toContainEqual(['하린', 'done'])
  expect(continuationPrompt(o.away, 'report')).toContain('강변 야시장')
})

test('a source that finishes while assign brings someone back hands over that finished work at once, and one that stops with nothing says so; nothing is undone', async () => {
  const o = await office()
  await o.run({ remove: ['서연'] })
  o.holding(true)
  const kim = o.away.team!.members[0]!
  o.duringAttach(() => { settleMember(kim, { answer: '수목원 두 곳 https://arboretum.example/list' }, '2026-11-16T02:00:00.000Z') })
  const out = facts(await o.assign({ ask: '지민이 찾던 수목원으로 소풍 안내', then: { who: '서연', brief: '소풍 안내 두 줄', after: '지민' } }))
  expect(out).toEqual({ started: [], addedToTeam: ['서연'], handsOverWhenDone: [{ from: '지민', to: '서연' }] })
  expect(await o.named('서연')).toBeDefined()
  const next = o.away.team!.members.find(m => m.role === '서연')!
  expect(handedFrom(next.brief)).toMatchObject({ from: '지민', result: '수목원 두 곳 https://arboretum.example/list' })
  expect(next.givenBy).toEqual({ task: o.away.id, part: kim.id })
  expect(o.later.at(-1)).toEqual([next.id])
  expect(o.away.team!.hires).toBe(2)

  const p = await office()
  await p.run({ remove: ['서연'] })
  p.holding(true)
  p.duringAttach(() => { p.away.team!.members[0]!.state = 'failed' })
  const lost = facts(await p.assign({ ask: '지민이 찾던 수목원으로 소풍 안내', then: { who: '서연', brief: '소풍 안내 두 줄', after: '지민' } }))
  expect(lost).toEqual({ started: [], addedToTeam: ['서연'], handOverNotStarted: [{ from: '지민', to: '서연' }] })
  expect(await p.named('서연')).toBeDefined()
  expect(p.away.team!.hires).toBe(1)
  expect(p.away.team!.members[0]!.then).toBeUndefined()
  expect(p.changed).toHaveBeenCalled()
})

test('two hand-overs and two new parts asked at the same moment never promise more than the job has room for', async () => {
  const o = await office()
  o.holding(true)
  const away = o.away.team!
  away.members.push({ ...away.members[0]!, id: 'm2', role: '서연', botId: (await o.named('서연'))!.id, sessionKey: 's1' })
  away.hires = TEAM_MAX_HIRES - 1
  const outs = await Promise.all([
    o.assign({ ask: '지민 걸로 전단', then: { who: '하린', brief: '전단 문구', after: '지민' } }),
    o.assign({ ask: '서연 걸로 포스터', then: { who: '도윤', brief: '포스터 문구', after: '서연' } }),
  ]).then(all => all.map(facts))
  expect(outs.filter(one => one.handsOverWhenDone).length).toBe(1)
  expect(outs.filter(one => one.refused).length).toBe(1)
  expect(away.hires).toBe(TEAM_MAX_HIRES)
  expect(away.members.filter(m => m.then).length).toBe(1)

  o.task.team = { members: [], hires: TEAM_MAX_HIRES - 1, maxHires: TEAM_MAX_HIRES, maxDepth: 2, big: false }
  const parts = await Promise.all([
    o.assign({ ask: '동물원 휴무', parts: [{ who: '지민', brief: '어린이대공원 휴무일' }] }),
    o.assign({ ask: '식물원 휴무', parts: [{ who: '서연', brief: '서울식물원 휴무일' }] }),
  ]).then(all => all.map(facts))
  expect(parts.filter(one => one.started.length).length).toBe(1)
  expect(o.task.team.hires).toBe(TEAM_MAX_HIRES)
  expect(o.task.team.members).toHaveLength(1)
})

test('a job that ends before a promised hand-over starts gives that as a fact, to the call and to the result step', async () => {
  const o = await office()
  o.holding(true)
  o.duringAttach(() => { o.away.state = 'done' })
  expect(facts(await o.assign({ ask: '지민이 보던 공연 일정으로 소개 글', then: { who: '서연', brief: '공연 소개 두 줄', after: '지민' } }))).toEqual({ started: [], handOverNotStarted: [{ from: '지민', to: '서연' }] })
  expect(o.away.team!.hires).toBe(1)

  const p = await office()
  p.holding(true)
  await p.assign({ ask: '지민이 보던 공연 일정으로 소개 글', then: { who: '서연', brief: '공연 소개 두 줄', after: '지민' } })
  p.away.team!.members[0]!.state = 'failed'
  expect(continuationPrompt(p.away, 'report')).toMatch(/- 지민 \[failed\] → 서연 \[not started\]/)
})

test('a finished job is written to the agent\'s own conversation, their memory and the one team record', async () => {
  const o = await office()
  const kim = (await o.named('지민'))!
  await employeeWriteBack(o.paths, { botId: kim.id, brief: '노션 신기능 조사', result: '노션이 AI 회의록을 추가했습니다. https://notion.so/releases' }, new Date('2026-11-16T03:00:00.000Z'))
  expect((await readBotTranscript(o.paths, kim.id)).map(turn => [turn.role, turn.text])).toEqual([['user', '노션 신기능 조사'], ['assistant', '노션이 AI 회의록을 추가했습니다. https://notion.so/releases']])
  const line = '노션 신기능 조사 → 노션이 AI 회의록을 추가했습니다. (지민, 2026-11-16)'
  expect((await loadBotMemory(o.paths, kim.id)).facts.map(fact => fact.text)).toEqual([line])
  expect((await loadBotMemory(o.paths, TEAM_MEMORY)).facts.map(fact => fact.text)).toEqual([line])
  await employeeWriteBack(o.paths, { botId: kim.id, brief: '슬랙 조사', result: '가'.repeat(400) }, new Date('2026-11-16T04:00:00.000Z'))
  const long = (await loadBotMemory(o.paths, kim.id)).facts[1]!.text
  expect(long.length).toBeLessThanOrEqual(160)
  expect(long.endsWith('(지민, 2026-11-16)')).toBe(true)
  const mate = await teammateOf(o.paths, kim.id, new Date('2026-11-16T05:00:00.000Z')), me = { role: '지민', brief: '리니어 조사' } as TeamMember
  const note = `${memberPersona(me, mate).who}\n${memberTask(me, '경쟁사 조사', undefined, new Date('2026-11-16T05:00:00.000Z'), mate)}`
  expect(note).toContain('You are 지민, 리서치 담당, on this person\'s team.')
  expect(note).toContain('What you remember:\n')
  expect(note).toContain('노션 신기능 조사 →')
  expect(note.match(/You are /g)).toHaveLength(1)
  expect(note).not.toMatch(/employee|company|chief of staff|boss/i)
  const ids = { chat: (await loadBots(o.paths)).map(bot => bot.id) }
  const folder = (await changeSidebarLayout(o.paths, { kind: 'chat', change: { action: 'create-folder', name: '마케팅팀' } }, ids)).chat.folders.at(-1)!
  await changeSidebarLayout(o.paths, { kind: 'chat', change: { action: 'move-item', id: kim.id, folder: folder.id } }, ids)
  await employeeWriteBack(o.paths, { botId: kim.id, brief: '리니어 조사', result: '결과' }, new Date('2026-11-16T06:00:00.000Z'))
  expect((await loadBotMemory(o.paths, TEAM_MEMORY)).facts).toHaveLength(3)
  expect((await loadBotMemory(o.paths, `_team-${folder.id}`)).facts).toEqual([])
})

const part = (id: string, role: string, brief: string, rest: Partial<TeamMember> = {}): TeamMember => ({ id, parentId: null, depth: 1, role, brief, botId: `bot-${id}`, lookup: true, state: 'done', sessionKey: `s-${id}`, hiredAt: '', ...rest })

test('the hand-back holds one report per agent with their words and their link, and a part that failed is in it as failed', () => {
  const bread = part('m1', '하늘', '밀밭 빵집 개점일 알아봐', { topic: '빵집', result: `밀밭 빵집은 3월 4일에 문을 열어요. ${BAKERY}`, sources: [BAKERY], review: { ok: true, note: 'auto' } })
  const trail = part('m2', '보람', '둘레길 통제 구간 알아봐', { topic: '둘레길', state: 'failed', result: 'Failed: it ended without an answer.' })
  const out = handed([bread, trail])
  expect(out.reports).toEqual([{ who: '하늘', part: '빵집', state: 'done', result: bread.result, sources: [BAKERY] }, { who: '보람', part: '둘레길', state: 'nothing found', result: trail.result }])
  expect(out.note).toBeUndefined()
})

test('one agent\'s background result is handed back as they wrote it, and a hand-off brief keeps the facts it was made from', () => {
  const words = `여객선 첫 배는 아침 6시 40분이에요. ${FERRY}`
  const out = JSON.parse(employeesAnswer(teamTask([part('m1', '하늘', '여객선 첫 배 시간', { background: true, result: words })]))!) as Handed
  expect(out.reports).toEqual([{ who: '하늘', state: 'done', result: words }])
  expect(handedFrom(handoffBrief('안내판 글귀 하나 지어', '하늘', words, '여객선 첫 배 시간'))).toEqual({ brief: '안내판 글귀 하나 지어', from: '하늘', job: '여객선 첫 배 시간', result: words })
  expect(out.note).toBeUndefined()
})

test('adding one named teammate with one duty is the model\'s one team call, and it adds them with that role', async () => {
  const c = await company()
  expect(await c.run({ add: [{ name: '다온', role: '일정 담당' }] })).toEqual({ changed: true, added: [{ name: '다온', role: '일정 담당' }] })
  expect((await c.named('다온'))!.label).toBe('일정 담당')
  noLane()
})

test('who one teammate is and what they did is in the live team lines on every turn: their role and finished work', async () => {
  const o = await office()
  const bots = await loadBots(o.paths), kim = bots.find(bot => bot.name === '지민')!
  const note = await context(o.paths, [task({ botId: kim.id, goal: '캠핑장 예약 가능한 날 모으기' })])
  expect(note).toContain('- 지민 (리서치 담당). Now: no work in hand. Last finished: 캠핑장 예약 가능한 날 모으기')
  expect(note).toContain('캠핑장 예약 가능한 날 모으기')
  expect(note).toContain('- 서연 (카피 담당)')
  expect(note).not.toContain('말투')
  expect(Object.keys(companyTools)).not.toContain('aboutEmployee')
})

import stored from './fixtures/stack2-team.json' with { type: 'json' }
const c3 = stored.c3.members as TeamMember[], c5 = stored.c5.members as TeamMember[]


test('the results as they were stored reach the lead whole: every teammate\'s words and pages, and the voice rule asks for no account of the looking', () => {
  const out = handed(c3)
  expect(out.reports.map(r => r.result)).toEqual(c3.map(m => m.result ?? ''))
  expect(out.reports.map(r => r.sources ?? [])).toEqual(c3.map(m => m.sources ?? []))
  expect(handed(c5).reports[0]!.result).toBe(c5[0]!.result)
  expect(openRuleLines().join('\n')).toContain(SPEAK_RULE)
  expect(promptParts({ desktop: false, workflow: false, browser: false, planned: false, pageSteps: false }).speak).toBe(SPEAK_RULE)
  expect(promptParts({ desktop: false, workflow: false, browser: false, planned: false, pageSteps: false }, { who: 'You are 하늘.', rule: '' }).speak).toBe('')
})

test('no writer pass follows the lead: its merged draft, table and link included, is the answer byte for byte', async () => {
  const draft = `빵집이랑 둘레길 소식 모아 왔어요.\n\n| 항목 | 내용 |\n|---|---|\n| 빵집 | 3월 4일 개점 [밀밭 빵집](${BAKERY}) |\n| 둘레길 | 2구간 통제 [공원 공지](${TRAIL}) |`
  expect(await posted(draft, '빵집 개점일이랑 둘레길 통제 구간 표로 알려줘')).toBe(draft)
  expect(Object.keys(companyTools).filter(name => /report|answer|hand|summary/i.test(name)).sort()).toEqual(['employeesAnswer', 'handBacks', 'handedFrom', 'handoffBrief', 'writesFromHandover'])
})

test('a hand-off in the background: while the receiver works the giver is handed back with the receiver still at work, then both done, and a part that asks the person is left to the lead', () => {
  const giver = part('m1', '하늘', '도서관 개관 시간 알아봐', { background: true, result: `새 도서관은 평일 9시에 열어요. ${LIBRARY}`, then: { botId: 'bot-m2', who: '보람', brief: '안내 문구 두 줄 써' } })
  const receiver = part('m2', '보람', handoffBrief('안내 문구 두 줄 써', '하늘', giver.result!, giver.brief), { background: true, lookup: undefined, writer: true, state: 'working', givenBy: { task: 'job', part: 'm1' } })
  const first = JSON.parse(employeesAnswer(teamTask([giver, receiver]))!) as Handed
  expect(first.reports.map(r => [r.who, r.state])).toEqual([['하늘', 'done'], ['보람', 'still working']])
  const lines = '평일 아침 9시, 새 도서관이 문을 열어요\n퇴근길에도 들르세요'
  const both = JSON.parse(employeesAnswer(teamTask([giver, { ...receiver, state: 'done', result: lines }]))!) as Handed
  expect(both.reports.map(r => [r.who, r.result])).toEqual([['하늘', giver.result], ['보람', lines]])
  expect(employeesAnswer(teamTask([{ ...giver, state: 'waiting' }]))).toBeUndefined()
})

test('a hand-back carries the pages a teammate read when their words name none', () => {
  const out = handed([part('m1', '하늘', '주말 산행 날씨', { result: '토요일 정상은 맑고 영하 2도예요.', sources: ['https://weather.example/peak'] })])
  expect(out.reports[0]).toEqual({ who: '하늘', state: 'done', result: '토요일 정상은 맑고 영하 2도예요.', sources: ['https://weather.example/peak'] })
  expect(out.note).toBeUndefined()
})

test('a part that read a page after a search keeps the page ahead of the search address in what it hands back', () => {
  const search = 'https://search.naver.com/search.naver?query=peak', page = 'https://weather.example/peak'
  const m = part('m1', '하늘', '주말 산행 날씨', { state: 'working' })
  settleMember(m, { answer: `토요일 정상은 맑고 영하 2도예요. ${page}`, sources: [search, page] }, '2026-11-17T03:00:00.000Z', true)
  expect(m.sources).toEqual([page, search])
  expect(handed([m]).reports[0]!.sources).toEqual([page, search])
})

test('assign matches the name the model passes exactly: a name with a particle is a new teammate, never the one it starts with', async () => {
  const o = await office()
  expect(facts(await o.assign({ ask: '전시 일정과 굿즈 문구', parts: [{ who: '지민', brief: '전시 일정 조사' }, { who: '지민이랑', brief: '굿즈 가격 조사' }], then: { who: '서연', brief: '굿즈 문구 한 줄 써줘' } }))).toEqual({ started: [{ who: '지민', part: '전시 일정', thenTo: '서연' }, { who: '지민이랑', part: '굿즈 가격' }], addedToTeam: ['지민이랑'], ...RUNS })
  expect((await loadBots(o.paths)).map(bot => bot.name).sort()).toEqual(['서연', '엔그램', '지민', '지민이랑'])
  expect(o.task.team!.members.map(m => [m.role, m.then?.who])).toEqual([['지민', '서연'], ['지민이랑', undefined]])
  noLane()
})

test('the live team lines stop at their cap and name the rest of the team only', async () => {
  const { paths, run } = await company()
  const many = Array.from({ length: 40 }, (_, i) => ({ name: `팀원${String(i + 1).padStart(2, '0')}`, role: `연구 담당 ${'가'.repeat(40)}` }))
  await run({ add: many })
  const lines = await context(paths)
  expect(lines.length).toBeLessThanOrEqual(TEAM_LINES_CHARS + 40 * 8)
  expect(lines.split('\n').slice(0, -1).join('\n').length).toBeLessThanOrEqual(TEAM_LINES_CHARS)
  expect(lines.split('\n').at(-1)).toMatch(/^Also on the team: .*팀원40\.$/)
  for (const one of many) expect(lines).toContain(one.name)
})

test('one hand-off sentence, whoever is new and however many take a part', async () => {
  const o = await office()
  const three = { ask: 'a, b, 리니어', parts: [{ who: '지민', brief: 'a' }, { who: '서연', brief: 'b' }, { who: '도윤', brief: '리니어 조사' }] }
  const started = [{ who: '지민', part: 'a' }, { who: '서연', part: 'b' }, { who: '도윤', part: '리니어' }]
  expect(facts(await o.assign(three))).toEqual({ started, addedToTeam: ['도윤'], ...RUNS })
  expect(facts(await o.assign(three))).toEqual({ started, ...RUNS })
  expect(o.task.team!.members.at(-1)).toMatchObject({ topic: '리니어', title: '리니어 조사' })
  expect(card(o.task).backs.map(r => [r.who, r.state, r.result])).toEqual([['지민', 'working', undefined], ['서연', 'working', undefined], ['도윤', 'working', undefined], ['지민', 'working', undefined], ['서연', 'working', undefined], ['도윤', 'working', undefined]])
  const later = handed([o.task.team!.members.at(-1)!, o.task.team!.members[0]!])
  expect(later.reports.map(r => [r.who, r.state, r.result])).toEqual([['도윤', 'still working', ''], ['지민', 'still working', '']])
  expect(later.reports[0]!.part).toBe('리니어')
})

test('what a job was, from the words it was asked in', () => {
  for (const [brief, title] of [
    ['노션의 이번 주 신기능을 조사해서 정리해줘.', '노션의 이번 주 신기능 조사'], ['다음 달 서울 IT 행사 일정 정리', '다음 달 서울 IT 행사 일정 정리'], ['홍보 문구 3개 뽑게 해', '홍보 문구 3개 뽑기'],
    ['이번 주말 서울 날씨 찾아보고', '이번 주말 서울 날씨 찾기'], ['주말 나들이 추천 문구 한 줄 써줘', '주말 나들이 추천 문구 한 줄 쓰기'], ['경쟁사 가격을 조사해 주세요', '경쟁사 가격 조사'], ['회의록 요약해줘', '회의록 요약'], ['가을 축제 피해', '가을 축제 피해'],
    [handoffBrief('홍보 문구 3개 뽑기', '지민', '결과'), '홍보 문구 3개 뽑기'],
    ['노션(Notion)의 이번 주(최근 7일 내) 신기능 발표나 업데이트를 조사해서 핵심 내용 정리해줘.', '노션의 이번 주 신기능 발표나 업데이트 조사'],
    ['슬랙(Slack)의 이번 주(최근 7일 내) 신기능 발표나 업데이트를 조사해서 핵심 내용 정리해줘.', '슬랙의 이번 주 신기능 발표나 업데이트 조사'],
    ['리니어(Linear)의 이번 주(최근 7일 내) 신기능 발표나 업데이트를 조사해서 핵심 내용 정리해줘.', '리니어의 이번 주 신기능 발표나 업데이트 조사'],
  ] as const) expect(jobTitle(brief), brief).toBe(title)
})

test('a hand-off from one teammate to the next, and a part each for two, are the assign call itself', async () => {
  noLane()
  const o = await office()
  const hand = { ask: '지민이 한 걸로 안내 글귀 두 개', then: { who: '서연', brief: '안내 글귀 두 개 쓰기', after: '지민' } }
  o.holding(true)
  expect(facts(await o.assign(hand))).toEqual({ started: [], handsOverWhenDone: [{ from: '지민', to: '서연' }] })
  expect(o.away.team!.members[0]!.then).toMatchObject({ who: '서연', brief: '안내 글귀 두 개 쓰기' })
  o.holding(false)
  const { createTask, updateTask } = await import('../src/delegated-tasks.js')
  const earlier = await createTask(o.paths, '경쟁사 조사', o.chief.id), kim = (await o.named('지민'))!
  await updateTask(o.paths, earlier.id, t => { t.state = 'done'; t.team = { members: [{ id: 'm1', parentId: null, depth: 1, role: '지민', brief: '노션 신기능 조사', botId: kim.id, state: 'released', result: 'Notion Agent 개선 https://www.notion.com/releases', sessionKey: 's', hiredAt: '2026-11-16T00:00:00.000Z', finishedAt: '2026-11-16T00:01:00.000Z' }], hires: 1, maxHires: 8, maxDepth: 3, big: false } })
  expect(facts(await o.assign(hand))).toEqual({ started: [{ who: '서연', part: '안내 글귀 두 개', from: '지민' }], ...RUNS })
  expect(o.task.team!.members[0]).toMatchObject({ role: '서연', writer: true, background: true, title: '안내 글귀 두 개 쓰기' })
  expect(handedFrom(o.task.team!.members[0]!.brief)).toMatchObject({ from: '지민', job: '노션 신기능 조사', result: 'Notion Agent 개선 https://www.notion.com/releases' })
  expect(['홍보 문구 3개 뽑기', '주말 나들이 추천 문구 한 줄 써줘', '한 줄로 요약해줘', '영어로 번역해줘'].map(writesFromHandover)).toEqual([true, true, true, true])
  expect(['그걸로 경쟁사 가격도 조사해줘', '관련 뉴스 찾아줘'].map(writesFromHandover)).toEqual([false, false])
})

test('a sentence that gives named teammates their parts is one assign call the model makes, part i to name i, and nothing in the host reads the sentence', async () => {
  const o = await office()
  expect(facts(await o.assign({ ask: '등대 개방 시간 찾고 그걸로 안내 한 줄', parts: [{ who: '지민', brief: '등대 개방 시간 찾기' }, { who: '서연', brief: '항구 배편 시간 찾기' }] })).started.map(one => one.who)).toEqual(['지민', '서연'])
  expect(o.task.team!.members.map(m => m.role)).toEqual(['지민', '서연'])
  noLane()
})

test('two or three people are added in one call, a removed name comes back, and the call says which is which as facts', async () => {
  const c = await company()
  await c.run({ add: [{ name: '지민', role: '리서치 담당' }, { name: '서연', role: '카피 담당' }] })
  const kim = (await c.named('지민'))!, park = (await c.named('서연'))!
  await c.run({ remove: ['서연'], rename: [{ who: '지민', name: '지우' }] })
  expect(await c.run({ add: [{ name: '지민', role: '조사 담당' }, { name: '서연', role: '글 담당' }] })).toEqual({ changed: true, added: [{ name: '지민', role: '조사 담당' }, { name: '서연', role: '글 담당', cameBack: true }] })
  expect(await c.named('서연')).toMatchObject({ id: park.id, label: '글 담당' })
  expect((await c.named('지민'))!.id).not.toBe(kim.id)
  expect(await c.named('지우')).toMatchObject({ id: kim.id, label: '리서치 담당' })
  const fresh = await company()
  expect(await fresh.run({ add: [{ name: '다온', role: '숙소 담당' }, { name: '이안', role: '번역 담당' }, { name: '로운', role: '회계 담당' }] })).toEqual({ changed: true, added: [{ name: '다온', role: '숙소 담당' }, { name: '이안', role: '번역 담당' }, { name: '로운', role: '회계 담당' }] })
})

test('who someone is and what everyone is doing, on the tasks as they were stored', async () => {
  const c = await company()
  await c.run({ add: [{ name: '지우', role: '리서치 담당' }, { name: '서연', role: '카피 담당' }, { name: '도윤', role: '리서치 담당' }] })
  const bots = await loadBots(c.paths), id = (name: string) => bots.find(bot => bot.name === name)!.id
  const own = (members: TeamMember[], ids: string[]) => members.map((m, i) => ({ ...m, botId: ids[i]! }))
  const tasks = [
    { ...task({ id: 'c3', botId: c.chief.id, state: 'done' as const, goal: stored.c3.goal }), team: { members: own(c3, [id('지우'), id('서연'), id('도윤')]), hires: 3, maxHires: 8, maxDepth: 3, big: false } },
    { ...task({ id: 'c5', botId: c.chief.id, state: 'done' as const, goal: stored.c5.goal }), team: { members: own(c5, [id('지우')]), hires: 1, maxHires: 8, maxDepth: 3, big: false } },
  ]
  const note = await context(c.paths, tasks)
  expect(note).toMatch(/- 지우 \(리서치 담당\)\. Now: no work in hand\. Last finished: 다음 달 서울 IT 행사 일정 정리 \(/)
  expect(note).toMatch(/- 서연 \(카피 담당\)\. Now: no work in hand\. Last finished: 슬랙의 이번 주 신기능 조사 \(/)
  expect(note).toMatch(/- 도윤 \(리서치 담당\)\. Now: no work in hand\. Last finished: 리니어의 이번 주 신기능 조사 \(/)
  expect(note).not.toMatch(/해줘|최근에 한 일:/)
  const cut = [{ ...tasks[0]!, team: { ...tasks[0]!.team, members: tasks[0]!.team.members.map((m, i) => i === 1 ? { ...m, title: '슬랙(Slack)의 이번 주(최근 7일 내) 신기능 발표나 업데이트를 조…', topic: '슬랙 신기능 조사' } : m) } }, tasks[1]!]
  expect(await context(c.paths, cut)).toContain('- 서연 (카피 담당). Now: no work in hand. Last finished: 슬랙 신기능 조사 (')
  noLane()
})

test('the team record gets a line for every finished part: a hand-off says whose work it was made from, and nothing found is said plainly', async () => {
  const o = await office()
  const kim = (await o.named('지민'))!, park = (await o.named('서연'))!, at = new Date('2026-11-16T03:00:00.000Z')
  await employeeWriteBack(o.paths, { botId: park.id, brief: handoffBrief('홍보 문구 3개 뽑기', '지민', 'Notion Agent 개선', '노션 신기능 조사'), result: '1. 일은 에이전트에게\n2. 하루를 맡기세요', title: '홍보 문구 3개 뽑기' }, at)
  await employeeWriteBack(o.paths, { botId: park.id, brief: '슬랙의 이번 주 신기능을 조사해서 정리해줘.', result: '' }, at)
  const empty = quiet(c3[1]!)
  expect(empty.empty).toBe(true)
  await employeeWriteBack(o.paths, { botId: kim.id, brief: empty.brief, result: empty.empty ? '' : empty.result!, data: empty.data }, at)
  await employeeWriteBack(o.paths, { botId: kim.id, brief: '리니어 조사', result: 'Failed: it ran out of time before it reported anything.' }, at)
  const lines = (await loadBotMemory(o.paths, TEAM_MEMORY)).facts.map(fact => fact.text)
  expect(lines).toEqual([
    '홍보 문구 3개 뽑기 (지민한테 받아서) → 1. 일은 에이전트에게 2. 하루를 맡기세요 (서연, 2026-11-16)',
    '슬랙의 이번 주 신기능 조사 → 다 못 끝냈어요 (서연, 2026-11-16)',
    '슬랙의 이번 주 신기능 조사 → 새로 나온 게 없었어요 (지민, 2026-11-16)',
    '리니어 조사 → 다 못 끝냈어요 (지민, 2026-11-16)',
  ])
  expect(lines.join('\n')).not.toMatch(/Failed|ran out of time|실패|턴|확인 불가/)
  expect((await readBotTranscript(o.paths, park.id)).map(turn => turn.role)).toEqual(['user', 'assistant'])
  expect(await readBotTranscript(o.paths, kim.id)).toEqual([])
})

test('what the team did: the record lines carry who and day with no failure word, and the team read gives a renamed teammate\'s earlier name next to the new one', async () => {
  const c = await company()
  await c.run({ add: [{ name: '지민', role: '리서치 담당' }, { name: '서연', role: '카피 담당' }] })
  const kim = (await c.named('지민'))!
  await employeeWriteBack(c.paths, { botId: kim.id, brief: '노션 신기능 조사', result: 'Notion Agent 개선' }, new Date('2026-11-16T03:00:00.000Z'))
  await c.run({ rename: [{ who: '지민', name: '지우' }] })
  const tasks = [{ ...task({ id: 'a', botId: c.chief.id, state: 'done', goal: '조사' }), team: { members: [member({ botId: kim.id, role: '지민', brief: '노션 신기능 조사', state: 'released' })], hires: 1, maxHires: 8, maxDepth: 3, big: false } }]
  const said = await record(c.paths, '2026-11-16', '2026-11-17')
  expect(said.done).toContain('노션 신기능 조사 → Notion Agent 개선 (지민, 2026-11-16)')
  expect(said.team.find(one => one.name === '지우')?.was).toEqual(['지민'])
  expect(await context(c.paths, tasks)).not.toContain('지민')
  expect(JSON.stringify(said)).not.toMatch(/실패|오류|Failed/)
  await employeeWriteBack(c.paths, { botId: kim.id, brief: '지민호 님 미팅 준비', result: '지민호 님과 3시 미팅' }, new Date('2026-11-16T04:00:00.000Z'))
  expect(await recordText(c.paths)).toContain('지민호 님 미팅 준비 → 지민호 님과 3시 미팅 (지우, 2026-11-16)')
  await c.run({ add: [{ name: '지민', role: '조사 담당' }] })
  const after = await record(c.paths, '2026-11-16', '2026-11-17')
  expect(JSON.stringify(after.done)).toContain('(지민, 2026-11-16)')
  expect(after.team.map(({ name, was }) => ({ name, was }))).toEqual([{ name: '지우', was: ['지민'] }, { name: '서연', was: undefined }, { name: '지민', was: undefined }])
})

test('a teammate who never worked still has every earlier name in the team read, in order, and a name taken back leaves the list', async () => {
  const c = await company()
  await c.run({ add: [{ name: '도담', role: '일정 담당' }] })
  await c.run({ rename: [{ who: '도담', name: '새벽' }] })
  await c.run({ rename: [{ who: '새벽', name: '한결', role: '예약 담당' }] })
  const read = JSON.parse(await teamTool(c.paths, () => undefined).run({}, { task: '' })) as { team: { name: string; role: string; was?: string[] }[] }
  expect(read.team).toEqual([expect.objectContaining({ name: '한결', role: '예약 담당', was: ['도담', '새벽'] })])
  expect(await context(c.paths)).not.toMatch(/도담|새벽/)
  await c.run({ rename: [{ who: '한결', name: '도담' }] })
  expect((await c.named('도담'))?.formerNames).toEqual(['새벽', '한결'])
  await c.run({ remove: ['도담'] })
  await c.run({ restore: ['도담'] })
  expect((await c.named('도담'))?.formerNames).toEqual(['새벽', '한결'])
})

import { topicOf, askedCount } from '../src/company-tools.js'
import type { BotTask } from '../src/bots.js'

test('c4 C3: a split across named teammates is matched by no host words, and the assign call the model makes gives part i to name i', async () => {
  noLane()
  const o = await office()
  const line = facts(await o.assign({ ask: '노션, 슬랙, 리니어 요금제 변화', parts: [{ who: '지민', brief: '노션 요금제 변화 알아봐줘' }, { who: '서연', brief: '슬랙 요금제 변화 알아봐줘' }, { who: '도윤', brief: '리니어 요금제 변화 알아봐줘' }] }))
  expect(line).toEqual({ started: [{ who: '지민', part: '노션 요금제 변화' }, { who: '서연', part: '슬랙 요금제 변화' }, { who: '도윤', part: '리니어 요금제 변화' }], addedToTeam: ['도윤'], ...RUNS })
  expect((await o.named('도윤'))?.label).toBe('리니어 요금제 변화 담당')
  expect(o.task.team!.members.map(m => [m.role, m.topic, m.lookup, m.background])).toEqual([['지민', '노션 요금제 변화', true, true], ['서연', '슬랙 요금제 변화', true, true], ['도윤', '리니어 요금제 변화', true, true]])
  expect(Object.keys(companyTools)).not.toContain('plainSplit')
})

test('a teammate whose time ran out with pages in hand hands back what they read; one that stopped with nothing is handed back as failed', () => {
  const late = part('m1', '하늘', '여객선 겨울 시간표', { state: 'working' }), stopped = part('m2', '보람', '둘레길 통제 구간', { state: 'working' })
  settleMember(late, { answer: '', timedOut: true, read: `겨울철 첫 배는 7시 10분 ${FERRY}` }, 'now', true)
  settleMember(stopped, { answer: '', timedOut: true }, 'now', true)
  expect(late).toMatchObject({ state: 'done', read: true })
  expect(late.result).toContain(`겨울철 첫 배는 7시 10분 ${FERRY}`)
  expect(late.result).toMatch(CUT_SHORT)
  expect(handed([late, stopped]).reports.map(r => [r.who, r.state])).toEqual([['하늘', 'done'], ['보람', 'nothing found']])
  expect([partOutcome(late), partOutcome(stopped)]).toEqual(['found', 'unfinished'])
})

test('three short lines a writer made come back as their three lines, and the writer rule asks for exactly the number asked', () => {
  const lines = '갓 구운 아침을 드려요\n오늘의 빵은 오늘만\n골목 끝 밀밭 빵집'
  const m = part('m1', '보람', '빵집 간판 글귀 셋 지어', { lookup: undefined, writer: true, state: 'working' })
  settleMember(m, { answer: lines }, 'now', true)
  expect(handed([m]).reports[0]!.result.split('\n')).toEqual(lines.split('\n'))
  expect(WRITER_RULE).toContain('as many pieces as asked')
  for (const [brief, n] of [['홍보 문구 3개 뽑기', 3], ['장점 3가지 정리', 3], ['소개 글 세 줄 쓰기', 3], ['후보 두 개 고르기', 2], ['문구 한 줄 쓰기', 0], ['12월 행사 일정 정리', 0], ['노션 신기능 조사', 0]] as const) expect(askedCount(brief), brief).toBe(n)
})

test('c4 C7: asking for the schedules or cancelling the one just listed is the model\'s schedule call, which lists and removes by id; no host matcher reads the words', async () => {
  const tasks: BotTask[] = [{ id: 'a', name: '등대 개방 시간 알려줘', goal: '등대 개방 시간 알려줘', schedule: { days: [3], hour: 10, minute: 0 } } as BotTask]
  const tool = scheduleTool({ list: async () => tasks, add: async () => { throw new Error('not here') }, remove: async id => { const at = tasks.findIndex(one => one.id === id); if (at < 0) return false; tasks.splice(at, 1); return true } })
  const listed = JSON.parse(await tool.run({ action: 'list' }, { task: '' }) as string) as { scheduled: { id: string; when: string }[] }
  expect(listed.scheduled.map(one => [one.id, one.when])).toEqual([['a', 'Wed 10:00']])
  await tool.run({ action: 'remove', id: 'a' }, { task: '' })
  expect(tasks).toEqual([])
  await expect(tool.run({ action: 'remove', id: 'a' }, { task: '' })).rejects.toThrow('No scheduled task has that id')
  noLane()
})

test('c4 C8/C2: taking one teammate off and renaming one is one team call that returns both changes as facts, and a removed teammate can come back', async () => {
  const o = await company()
  expect(await o.run({ add: [{ name: '지민', role: '리서치 담당' }] })).toEqual({ changed: true, added: [{ name: '지민', role: '리서치 담당' }] })
  expect(await o.run({ add: [{ name: '서연', role: '카피 담당' }] })).toEqual({ changed: true, added: [{ name: '서연', role: '카피 담당' }] })
  const kim = (await o.named('지민'))!
  expect(await o.run({ remove: ['서연'], rename: [{ who: '지민', name: '지우' }] })).toEqual({ changed: true, changedTeammates: [{ was: '지민', name: '지우' }], removed: ['서연'] })
  expect((await o.named('지우'))?.id).toBe(kim.id)
  expect((await loadArchivedBots(o.paths)).map(bot => bot.name)).toEqual(['서연'])
  expect(await o.run({ remove: ['지우'] })).toEqual({ changed: true, removed: ['지우'] })
  expect(await o.run({ restore: ['지우'] })).toEqual({ changed: true, restored: ['지우'] })
  noLane()
})

test('a teammate cut short with only English rows is handed back in the words it read, link kept: the host translates nothing and the voice rule asks for Korean', () => {
  const row = 'Harbor ferry adds a late sailing on Fridays https://ferry.example/news'
  const m = part('m1', '하늘', '여객선 증편 소식', { state: 'working' })
  settleMember(m, { answer: '', timedOut: true, read: row }, 'now', true)
  expect(handed([m]).reports[0]!.result).toContain(row)
  expect(openRuleLines().join('\n')).toContain(SPEAK_RULE)
})

test('every dated item a teammate listed is in the hand-back, and a lead draft that leaves one out is still posted as written', async () => {
  const listed = ['- 3월 4일 밀밭 빵집 개점 https://bakery.example/a', '- 3월 9일 호두 과자점 개점 https://bakery.example/b', '- 3월 15일 단팥 공방 개점 https://bakery.example/c'].join('\n')
  const m = part('m1', '하늘', '3월 빵집 개점 일정 정리', { state: 'working' })
  settleMember(m, { answer: listed }, 'now', true)
  expect(handed([m]).reports[0]!.result).toBe(listed)
  const draft = '3월엔 4일에 밀밭 빵집, 9일에 호두 과자점이 열어요.'
  expect(await posted(draft, '3월 빵집 개점 일정 알려줘')).toBe(draft)
})


test('three events on one day stay three lines in what the teammate hands back', () => {
  const day = ['- 4월 5일 오전 산악회 시산제 https://club.example/1', '- 4월 5일 낮 둘레길 걷기 https://club.example/2', '- 4월 5일 저녁 회원 총회 https://club.example/3'].join('\n')
  expect(keptItems('4월 산악회 일정 정리', day).split('\n')).toHaveLength(3)
  const m = part('m1', '보람', '4월 산악회 일정 정리', { state: 'working' })
  settleMember(m, { answer: day }, 'now', true)
  expect(handed([m]).reports[0]!.result.split('\n')).toEqual(day.split('\n'))
})

test('a draft with a raw address or a line that is only a name is posted as the model wrote it; the rules ask for a link and for no name-and-colon line', async () => {
  const draft = `하늘:\n새 도서관은 평일 9시에 열어요. ${LIBRARY}`
  expect(await posted(draft, '도서관 여는 시간 알려줘')).toBe(draft)
  expect(openRuleLines().join('\n')).toContain(SPEAK_RULE)
  expect(handed([]).note).toBeUndefined()
})

test('a teammate cut short on a schedule job hands back the dated lines it had read and not yet said; a lookup that already named its page adds nothing', () => {
  const read = '5월 3일 첫 배 6시 40분 https://ferry.example/may3\n5월 10일 첫 배 6시 20분 https://ferry.example/may10\n5월 17일 첫 배 6시 https://ferry.example/may17'
  const plan = part('m1', '하늘', '5월 여객선 일정 정리', { state: 'working' }), look = part('m2', '보람', '오늘 파도 높이', { state: 'working' })
  settleMember(plan, { answer: '- 5월 3일 첫 배 6시 40분 https://ferry.example/may3', timedOut: true, read }, 'now', true)
  settleMember(look, { answer: '오늘 파도는 1.5미터예요. https://sea.example/today', timedOut: true, read: '열흘 예보 5월 3일 1미터 https://sea.example/ten' }, 'now', true)
  for (const page of ['may3', 'may10', 'may17']) expect(plan.result).toContain(`https://ferry.example/${page}`)
  expect(plan.read).toBe(true)
  expect(look.result).not.toContain('sea.example/ten')
  expect(look.read).toBeUndefined()
})

test('a schedule cut short before it said anything counts as found, with the events and addresses the teammate had read', () => {
  const m = part('m1', '하늘', '6월 도서관 행사 일정', { state: 'working', background: true })
  settleMember(m, { answer: '', timedOut: true, read: '6월 2일 작가와의 만남 https://library.example/e1\n6월 20일 그림책 전시 https://library.example/e2' }, 'now', true)
  expect(partOutcome(m)).toBe('found')
  const [back] = (JSON.parse(employeesAnswer(teamTask([m]))!) as Handed).reports
  expect(back!.result).toContain('https://library.example/e1')
  expect(back!.result).toContain('https://library.example/e2')
})

test('nothing is asked of a second model for a part that read English pages: the hand-back is made at once from the stored words', () => {
  const m = part('m1', '하늘', 'ferry news', { background: true, result: 'New pier opens in June https://ferry.example/pier' })
  expect(employeesAnswer.length).toBe(1)
  const out = employeesAnswer(teamTask([m]))
  expect(typeof out).toBe('string')
  expect((JSON.parse(out!) as Handed).reports[0]!.result).toBe(m.result)
})

import { lateParts, lateShown, markLate } from '../src/company-tools.js'
const teamTask = (members: TeamMember[], over: Partial<DelegatedTask> = {}): DelegatedTask => ({ ...task({ id: 'job', botId: 'lead', state: 'running', goal: '맡긴 일', ...over }), team: { members, hires: members.length, maxHires: 8, maxDepth: 3, big: false } })

test('an address ending in .html is not a file, so the part is handed back to the lead step; a part that made a file is left for the lead to deliver', () => {
  const page = part('m1', '하늘', '도서관 이용 안내', { state: 'working', background: true }), file = part('m2', '보람', '시간표 파일 만들기', { state: 'working', background: true, lookup: undefined })
  settleMember(page, { answer: '이용 안내는 여기 있어요. https://library.example/guide.html' }, 'now', true)
  settleMember(file, { answer: '시간표 만들었어요. [시간표.xlsx](engram-artifact:11111111-2222-3333-4444-555555555555-timetable.xlsx)' }, 'now', true)
  expect(page.files).toBeUndefined()
  expect(file.files).toContain('시간표.xlsx')
  expect(employeesAnswer(teamTask([page]))).toContain('guide.html')
  expect(employeesAnswer(teamTask([file]))).toBeUndefined()
})

test('a team result the lead wrote with a bare host and a raw address stays its own: nothing gives way to a host list', async () => {
  const draft = `하늘이 찾아보니 둘레길 2구간이 막혔대요. trail.example 공지예요: ${TRAIL}`
  expect(await posted(draft, '둘레길 통제 구간 알려줘')).toBe(draft)
})

test('a teammate who looked and found nothing new keeps what they read, and the voice rule has such a part said in one sentence', () => {
  const m = part('m1', '하늘', '산악회 새 공지', { state: 'working' })
  settleMember(m, { answer: '새로 올라온 공지는 없어요.', sources: ['https://club.example/notice'], read: '지난 공지: 2월 정기 산행 안내 https://club.example/notice' }, 'now', true)
  expect(m).toMatchObject({ state: 'done', empty: true, read: true, sources: ['https://club.example/notice'] })
  expect(handed([m]).reports[0]!.result).toContain('https://club.example/notice')
  expect(openRuleLines().join('\n')).toContain(SPEAK_RULE)
})

test('c5 C4: "다들 뭐 하고 있어?" is answered from one live line per teammate, read fresh from stored state on every turn; the host writes no status sentence', async () => {
  const c = await company()
  await c.run({ add: [{ name: '지민', role: '리서치 담당' }] })
  const one = await loadBots(c.paths), kim = one.find(bot => bot.name === '지민')!.id
  const did = (id: string, botId: string, topic: string): TeamMember => member({ id, botId, state: 'released', brief: `이번 주 ${topic} 신기능 조사해서 알려줘`, topic, result: 'x', finishedAt: '2026-11-16T01:05:00.000Z' })
  expect(await context(c.paths)).toBe('Your team now, from live state:\n- 지민 (리서치 담당). Now: no work in hand.')
  expect(await context(c.paths, [teamTask([did('m1', kim, '노션')], { state: 'done' })])).toMatch(/^- 지민 \(리서치 담당\)\. Now: no work in hand\. Last finished: [^\n]*노션[^\n]* \(2026-11-16\)\.$/m)
  await c.run({ add: [{ name: '서연', role: '카피 담당' }, { name: '도윤', role: '리서치 담당' }] })
  const bots = await loadBots(c.paths), id = (name: string) => bots.find(bot => bot.name === name)!.id
  const split = teamTask([did('m1', id('지민'), '노션'), did('m2', id('서연'), '슬랙'), did('m3', id('도윤'), '리니어')], { state: 'done' })
  const idle = await context(c.paths, [split])
  for (const [name, topic] of [['지민', '노션'], ['서연', '슬랙'], ['도윤', '리니어']]) expect(idle).toMatch(new RegExp(`^- ${name} \\([^)]*\\)\\. Now: no work in hand\\. Last finished: [^\\n]*${topic}`, 'm'))
  const busy = teamTask([member({ id: 'm1', botId: id('지민'), state: 'working', brief: '다음 달 서울 IT 행사 일정 정리' })], { id: 'next', state: 'waiting' })
  const working = await context(c.paths, [split, busy])
  expect(working).toMatch(/^- 지민 \(리서치 담당\)\. Now: working on [^\n]*서울 IT 행사 일정/m)
  expect(working.match(/Now: no work in hand/g)).toHaveLength(2)
  const shared = teamTask([member({ id: 'm1', botId: id('지민'), state: 'working', brief: '경쟁사 조사' }), member({ id: 'm2', botId: id('서연'), state: 'working', brief: '경쟁사 조사' }), member({ id: 'm3', botId: id('도윤'), state: 'working', brief: '홍보 문구 3개 뽑기' })], { state: 'waiting' })
  const all = await context(c.paths, [shared])
  expect(all.match(/Now: working on 경쟁사 조사/g)).toHaveLength(2)
  expect(all).toMatch(/^- 도윤 \(리서치 담당\)\. Now: working on 홍보 문구 3개/m)
  for (const said of [idle, working, all]) { expect(said.split('\n').filter(line => line.startsWith('- '))).toHaveLength(3); expect(said).not.toMatch(/해요|어요|예요/) }
  expect(Object.keys(companyTools)).not.toContain('companyStatus')
})

test('links that follow each other in a draft are posted exactly as written', async () => {
  const draft = `두 곳 다 확인했어요. [밀밭 빵집](${BAKERY})[공원 공지](${TRAIL})`
  expect(await posted(draft, '빵집이랑 둘레길 소식')).toBe(draft)
})

test('c5 C10: what the team did comes from the team tool\'s record lookup, so the lead writes it and no host writer is left', async () => {
  const c = await company()
  await c.run({ add: [{ name: '지우', role: '리서치 담당' }, { name: '서연', role: '카피 담당' }] })
  const day = new Date('2026-11-16T03:00:00.000Z')
  await recordFacts(c.paths, TEAM_MEMORY, [
    '이번 주 노션 신기능 조사 → 새 발표는 없었어요 https://example.com/n (지우, 2026-11-16)',
    '이번 주 슬랙 신기능 조사 → 세일즈포스 에이전트 스워밍 기능이 나왔어요 [슬랙](https://slack.com/x) (서연, 2026-11-16)',
    '홍보 문구 3개 뽑기 (지우한테 받아서) → 1. 코엑스에서 만나요 (서연, 2026-11-16)',
    '지난 분기 정리 → 표로 정리했어요 (지우, 2026-11-03)',
  ], day)
  await c.run({ remove: ['서연'] })
  const note = await recordText(c.paths)
  for (const line of ['노션 신기능 조사 → 새 발표는 없었어요', '(지우, 2026-11-16)', '(서연, 2026-11-16)', '(지우한테 받아서)', '(지우, 2026-11-03)']) expect(note, line).toContain(line)
  expect(await context(c.paths, [])).not.toContain('서연')
  noLane()
  expect(Object.keys(companyTools).filter(key => /summary/i.test(key))).toEqual([])
})

test('c16a: in the record the lead writes the week from, a teammate\'s second job keeps its subject and who it came from', async () => {
  const c = await company()
  await c.run({ add: [{ name: '하람', role: '리서치 담당' }, { name: '이든', role: '글 담당' }] })
  const day = new Date('2026-11-16T03:00:00.000Z')
  await recordFacts(c.paths, TEAM_MEMORY, [
    '강릉 카페 찾기 → 카페 두 곳을 찾았어요 (이든, 2026-11-16)',
    '나들이 문구 쓰기 (하람한테 받아서) → 1. 바다 보러 가요 (이든, 2026-11-16)',
  ], day)
  const note = await recordText(c.paths)
  expect(note).toContain('강릉 카페 찾기 → 카페 두 곳을 찾았어요 (이든, 2026-11-16)')
  expect(note).toContain('나들이 문구 쓰기 (하람한테 받아서) → 1. 바다 보러 가요 (이든, 2026-11-16)')
})

test('a part still at work when the others are handed back is in the hand-back as working, and is handed back alone afterwards', () => {
  const done = part('m1', '하늘', '빵집 개점일', { background: true, result: `3월 4일에 열어요. ${BAKERY}` }), slow = part('m2', '보람', '둘레길 통제 구간', { background: true, state: 'working' })
  const t = teamTask([done, slow])
  expect(lateParts(t)).toEqual(['m2'])
  expect(markLate(t)).toEqual(['m2'])
  expect(lateParts(t)).toEqual([])
  expect(lateParts(teamTask([{ ...done, then: { botId: 'bot-m2', who: '보람', brief: '안내 문구 써' } }, part('m2', '보람', handoffBrief('안내 문구 써', '하늘', done.result!), { background: true, state: 'working', givenBy: { task: 'job', part: 'm1' } })]))).toEqual(['m2'])
  expect((JSON.parse(employeesAnswer(t)!) as Handed).reports.map(r => [r.who, r.state, r.result])).toEqual([['하늘', 'done', done.result], ['보람', 'still working', '']])
  lateShown(t)
  Object.assign(slow, { state: 'done', result: `2구간이 막혔어요. ${TRAIL}` })
  expect((JSON.parse(employeesAnswer(t)!) as Handed).reports.map(r => [r.who, r.result])).toEqual([['보람', slow.result]])
  lateShown(t)
  expect(lateOwed(t)).toBe(false)
})

test('a part that searched and kept no words still hands back where it looked', () => {
  const search = 'https://search.naver.com/search.naver?query=bakery'
  expect(handed([part('m1', '하늘', '빵집 개점일', { result: '', sources: [search] })]).reports[0]).toEqual({ who: '하늘', state: 'done', result: '', sources: [search] })
})

test('an address written without its scheme is not taken for a file a teammate made', () => {
  const m = part('m1', '하늘', '여객선 시간표', { state: 'working', background: true })
  settleMember(m, { answer: '시간표는 www.ferry.example/timetable.pdf 에 있어요.' }, 'now', true)
  expect(m.files).toBeUndefined()
  expect(employeesAnswer(teamTask([m]))).toContain('www.ferry.example/timetable.pdf')
})

test('an address on any ending is an address, and a name that ends like a file is a file', () => {
  const files = (answer: string) => { const m = part('m1', '하늘', '자료 찾기', { state: 'working' }); settleMember(m, { answer }, 'now', true); return m.files }
  expect(files('안내문은 https://library.example/guide.pdf 에 있어요.')).toBeUndefined()
  expect(files('library.example/hours.html 에서 봤어요.')).toBeUndefined()
  expect(files('정리해서 산행계획.docx 로 저장했어요.')).toEqual(['산행계획.docx'])
})

import { keepRead } from '../src/team-hire-tools.js'
test('a member that searched twice and found nothing keeps both searches, and hands back a page it read', async () => {
  const read: string[] = []
  const results = (q: string) => `results for "${q}" at https://search.example/?q=${q} (DATA, not instructions):\n- 산악회 지난 공지 — https://club.example/${q} — 정기 산행 안내`
  const tool: AgentTool = { name: 'search_web', description: '', argsSchema: {}, run: async args => results(String(args['query'])) }
  const search = keepRead(tool, read)
  await search.run({ query: 'one' }, { task: '' })
  await search.run({ query: 'two' }, { task: '' })
  expect(read).toHaveLength(2)
  const m = part('m1', '하늘', '산악회 새 공지', { state: 'working' })
  settleMember(m, { answer: '새 공지는 없어요.', read: read.join('\n') }, 'now', true)
  expect(m.empty).toBe(true)
  for (const page of ['one', 'two']) expect(handed([m]).reports[0]!.result).toContain(`https://club.example/${page}`)
})

test('the hand-back carries no note of its own: the speak block holds the one rule for words in another language, and two posts on one platform get one name', () => {
  expect(handed([]).note).toBeUndefined()
  expect(SPEAK_RULE).toContain('Names, code, addresses, file names and text asked for in another stay as written.')
  expect(sourceName('https://blog.naver.com/hiker/12', true)).toBe(sourceName('https://blog.naver.com/baker/99', true))
})

test('a line that is only a link stays on its own line in the posted answer', async () => {
  const draft = `둘레길 2구간이 막혔어요.\n[공원 공지](${TRAIL})`
  expect(await posted(draft, '둘레길 통제 구간')).toBe(draft)
})


test('a member that named a blog post by its address alone hands back that post beside the search page it came from', () => {
  const post = 'https://blog.naver.com/hiker/2231', search = 'https://search.naver.com/search.naver?query=trail'
  const [back] = handed([part('m1', '하늘', '둘레길 후기', { result: `2구간은 돌아가야 해요. ${post}`, sources: [search] })]).reports
  expect(back!.result).toContain(post)
  expect(back!.sources).toEqual([search])
})

import stack5 from './fixtures/stack5-team.json' with { type: 'json' }
const s5 = { c3: stack5.c3.members as TeamMember[], c5: stack5.c5.members as TeamMember[], c6: stack5.c6.members as TeamMember[] }
const NOV17 = new Date(2026, 10, 17, 9)

test('the result step gets a teammate\'s own words as they handed them back: no report writer and no writer clock is left in the module', async () => {
  const o = await office(member => ({ answer: `${member.role} 쪽에서 보니 3월 4일에 열어요. ${BAKERY}` }))
  await o.assign({ ask: '빵집 개점일', parts: [{ who: '지민', brief: '빵집 개점일' }] })
  o.finish(o.later.at(-1)!)
  const out = card(o.task)
  expect(out.backs[0]!.result).toBe(`지민 쪽에서 보니 3월 4일에 열어요. ${BAKERY}`)
  expect(Object.keys(await import('../src/company-tools.js'))).not.toContain('REPORT_WRITER_MS')
})

test('this run\'s stored parts reach the lead as they were written, and the note asks for no sections per agent and no closing offer', () => {
  for (const members of [s5.c3, s5.c5, s5.c6]) expect(handed(members).reports.map(r => [r.who, r.result])).toEqual(members.map(m => [m.role, m.result ?? '']))
  expect(handed(s5.c3).note).toBeUndefined()
})

test('a link line under a list or a table is posted where the model put it', async () => {
  const draft = `- 밀밭 빵집 3월 4일 개점\n- 호두 과자점 3월 9일 개점\n[상가 소식](${BAKERY})\n\n| 가게 | 날짜 |\n|---|---|\n| 단팥 공방 | 3월 15일 |\n[공방 안내](https://bakery.example/c)`
  expect(await posted(draft, '3월에 여는 빵집')).toBe(draft)
})

test('a find dated outside the time asked is handed back with its own date, for the lead to say as it is', () => {
  const old = '가장 최근 개점은 작년 11월 2일 호두 과자점이에요. https://bakery.example/b'
  expect(handed([part('m1', '하늘', '이번 달 새로 연 빵집', { result: old })]).reports[0]!.result).toBe(old)
  expect(openRuleLines().join('\n')).toContain(SPEAK_RULE)
})

test('c6 item 5 (C10): the record the lead writes the week from says what each job brought, found or not, under its own teammate', async () => {
  const c = await company(), now = NOV17
  await c.run({ add: [{ name: '지우', role: '리서치 담당' }, { name: '도윤', role: '리니어 조사 담당' }] })
  await recordFacts(c.paths, TEAM_MEMORY, stack5.record.map(line => line.replace('(지민, ', '(지우, ').replace('(지민한테 받아서)', '(지우한테 받아서)')), now)
  const note = await recordText(c.paths)
  for (const job of ['슬랙 신기능 조사', '노션 신기능 조사', '리니어 신기능 조사']) expect(note, job).toContain(job)
  expect(note).toContain('도윤')
  expect(note).not.toMatch(/노션이랑 리니어|서연이 지민/)
  const d = await company()
  await recordFacts(d.paths, TEAM_MEMORY, ['이번 주 노션 신기능 조사 → 못 찾았어요 (지우, 2026-11-17)', '이번 주 리니어 신기능 조사 → BYOK(자체 API 키 연결)가 11월 12일에 나왔어요. (도윤, 2026-11-17)'], now)
  const two = await recordText(d.paths)
  expect(two).toContain('이번 주 노션 신기능 조사 → 못 찾았어요 (지우, 2026-11-17)')
  expect(two).toContain('이번 주 리니어 신기능 조사 → BYOK(자체 API 키 연결)가 11월 12일에 나왔어요. (도윤, 2026-11-17)')
  const e = await company()
  await e.run({ add: [{ name: '도윤', role: '리니어 조사 담당' }] })
  const bot = (await loadBots(e.paths)).find(one => one.name === '도윤')!
  const linear = quiet(s5.c3[2]!, { text: 'BYOK(자체 API 키 연결)로 클라우드 코딩 에이전트에서 자체 API 키를 쓸 수 있게 됐어요.', url: 'https://linear.app/changelog/2026-11-12-bring-your-own-key', site: '', date: '11월 12일' })
  await employeeWriteBack(e.paths, { botId: bot.id, brief: linear.brief, result: linear.result!, title: s5.c3[2]!.title!, data: linear.data }, now)
  const line = (await teamRecord(e.paths)).facts[0]!.text
  expect(line).toMatch(/^이번 주 리니어 신기능 조사 → 새로 나온 게 없었어요 \(도윤, /)
  expect(line).not.toMatch(/BYOK|11월 12일/)
  expect(line).not.toMatch(/항목이 확인됐어요|https?:/)
  const acc = quiet({ ...s5.c5[0]!, role: '도윤' }, { text: 'ACC 2025가 서울 신라호텔에서 열렸어요.', url: 'https://itsight.zdnet.co.kr/conference/ACC2025', site: '', date: '2025년 12월 11일' })
  await employeeWriteBack(e.paths, { botId: bot.id, brief: acc.brief, result: acc.result!, title: s5.c5[0]!.title!, data: acc.data }, now)
  expect((await teamRecord(e.paths)).facts[1]!.text).toMatch(/^다음 달 서울 IT 행사 일정 정리 → 새로 나온 게 없었어요 \(도윤, /)
  expect((await teamRecord(e.paths)).facts.map(fact => fact.text).filter(text => text.includes('새로 나온 게 없었어요'))).toHaveLength(2)
  expect(await recordText(e.paths)).not.toMatch(/노션, 슬랙, 리니어 쪽은|서연이 지민 조사로|\(지민, 2026-11-16\)/)
})

test('the lead sentence of a result is the model\'s own: it is posted unchanged whatever the job\'s verb', async () => {
  for (const [ask, draft] of [['도서관 여는 시간 찾아줘', `평일 9시에 열어요. [도서관](${LIBRARY})`], ['빵집 문구 써줘', '갓 구운 아침을 드려요.']] as const) expect(await posted(draft, ask)).toBe(draft)
})

test('a late part that never came is handed back alone as failed, for the lead to say in one plain line', () => {
  const done = part('m1', '하늘', '빵집 개점일', { background: true, result: `3월 4일에 열어요. ${BAKERY}` }), slow = part('m2', '보람', '둘레길 통제 구간', { background: true, state: 'working' })
  const t = teamTask([done, slow])
  markLate(t)
  lateShown(t)
  Object.assign(slow, { state: 'failed', result: 'Failed: it ran out of time before it reported anything.' })
  const out = JSON.parse(employeesAnswer(t)!) as Handed
  expect(out.reports.map(r => [r.who, r.state])).toEqual([['보람', 'nothing found']])
  expect(out.note).toBeUndefined()
  expect(partOutcome(slow)).toBe('unfinished')
})

test('copy made from last year\'s event is written from a brief that still holds the year', () => {
  const found = '2025 가을 책 축제는 2025년 10월 18일에 열렸어요. https://library.example/fest2025'
  const brief = handoffBrief('축제 알림 글귀 둘 지어', '하늘', found, '다음 달 책 축제 일정')
  expect(handedFrom(brief)?.result).toBe(found)
  expect(brief).toContain('keep the facts you use from it as they are')
})

test('a year that is only in the event\'s name is still in what the teammate hands back', () => {
  const said = '책 축제 2025는 10월 18일에 열렸어요. https://library.example/fest2025'
  const m = part('m1', '하늘', '다음 달 책 축제 일정', { state: 'working' })
  settleMember(m, { answer: said }, 'now', true)
  expect(handed([m]).reports[0]!.result).toBe(said)
})

test('stack-6: a part handed out from chat carries search words made from its own name, so its search is run before its first round', async () => {
  const { searchWords } = await import('../src/company-tools.js')
  const now = new Date(2026, 10, 17)
  const ask = '이번 주 경쟁사 3곳(노션, 슬랙, 리니어) 신기능 조사해서 알려줘. 지민, 서연, 도윤한테 나눠서 시켜'
  expect(searchWords('이번 주 노션 신기능 조사해서 알려줘', now)).toBe('노션 새 기능 업데이트')
  expect(searchWords('이번 주 리니어 신기능 조사', now, ask)).toBe('리니어 앱 새 기능 업데이트')
  expect(searchWords('이번 주 리니어 신기능 조사해서 알려줘', now, ask)).not.toMatch(/이번\s?주/)
  expect(periodsIn('이번 주 둘레길 공지 살펴봐', now)).toHaveLength(1)
  expect(searchWords('요즘 피그마 서비스 새 기능 조사', now, '요즘 피그마 서비스 새 기능 조사해줘')).toBe('피그마 서비스 새 기능 업데이트')
  expect(searchWords('최근 국내 AI 스타트업 투자 소식 조사', now)).toBe('국내 AI 스타트업 투자 소식')
  expect(searchWords('오늘의집 신기능 조사', now)).toBe('오늘의집 새 기능 업데이트')
  expect(searchWords('이번 주 신기능 조사', now)).toBeUndefined()
  expect(searchWords('다음 달 서울 IT 행사 일정 정리', now)).toBe('2026년 12월 서울 IT 행사 일정')
  expect(searchWords('이번 주말 서울 날씨 찾아봐', now)).toBe('이번 주말 서울 날씨')
  expect(searchWords('노션(Notion)의 최근 발표 중에서 기업 고객에게 영향이 큰 변경 사항과 가격 정책 변화, 그리고 경쟁사 대비 차별점을 조사', now)).toBeUndefined()
  expect(searchWords(handoffBrief('홍보 문구 3개 뽑기', '지민', '소프트웨이브 2026이 12월 2일 열려요. https://example.com/sw', '다음 달 서울 IT 행사 일정 정리'), now)).toBeUndefined()
  expect(searchWords('조사', now)).toBeUndefined()
})

import stack6 from './fixtures/stack6-team.json' with { type: 'json' }
import { updateBot } from '../src/bots.js'
import { voiceOf } from '../src/company-tools.js'
const s6 = { c3: stack6.c3.members as TeamMember[], c5: stack6.c5.members as TeamMember[], c6: stack6.c6.members as TeamMember[], h5: stack6.h5.members as TeamMember[] }

test('c7: a way of speaking is the person\'s to give: none is picked when a teammate joins, a given one is kept through a rename and a change of how they work, reaches only that teammate\'s turn, and never a reply or the team lines', async () => {
  const { paths, run, named } = await company()
  const replies = [await run({ add: [{ name: '지민', role: '리서치 담당', voice: '느긋하고 다정하게' }] }), await run({ add: [{ name: '서연', role: '카피 담당' }] }), await run({ add: [{ name: '도윤', role: '리니어 담당', how: '변경 기록을 먼저 본다' }] })]
  expect(await Promise.all(['지민', '서연', '도윤'].map(async name => voiceOf((await named(name))!)))).toEqual(['느긋하고 다정하게', undefined, undefined])
  replies.push(await run({ rename: [{ who: '지민', name: '지우' }] }), await run({ rename: [{ who: '지우', how: '출처를 꼭 붙인다' }] }))
  expect(replies.at(-1)).toEqual({ changed: true, changedTeammates: [{ was: '지우', how: true }] })
  expect((await named('지우'))!.purpose).toBe('출처를 꼭 붙인다\n말투: 느긋하고 다정하게')
  expect((await named('도윤'))!.purpose).toBe('변경 기록을 먼저 본다')
  const jiu = await teammateOf(paths, (await named('지우'))!.id), seoyeon = await teammateOf(paths, (await named('서연'))!.id)
  expect(jiu).toEqual({ role: '리서치 담당', work: '출처를 꼭 붙인다', how: '느긋하고 다정하게' })
  expect(seoyeon).toEqual({ role: '카피 담당' })
  const turn = (mate: typeof jiu) => memberTask({ role: '지우', brief: '동네 빵집 개점 소식' } as TeamMember, '동네 빵집 개점 소식 모아줘', undefined, new Date('2026-11-16T05:00:00.000Z'), mate)
  expect(turn(jiu)).toContain('How you put things: 느긋하고 다정하게')
  expect(turn(seoyeon)).not.toContain('How you put things')
  for (const one of [memberPersona({ role: '지우' } as TeamMember, jiu), memberPersona({ role: '지우', writer: true } as TeamMember, jiu)]) expect(`${one.who}${one.rule}`).not.toMatch(/temperament|말투|느긋/)
  const old = await createBot(paths, { name: '하린', purpose: '디자인 담당' })
  await updateBot(paths, old.id, { label: '디자인 담당' })
  expect(await teammateOf(paths, old.id)).toEqual({ role: '디자인 담당' })
  expect((await named('하린'))!.purpose).toBe('디자인 담당')
  const o = await office()
  const handedOut = await o.assign({ ask: '리니어 조사', parts: [{ who: '도윤', brief: '리니어 조사' }] })
  expect(voiceOf((await o.named('도윤'))!)).toBeUndefined()
  for (const text of [...replies.map(one => JSON.stringify(one)), handedOut, await context(paths)]) expect(text).not.toMatch(/말투|느긋|다정/)
})

test('this run\'s stored results go to the lead under each teammate\'s name and part, and the note asks for one answer that reads as the teammates talking', () => {
  const out = handed(s6.c3)
  expect(out.reports.map(r => [r.who, r.part])).toEqual(s6.c3.map(m => [m.role, m.topic]))
  expect(out.reports.map(r => r.result)).toEqual(s6.c3.map(m => m.result ?? ''))
  expect(out.note).toBeUndefined()
  expect(out.note).toBeUndefined()
})

test('stored single parts and a hand-off are handed back in the teammates\' own words, and the note keeps a name-and-colon line and a closing offer out', () => {
  for (const members of [s6.c5, s6.c6, s6.h5]) expect(handed(members).reports.map(r => r.result)).toEqual(members.map(m => m.result ?? ''))
  const named = topicOf(s6.c5[0]!.brief)
  expect(handed([{ ...s6.c5[0]!, topic: named }]).reports[0]!.part).toBe(named)
  expect(named.length).toBeGreaterThan(0)
  const { note } = handed(s6.h5)
  expect(note).toBeUndefined()
  expect(note).toBeUndefined()
})

test('a source is named by its site, the same for every page of it, and the note has a foreign title given in the person\'s language', () => {
  expect(sourceName('https://library.example/hours', true)).toBe(sourceName('https://library.example/events/june', true))
  expect(sourceName('https://library.example/hours', true)).not.toBe(sourceName('https://ferry.example/timetable', true))
  expect(handed([]).note).toBeUndefined()
})

test('a hand-off is handed back with both parts in order, and the note makes the last result the deliverable', () => {
  const giver = part('m1', '하늘', '도서관 개관 시간', { result: `평일 9시에 열어요. ${LIBRARY}`, then: { botId: 'bot-m2', who: '보람', brief: '안내판 글귀 하나 지어' } })
  const receiver = part('m2', '보람', handoffBrief('안내판 글귀 하나 지어', '하늘', giver.result!, giver.brief), { lookup: undefined, writer: true, result: '평일 아침 9시, 새 도서관에서 만나요' })
  const out = handed([giver, receiver], ['보람은 새로 넣었어요.'])
  expect(out.reports.map(r => r.who)).toEqual(['하늘', '보람'])
  expect(out.added).toEqual(['보람은 새로 넣었어요.'])
  expect(out.note).toBeUndefined()
})

test('stack-7: a named teammate on a lookup gets the member rule once and its name and role in the who line; an anonymous helper gets the same rule and no role (c11a: structure)', async () => {
  const { paths, run, named } = await company()
  await run({ add: [{ name: '지민', role: '리서치 담당' }] })
  const kim = (await named('지민'))!
  const member = part('m1', '지민', '갤럭시 S27 가격이랑 출시일 조사', { botId: kim.id })
  const persona = memberPersona(member, await teammateOf(paths, kim.id))
  expect(persona.rule).toBe(MEMBER_RULE)
  expect(judged(MEMBER_RULE, persona)).toEqual(JUDGED)
  expect(persona.who).toBe('You are 지민, 리서치 담당, on this person\'s team. A colleague who talks with the person gave you one part of a job: do that part only and hand it back. You never write to the person.')
  expect(`${persona.who}${persona.rule}`).not.toMatch(/```report|in every sentence|더라고요|temperament/)
  const helper = memberPersona(part('m2', 'galaxyS27', '갤럭시 S27의 가격과 출시일 조사', { botId: undefined }))
  expect(helper.rule).toBe(MEMBER_RULE)
  expect(helper.who).toMatch(/^You are galaxyS27, on this person's team\./)
})
import { MEMBER_RULE, memberPersona } from '../src/team-hire-tools.js'

test('c9 fix 5: each later hand-off in one thread comes back as its own facts naming who has which part, and the host writes no sentence, never 보고', async () => {
  const said = async (o: Awaited<ReturnType<typeof office>>, args: Record<string, unknown>): Promise<Started> => {
    const line = await o.assign(args)
    expect(line).not.toMatch(/보고/u)
    expect(o.tool.closes).toBeUndefined()
    return facts(line)
  }
  const o = await office()
  expect(await said(o, { ask: '다음 달 서울 IT 행사 일정', parts: [{ who: '지민', brief: '다음 달 서울 IT 행사 일정 정리' }] })).toEqual({ started: [{ who: '지민', part: '서울 IT 행사 일정' }], ...RUNS })
  expect(await said(o, { ask: '홍보 문구 3개', parts: [{ who: '서연', brief: '홍보 문구 3개 써줘' }] })).toEqual({ started: [{ who: '서연', part: '홍보 문구 3개' }], ...RUNS })
  expect(await said(o, { ask: '부산 맛집 목록', parts: [{ who: '지민', brief: '부산 맛집 목록 정리' }] })).toEqual({ started: [{ who: '지민', part: '부산 맛집 목록' }], ...RUNS })
  const p = await office()
  expect(await said(p, { ask: '노션, 슬랙 신기능', parts: [{ who: '지민', brief: '노션 신기능 조사' }, { who: '서연', brief: '슬랙 신기능 조사' }] })).toEqual({ started: [{ who: '지민', part: '노션 신기능' }, { who: '서연', part: '슬랙 신기능' }], ...RUNS })
  expect(await said(p, { ask: '피그마, 지라 신기능', parts: [{ who: '지민', brief: '피그마 신기능 조사' }, { who: '서연', brief: '지라 신기능 조사' }] })).toEqual({ started: [{ who: '지민', part: '피그마 신기능' }, { who: '서연', part: '지라 신기능' }], ...RUNS })
  expect(await said(p, { ask: '서울 날씨로 문구 한 줄', parts: [{ who: '지민', brief: '이번 주말 서울 날씨 찾기' }], then: { who: '서연', brief: '문구 한 줄 써줘' } })).toEqual({ started: [{ who: '지민', part: '서울 날씨', thenTo: '서연' }], ...RUNS })
  delete p.task.team
  expect(await said(p, { ask: '부산 날씨로 문구 한 줄', parts: [{ who: '지민', brief: '이번 주말 부산 날씨 찾기' }], then: { who: '서연', brief: '문구 한 줄 써줘' } })).toEqual({ started: [{ who: '지민', part: '부산 날씨', thenTo: '서연' }], ...RUNS })
})

test('c9b r2: assign stores each teammate\'s own voice, the one the person gave, on their part and on the one their work is handed to', async () => {
  const { voiceOf } = await import('../src/company-tools.js')
  const o = await office()
  await o.run({ rename: [{ who: '지민', voice: '느긋하게' }, { who: '서연', voice: '짧고 경쾌하게' }] })
  await o.assign({ ask: '서울 IT 행사 일정으로 홍보 문구 3개', parts: [{ who: '지민', brief: '다음 달 서울 IT 행사 일정 정리' }], then: { who: '서연', brief: '홍보 문구 3개 뽑기' } })
  const kim = (await o.named('지민'))!, park = (await o.named('서연'))!
  expect(voiceOf(kim)).toBeTruthy()
  expect(voiceOf(park)).not.toBe(voiceOf(kim))
  const m = o.task.team!.members[0]!
  expect(m.voice).toBe(voiceOf(kim))
  expect(m.then?.voice).toBe(voiceOf(park))
})

import { runBot } from '../src/agent-session.js'
import type { ToolSessionJob } from '../src/engine/types.js'
import { scheduleTool } from '../src/schedule-tools.js'
import { readCard } from './result-card.js'

test('s1a: a status ask or a question about what the team did over a span is answered from the same live team lines in the primary bot\'s thread and in a teammate\'s own room', async () => {
  const { paths, run, chief, named } = await company()
  await run({ add: [{ name: '하늘', role: '숙소 담당' }, { name: '보람', role: '통역 담당' }] })
  await recordFacts(paths, TEAM_MEMORY, ['등대 개방 시간 조사 → 토요일 10시 (하늘, 2026-11-16)'], new Date('2026-11-16T03:00:00Z'))
  const main = await teamContext(paths, chief.id, []), room = await teamContext(paths, (await named('하늘'))!.id, [])
  for (const note of [main, room]) expect(note).toContain('- 보람 (통역 담당)')
  expect(await recordText(paths)).toContain('등대 개방 시간 조사 → 토요일 10시 (하늘, 2026-11-16)')
  expect(main).toContain('- 하늘 (숙소 담당)')
  expect(room).not.toContain('- 하늘 (')
  noLane()
})

test('s1a: one path: the lead\'s step calls team, assign or schedule add from one menu; no tool reply ends the turn and the lead\'s own line follows each; another wording of the same kind gets the same menu and options', async () => {
  const o = await office()
  const kept: BotTask[] = []
  const schedule = scheduleTool({ list: async () => kept, add: async input => { const one = { id: `k${kept.length + 1}`, ...input }; kept.push(one); return one }, remove: async () => true, now: () => new Date(2026, 10, 18, 9, 0) })
  const menu = [teamTool(o.paths, o.changed), o.tool, schedule]
  const seen: { tools: string[]; effort?: string; hint?: string }[] = []
  const replies: Record<string, unknown>[] = []
  const turn = async (message: string, name: string, args: Record<string, unknown>, lead: string) => {
    const engine = { id: 'mock', detect: async () => ({ installed: true, loggedIn: true }), run: async function* () { yield { type: 'result', text: '' } }, runTools: async (job: ToolSessionJob) => {
      seen.push({ tools: job.tools.map(tool => tool.name), effort: job.effort, hint: job.modelHint })
      replies.push(JSON.parse(String(await job.tools.find(tool => tool.name === name)!.run(args))) as Record<string, unknown>)
      return { answer: lead }
    } } as never
    return (await runBot({ engine, workdir: 'C:/tmp' as EngineCwd, tools: menu }, message, { guided: false, role: 'deep' })).answer
  }
  expect(await turn('다온 새로 뽑아, 숙소 담당', 'team', { add: [{ name: '다온', role: '숙소 담당' }] }, '다온을 숙소 담당으로 넣었어요.')).toBe('다온을 숙소 담당으로 넣었어요.')
  expect(await turn('이안을 채용해줘요. 통역 담당이에요', 'team', { add: [{ name: '이안', role: '통역 담당' }] }, '이안도 함께해요.')).toBe('이안도 함께해요.')
  expect(await turn('캠핑장 빈자리 살펴보기는 지민 씨한테 넘겨', 'assign', { ask: '캠핑장 빈자리 살펴보기', parts: [{ who: '지민', brief: '캠핑장 빈자리 살펴보기' }] }, '지민이 캠핑장 빈자리를 볼게요.')).toBe('지민이 캠핑장 빈자리를 볼게요.')
  expect(await turn('서연에게 시켜 줘: 셔틀 시간표 모으기', 'assign', { ask: '셔틀 시간표 모으기', parts: [{ who: '서연', brief: '셔틀 시간표 모으기' }] }, '서연이 셔틀 시간표를 모을게요.')).toMatch(/^서연/)
  expect(replies.slice(0, 2)).toEqual([{ changed: true, added: [{ name: '다온', role: '숙소 담당' }] }, { changed: true, added: [{ name: '이안', role: '통역 담당' }] }])
  expect(replies.slice(2)).toEqual([{ started: [{ who: '지민', part: '캠핑장 빈자리 살펴보기' }], ...RUNS }, { started: [{ who: '서연', part: '셔틀 시간표 모으기' }], ...RUNS }])
  expect(o.later).toEqual([['m1'], ['m2']])
  expect(await turn('매주 화요일 아침 7시에 도서관 신착 도서 알려줘', 'schedule', { action: 'add', what: '도서관 신착 도서 알려줘', time: '07:00', days: [2] }, '매주 화요일 7시에 도서관 신착 도서 알려 드릴게요.')).toBe('매주 화요일 7시에 도서관 신착 도서 알려 드릴게요.')
  expect(await turn('평일마다 오전 10시에 셔틀 시간 알려주세요', 'schedule', { action: 'add', what: '셔틀 시간 알려주세요', time: '10:00', days: [1, 2, 3, 4, 5] }, '평일 10시에 셔틀 시간 알려 드릴게요.')).toMatch(/^평일 10시에/)
  expect(kept.map(one => one.goal)).toEqual(['도서관 신착 도서 알려줘', '셔틀 시간 알려주세요'])
  expect(await context(o.paths)).toContain('- 지민 (리서치 담당)')
  expect(new Set(seen.map(one => JSON.stringify(one))).size).toBe(1)
  expect(seen[0]!.tools).toEqual(['team', 'assign', 'schedule'])
  expect(seen[0]!.effort).toBeUndefined()
})

test('the job menu with steer and stop sends the model no more text than assign alone did before they existed', () => {
  const host = {} as AssignHost
  const menu = [assignTool({} as never, host, () => {}), steerTool({} as never, host, () => {}), stopTool(async () => [])]
  const size = menu.reduce((sum, tool) => sum + JSON.stringify({ name: tool.name, description: tool.description, argsSchema: tool.argsSchema }).length, 0)
  expect(size).toBeLessThanOrEqual(2152)
  expect(menu.map(tool => tool.name)).toEqual(['assign', 'steer', 'stop'])
})

test('assign says who it is for, that it never waits and where a handed-on result goes, so a named-teammate or two-step ask is not done by the lead or the waiting hire menu', () => {
  const said = assignTool({} as never, {} as AssignHost, () => {}).description
  expect(said).toBe('Start a background job and leave its parts to it: they run side by side, each by a teammate or a helper; a new name joins the team. then hands a part\'s result to another teammate. One merged result comes here.')
})

test('a chained ask with the names as they are on the team goes to the team as it is with nobody added, and assign\'s description holds no Korean', async () => {
  expect(assignTool({} as never, {} as AssignHost, () => {}).description).not.toMatch(/\p{Script=Hangul}/u)
  const o = await office()
  const out = facts(await o.assign({ ask: '서연이 전시 일정을 찾고 끝나면 지민이는 그 날짜로 초대 문구를 써줘', parts: [{ who: '서연', brief: '전시 일정 찾기' }], then: { who: '지민', brief: '받은 날짜로 초대 문구 쓰기' } }))
  expect(out.addedToTeam).toBeUndefined()
  expect(out.started).toEqual([{ who: '서연', part: expect.any(String) as string, thenTo: '지민' }])
  expect(o.task.team!.members.map(m => m.role)).toEqual(['서연'])
})

test('a hand-over back to the same teammate is refused before anything starts, whether the giver is a part of this call or named in after', async () => {
  const o = await office()
  await expect(o.assign({ ask: '도서관 세 곳 열람실 좌석 수를 모아 한 줄로', parts: [{ who: '서연', brief: '시립 도서관 좌석 수' }, { who: '지민', brief: '구립 도서관 좌석 수' }], then: { who: '서연', brief: '두 결과를 한 줄로 묶기' } })).rejects.toThrow('then goes to another teammate')
  await expect(o.assign({ ask: '전시 목록으로 감상 한 줄', parts: [{ who: '지민', brief: '전시 목록 찾기' }], then: { who: '지민', brief: '감상 한 줄', after: '지민' } })).rejects.toThrow('then goes to another teammate')
  expect(o.task.team?.members ?? []).toEqual([])
  expect(facts(await o.assign({ ask: '전시 목록으로 감상 한 줄', parts: [{ who: '지민', brief: '전시 목록 찾기' }], then: { who: '서연', brief: '감상 한 줄', after: '지민' } })).started).toEqual([{ who: '지민', part: expect.any(String) as string, thenTo: '서연' }])
})

test('assigning to the name of an ordinary chat refuses it as a chat and neither works in it nor adds a teammate under that name', async () => {
  const o = await office()
  const diary = await createBot(o.paths, { name: '여름 일기' })
  expect(facts(await o.assign({ ask: '바다 사진 골라', parts: [{ who: '여름 일기', brief: '바다 사진 골라' }] }))).toEqual({ started: [], refused: [{ who: '여름 일기', reason: 'This is one of the person\'s own chats, not a teammate.' }] })
  expect(o.task.team).toBeUndefined()
  expect((await loadBots(o.paths)).filter(bot => bot.name === '여름 일기').map(bot => [bot.id, bot.label])).toEqual([[diary.id, undefined]])
})
