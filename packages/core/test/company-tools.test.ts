import { beforeEach, expect, test, vi } from 'vitest'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { loadBotMemory, recordFacts } from '../src/bot-memory.js'
import { appendBotTurn, createBot, loadArchivedBots, loadBots, readBotTranscript } from '../src/bots.js'
import { jobTitle, teammateOf, teamRecord, TEAM_LINES_CHARS, TEAM_MEMORY } from '../src/company-tools.js'
import type { DelegatedTask, TeamMember } from '../src/delegated-tasks.js'
import { listRows } from '../src/list-rows.js'
import { MEMBER_BLOCKED, TAKEN_OFF } from '../src/team-hire-tools.js'
import { teamTool } from '../src/team-tools.js'
import { initVault } from '../src/vault.js'
import { tmpVaultRoot, peerEnds } from './helpers.js'
import { contextText, whoLine } from '../src/prompt.js'
import { memoryBlock, PERSON_MEMORY } from '../src/bot-memory.js'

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
  expect(await mateOf(paths, kim.id)).toEqual({ role: '리서치 담당', work: '자료를 찾아 출처와 함께 정리한다' })
  expect((await named('지민'))!.purpose).toBe('자료를 찾아 출처와 함께 정리한다')
  expect(changed).toHaveBeenCalledTimes(1)
  expect(tool.closes).toBeUndefined()
  expect(MEMBER_BLOCKED.test('team')).toBe(true)
  expect(MEMBER_BLOCKED.test('agents')).toBe(false)
  expect(Object.keys((tool.argsSchema as { properties: object }).properties)).toEqual(['add', 'rename', 'remove', 'restore', 'done', 'link', 'unlink', 'links', 'avatar'])
  expect(tool.description).not.toMatch(/CEO|chief|staff|employee|company|title|promot|department|hire|fire/i)
})

test('the team is flat: a second teammate is added beside the first, into no group, and a group file saved before stays as it is', async () => {
  const { paths, run, named } = await company()
  await run({ add: [{ name: '지민', role: '리서치 담당' }] })
  const saved = JSON.stringify({ chat: { folders: [{ id: 'f1', name: '마케팅팀' }], items: [{ id: (await named('지민'))!.id, folder: 'f1' }] }, routine: { folders: [], items: [] } })
  await writeFile(join(paths.cache, 'sidebar-layout.json'), saved)
  expect(await run({ add: [{ name: '서연', role: '카피 담당' }] })).toEqual({ changed: true, added: [{ name: '서연', role: '카피 담당' }] })
  expect((await named('서연'))!.label).toBe('카피 담당')
  const rows = listRows({ bots: (await loadBots(paths)).map(bot => ({ ...bot, turns: [] })), friends: [], circle: [], working: [], seen: {}, since: new Date().toISOString() })
  expect(rows.people).toHaveLength(1)
  expect(rows.people[0]!.rows.map(row => row.name)).toEqual(expect.arrayContaining(['지민', '서연']))
  expect(await readFile(join(paths.cache, 'sidebar-layout.json'), 'utf8')).toBe(saved)
  expect(await context(paths)).toBe('Your team:\n- 지민 (리서치 담당).\n- 서연 (카피 담당).')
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
  expect(await mateOf(paths, park.id)).toMatchObject({ role: '글 담당', how: '밝고 시원시원하게' })
  expect(JSON.stringify(await mateOf(paths, park.id))).not.toContain('카피')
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
  expect(await run({ remove: ['엔그램'] })).toEqual({ changed: false, onTeam: ['지민'], refused: [{ who: '엔그램', reason: 'The primary bot stays as it is.' }] })
  expect(await run({ remove: ['서연'], rename: [{ who: '지민', name: '엔그램' }] })).toEqual({ changed: false, onTeam: ['지민'], refused: [{ who: '서연', reason: 'No teammate by that name.' }, { who: '엔그램', reason: 'That name is already on the team.' }] })
  expect(await run({ restore: ['없는사람'] })).toEqual({ changed: false, onTeam: ['지민'], refused: [{ who: '없는사람', reason: 'Nobody by that name was removed.' }] })
  expect(JSON.stringify(await loadBots(paths))).toBe(before)
  expect(await run({ team: [{ name: '마케팅팀', members: ['지민'] }] })).toEqual({ team: [{ name: '지민', role: '리서치 담당', how: '리서치 담당' }] })
  await expect(readFile(join(paths.cache, 'sidebar-layout.json'))).rejects.toThrow()
  expect(changed).toHaveBeenCalledTimes(1)
  expect(JSON.stringify(await loadBots(paths))).toBe(before)
  await expect(run({ add: [{ name: '하린' }] })).rejects.toThrow('a role')
})

const LANE = ['takesCompanyLane', 'isStatusAsk', 'isCompanyAsk', 'isAssignAsk', 'isHireAsk', 'isDutyAsk', 'isDutyCancel', 'isTeamWorkAsk', 'isOutsideAsk', 'isPartsAsk', 'COMPANY_LANE_TOOLS', 'COMPANY_ASK_CHARS', 'companyNote', 'companyStatus', 'companyStatusTool', 'staffTool']
const noLane = () => expect(Object.keys(companyTools).filter(key => LANE.includes(key))).toEqual([])
const context = async (paths: Parameters<typeof teamContext>[0], tasks: readonly DelegatedTask[] = []) => teamContext(paths, (await loadBots(paths)).find(bot => bot.primary)?.id ?? 'lead', tasks)
const record = async (paths: Parameters<typeof teamContext>[0], from = '2026-11-01', to = '2026-11-30'): Promise<{ done: string[]; team: { name: string; was?: string[] }[] }> => JSON.parse(await teamTool(paths, () => undefined).run({ done: [from, to] }, { task: '' })) as { done: string[]; team: { name: string; was?: string[] }[] }
const recordText = async (paths: Parameters<typeof teamContext>[0]): Promise<string> => (await record(paths)).done.join('\n')
const task = (over: Partial<DelegatedTask>): DelegatedTask => ({ id: 't', goal: '', botId: '', state: 'done', turns: 1, createdAt: '2026-11-16T01:00:00.000Z', updatedAt: '2026-11-16T01:00:00.000Z', approvals: [], log: [], ...over })
const member = (over: Partial<TeamMember>): TeamMember => ({ id: 'm1', parentId: null, depth: 1, role: 'r', brief: '', state: 'working', sessionKey: 'k', hiredAt: '2026-11-16T01:00:00.000Z', ...over })

test('an ordinary chat the person opened is a teammate like any other: in the live lines and the team without a role, and renamed or removed by chat', async () => {
  const { paths, run } = await company()
  await run({ add: [{ name: '유나', role: '회계 담당' }] })
  const notes = await createBot(paths, { name: '독서 기록' })
  expect(await context(paths)).toContain('- 독서 기록.')
  expect((await run({}) as { team: { name: string; role: string }[] }).team.map(one => [one.name, one.role])).toEqual([['유나', '회계 담당'], ['독서 기록', '']])
  expect(await run({ rename: [{ who: '독서 기록', role: '정리 담당' }] })).toMatchObject({ changed: true })
  expect((await loadBots(paths)).find(bot => bot.id === notes.id)).toMatchObject({ name: '독서 기록', label: '정리 담당' })
  expect(await run({ remove: ['독서 기록'] })).toMatchObject({ changed: true })
  expect((await loadBots(paths)).some(bot => bot.id === notes.id)).toBe(false)
  expect(await run({ restore: ['독서 기록'] })).toMatchObject({ changed: true })
  expect((await loadBots(paths)).find(bot => bot.id === notes.id)).toMatchObject({ name: '독서 기록' })
})

test('the live team lines give each teammate their state from stored tasks: working, waiting, or nothing at all beside the last job; the host says no status sentence', async () => {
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
  expect(lines[0]).toBe('Your team:')
  expect(lines.find(line => line.startsWith('- 지민'))).toMatch(/^- 지민 \(리서치 담당\)\. Now: working on [^\n]*서울 IT 행사 일정[^\n]*\.$/)
  expect(lines.find(line => line.startsWith('- 도윤'))).toMatch(/^- 도윤 \(영업 담당\)\. Now: working on 리니어 신기능 조사/)
  expect(lines.find(line => line.startsWith('- 하린'))).toMatch(/^- 하린 \(디자인 담당\)\. Now: waiting for an answer on 로고 시안/)
  expect(lines.find(line => line.startsWith('- 서연'))).toBe(`- 서연 (카피 담당). Last finished: ${tasks.find(one => one.id === 'c')!.goal} (2026-11-16).`)
  expect(lines.filter(line => line.includes('그냥 대화'))).toEqual(['- 그냥 대화.'])
  expect(lines.join('\n')).not.toMatch(/[가-힣]+(?:어요|에요|예요)\b/)
  noLane()
})

test('no status question skips the model: however the person asks what the team is doing, the lead gets the same live team lines and the same team tool', async () => {
  const { paths, run } = await company()
  await run({ add: [{ name: '지민', role: '리서치 담당' }, { name: '서연', role: '카피 담당' }, { name: '지우', role: '뉴스 담당' }] })
  const live = await context(paths)
  for (const name of ['지민', '서연', '지우']) expect(live).toContain(`- ${name} (`)
  expect(live).not.toContain('Now:')
  expect(Object.keys((teamTool(paths, () => undefined).argsSchema as { properties: object }).properties)).toEqual(['add', 'rename', 'remove', 'restore', 'done', 'link', 'unlink', 'links', 'avatar'])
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
  expect(note).toContain(`- 지우 (리서치 담당). Last finished: ${tasks[0]!.goal} (2026-11-16).`)
  expect(note).toContain('- 서연 (카피 담당).')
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
  expect(quiet).not.toContain('Now:')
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

import { assignTool, buildTool, ROOM_JOB_OPEN, sendPeer, steerTool, stopTool, employeeWriteBack, handedFrom, chainPart, handoffBrief, teamContext, type AssignHost } from '../src/company-tools.js'
import { memberTask, SENT_AGAIN, settleMember, type MemberOutcome } from '../src/team-hire-tools.js'
import * as companyTools from '../src/company-tools.js'
import { askCard, cardParts, jobParts, partView } from '../src/job-ledger.js'
import { CUT_SHORT, lateOwed, partOutcome } from '../src/company-tools.js'
import { continuationPrompt, listTasks, TEAM_MAX_HIRES } from '../src/delegated-tasks.js'
import { runToolSession } from '../src/agent-session.js'
import { promptParts, SPEAK_RULE } from '../src/prompt.js'
import { judged, JUDGED, openRuleLines } from './rules.js'
import { MockEngine } from '../src/engine/mock.js'
import type { EngineCwd, ToolSessionResult } from '../src/engine/types.js'
import type { AgentTool } from '../src/agent-loop.js'

const handed = (members: readonly TeamMember[]) => readCard(continuationPrompt(teamTask(members.map(m => ({ ...m, background: true }))), 'report'))
class Typist extends MockEngine {
  constructor(private draft: string) { super() }
  runTools(): Promise<ToolSessionResult> { return Promise.resolve({ answer: this.draft }) }
}
const posted = async (draft: string, ask: string): Promise<string> => (await runToolSession({ engine: new Typist(draft), workdir: 'C:/tmp' as EngineCwd, tools: [] }, ask)).answer
const BAKERY = 'https://bakery.example/open', TRAIL = 'https://trail.example/notice', FERRY = 'https://ferry.example/timetable', LIBRARY = 'https://library.example/hours'
const quiet = (m: TeamMember, latest?: NonNullable<TeamMember['data']>['facts'][number]): TeamMember => { const data = { facts: [], nothing: latest ? { latest } : {} }; return { ...m, state: 'done', data, result: '이번엔 새로 나온 게 없어요.' } }


type Work = { answer: string; asked?: boolean; error?: string }
const backed = (m: TeamMember, w: Work): MemberOutcome => w.asked ? { answer: w.answer, asked: true } : w.error || !w.answer || m.make ? { answer: '' } : { answer: '', handBack: { items: [{ text: w.answer, sources: w.answer.match(/https?:\/\/[^\s)]+/g) ?? [`https://example.com/${m.id}`] }], status: 'done' } }
async function office(work: (member: TeamMember) => Work = member => ({ answer: `${member.role} 결과 https://example.com/${member.id}` })) {
  const c = await company()
  await c.run({ add: [{ name: '지민', role: '리서치 담당', how: '자료를 찾아 출처와 함께 정리한다' }, { name: '서연', role: '카피 담당' }] })
  const task = { id: 't1', goal: '경쟁사 조사', botId: c.chief.id, state: 'running', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [] } as DelegatedTask
  const later: string[][] = [], rebriefed: string[][] = [], told: string[][] = []
  const away = { id: 't0', goal: '앞선 일', botId: c.chief.id, state: 'running', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [], team: { members: [{ id: 'm1', parentId: null, depth: 1, role: '지민', brief: '앞선 조사', botId: (await c.named('지민'))!.id, background: true, state: 'working', sessionKey: 's0', hiredAt: '2026-11-16T00:00:00.000Z' }], hires: 1, maxHires: TEAM_MAX_HIRES, maxDepth: 2, big: false } } as DelegatedTask
  const finishing = new Set<string>()
  let steerable = false, holding = false, whileAttaching = (): unknown => undefined
  const finish = (ids: string[]) => { for (const m of task.team!.members.filter(one => ids.includes(one.id))) settleMember(m, backed(m, work(m)), '2026-11-16T01:00:00.000Z') }
  const host: AssignHost = {
    change: async change => change(task, [...await listTasks(c.paths), task, ...(holding ? [away] : [])]),
    release: async ids => { for (const m of task.team!.members) if (ids.includes(m.id)) m.state = 'released' },
        later: async ids => { later.push(ids) },
    running: async () => steerable ? [{ parts: task.team?.members ?? [], change: host.change, later: host.later, release: host.release, steerable: id => !finishing.has(id), rebrief: parts => { rebriefed.push(parts.map(m => `${m.id}:${m.brief}`)) }, tell: async line => { const reached = companyTools.tellParts(task, line).map(m => m.id); told.push(reached); return reached } }] : [],
    ...peerEnds(c.paths, task),
    person: () => '가람',
    job: () => ({ change: async work => { await whileAttaching(); return work(away, [away, task]) }, later: async ids => { later.push(ids) } }),
  }
  const tool = assignTool(c.paths, host, c.changed), steer = steerTool(c.paths, host, c.changed)
  return { ...c, task, away, later, rebriefed, told, finish, tool, assign: (args: Record<string, unknown>) => tool.run(args, { task: '' }), steer: (args: Record<string, unknown>) => steer.run(args, { task: '' }), holding: (on: boolean) => { holding = on }, duringAttach: (work: () => unknown) => { whileAttaching = work }, steerable: (on: boolean) => { steerable = on }, finishing: (id: string) => finishing.add(id) }
}
interface Started { started: { who: string; part: string; thenTo?: string; from?: string }[]; addedToTeam?: string[]; handsOverWhenDone?: { from: string; to: string }[]; takenOff?: string[]; refused?: { who: string; reason: string }[]; runs?: string }
const facts = (reply: string): Started => {
  const out = JSON.parse(reply) as Started
  expect(JSON.stringify([Object.keys(out), out.runs ?? '', (out.refused ?? []).map(one => one.reason)])).not.toMatch(/[가-힣]/u)
  return out
}
const card = (t: DelegatedTask) => { const { ask, parts, sources } = readCard(continuationPrompt(t, 'report')); return { ask, backs: parts, sources } }
const RUNS = { runs: expect.any(String) as string }

test('steer replaces a part by its state: a working helper keeps its id and session and is told the new brief, a hired one only gets the brief, an empty replace takes a part off, and a named teammate\'s part is changed in place like a helper\'s', async () => {
  const o = await office()
  await o.assign({ ask: '남해안 맛집', parts: [{ brief: '광주 맛집 찾아줘' }, { brief: '전주 맛집 찾아줘' }, { brief: '여수 맛집 찾아줘' }, { who: '지민', brief: '목포 맛집 찾아줘' }] })
  const [gwangju, , yeosu] = o.task.team!.members
  gwangju!.state = 'working'; yeosu!.state = 'working'
  const keys = o.task.team!.members.map(m => m.sessionKey)
  o.steerable(true)
  expect(facts(await o.steer({ ask: '남해안 맛집, 광주는 한식만 세 곳', job: 'm1', replace: [{ brief: '광주 한식 맛집 세 곳 찾아줘', want: 3 }] }))).toEqual({ started: [], changedInPlace: [expect.any(String)], ...RUNS })
  expect(facts(await o.steer({ ask: '남해안 맛집, 전주는 비빔밥집', job: 'm2', replace: [{ brief: '전주 비빔밥집 찾아줘' }] }))).toEqual({ started: [], changedInPlace: [expect.any(String)], ...RUNS })
  expect(facts(await o.steer({ ask: '남해안 맛집, 여수는 빼고', job: 'm3', replace: [] })).takenOff).toHaveLength(1)
  expect(facts(await o.steer({ ask: '남해안 맛집, 목포 말고 순천', job: '지민', replace: [{ who: '지민', brief: '순천 맛집 찾아줘' }] }))).toEqual({ started: [], changedInPlace: ['지민'], ...RUNS })
  expect(o.task.team!.members.map(m => [m.id, m.state, m.brief, m.want, m.sessionKey === keys[o.task.team!.members.indexOf(m)]])).toEqual([
    ['m1', 'working', '광주 한식 맛집 세 곳 찾아줘', 3, true],
    ['m2', 'hired', '전주 비빔밥집 찾아줘', undefined, true],
    ['m3', 'released', '여수 맛집 찾아줘', undefined, true],
    ['m4', 'hired', '순천 맛집 찾아줘', undefined, true],
  ])
  expect(o.rebriefed).toEqual([['m1:광주 한식 맛집 세 곳 찾아줘'], ['m2:전주 비빔밥집 찾아줘'], ['m4:순천 맛집 찾아줘']])
})

test('a working part that has stopped taking steers because it is finishing is not changed in place: replace takes it off and starts the new brief as a new part', async () => {
  const o = await office()
  await o.assign({ ask: '제주 숙소', parts: [{ brief: '제주시 숙소 찾아줘' }, { brief: '서귀포 숙소 찾아줘' }] })
  for (const m of o.task.team!.members) m.state = 'working'
  o.steerable(true)
  o.finishing('m1')
  expect(facts(await o.steer({ ask: '제주 숙소, 제주시는 애월 쪽으로', job: 'm1', replace: [{ brief: '애월 숙소 찾아줘' }] }))).toMatchObject({ started: [{ part: expect.any(String) }], takenOff: [expect.any(String)] })
  expect(o.task.team!.members.map(m => [m.id, m.state, m.brief])).toEqual([
    ['m1', 'released', '제주시 숙소 찾아줘'],
    ['m2', 'working', '서귀포 숙소 찾아줘'],
    ['m3', 'hired', '애월 숙소 찾아줘'],
  ])
  expect(o.rebriefed).toEqual([])
})

test('tell gives one line to every part still open, a named teammate and a part waiting to hand over included, and to no finished one; it is on the ask card once, opens no part and uses no room under any limit', async () => {
  const o = await office()
  await o.assign({ ask: '가을 등산 코스', parts: [{ brief: '설악산 코스 찾아줘' }, { brief: '지리산 코스 찾아줘' }, { who: '지민', brief: '한라산 코스 찾아줘' }], then: { who: '서연', brief: '코스 소개 문구 써줘', after: '지민' } })
  const [seorak, jiri, halla] = o.task.team!.members
  seorak!.state = 'working'; halla!.state = 'working'
  o.finish(['m2'])
  const before = { hires: o.task.team!.hires, later: o.later.length, parts: o.task.team!.members.length, done: jiri!.result }
  o.steerable(true)
  const LINE = '왕복 다섯 시간 안쪽 코스만'
  expect(JSON.parse(await o.steer({ ask: '가을 등산 코스', tell: LINE }))).toEqual({ told: ['m1', 'm3'] })
  expect(o.told).toEqual([['m1', 'm3']])
  expect([o.task.team!.ask, o.task.team!.told, askCard(o.task.team)]).toEqual(['가을 등산 코스', [LINE], `가을 등산 코스\n${LINE}`])
  expect(o.task.team!.members.map(m => [m.id, m.state, m.brief.endsWith(LINE)])).toEqual([['m1', 'working', true], ['m2', 'done', false], ['m3', 'working', true]])
  expect(halla!.then!.brief).toBe(`코스 소개 문구 써줘\n${LINE}`)
  expect({ hires: o.task.team!.hires, later: o.later.length, parts: o.task.team!.members.length, done: jiri!.result }).toEqual(before)
  expect(JSON.parse(await o.steer({ ask: `가을 등산 코스, ${LINE}`, tell: LINE })).told).toEqual(['m1', 'm3'])
  expect([o.task.team!.ask, o.task.team!.told, askCard(o.task.team)]).toEqual(['가을 등산 코스', [LINE], `가을 등산 코스\n${LINE}`])
  expect(o.rebriefed).toEqual([])
})

test('a line for everyone needs no part name: with one job open, tell reaches every open part whatever job says, and a change of parts under that name is still refused', async () => {
  const o = await office()
  await o.assign({ ask: '봄 소풍 도시락', parts: [{ who: '지민', brief: '김밥집 찾아줘' }, { who: '서연', brief: '과일 가게 찾아줘' }] })
  for (const m of o.task.team!.members) m.state = 'working'
  o.steerable(true)
  expect(JSON.parse(await o.steer({ ask: '봄 소풍 도시락, 한 사람 만 원 아래로', job: '봄 소풍 도시락 준비', tell: '한 사람 만 원 아래로' })).told).toEqual(['m1', 'm2'])
  expect(JSON.parse(await o.steer({ ask: '봄 소풍 도시락', job: '봄 소풍 도시락 준비', replace: [] }))).toEqual({ started: [], refused: [{ reason: 'no-such-part', named: '봄 소풍 도시락 준비', running: '지민 (김밥집 찾기); 서연 (과일 가게 찾기)' }] })
  expect(o.task.team!.members.map(m => m.state)).toEqual(['working', 'working'])
})

test('a row with no brief names its own part: it is taken off also when job holds the job\'s words and no part\'s name', async () => {
  const o = await office()
  await o.assign({ ask: '옥상 텃밭 모종 고르기', parts: [{ who: '지민', covers: '상추 모종', brief: '상추 모종 파는 곳 찾아줘' }, { who: '서연', covers: '고추 모종', brief: '고추 모종 파는 곳 찾아줘' }] })
  for (const m of o.task.team!.members) m.state = 'working'
  o.steerable(true)
  expect(facts(await o.steer({ ask: '옥상 텃밭 모종 고르기, 고추는 빼고', job: '옥상 텃밭 모종 고르기', replace: [{ who: '서연' }] })).takenOff).toHaveLength(1)
  expect(o.task.team!.members.map(m => m.state)).toEqual(['working', 'released'])
  expect(facts(await o.steer({ ask: '옥상 텃밭 모종 고르기, 상추도 빼고', job: '옥상 텃밭 모종', replace: [{ covers: '상추 모종' }] })).takenOff).toHaveLength(1)
})

test('a refused add still passes the line on: tell is told with the refusal beside it', async () => {
  const o = await office()
  await o.assign({ ask: '겨울 온천', parts: [{ who: '지민', brief: '수안보 온천 찾아줘' }] })
  o.task.team!.members[0]!.state = 'working'
  o.steerable(true)
  expect(JSON.parse(await o.steer({ ask: '겨울 온천', add: [{ who: '엔그램', brief: '덕구 온천 찾아줘' }], tell: '노천탕 있는 곳만' }))).toEqual({ started: [], refused: [{ who: '엔그램', reason: 'self' }], told: ['m1'] })
  expect(o.task.team!.members).toHaveLength(1)
})

test('a part handed again to the bot that has it open, with the same label and other words in its brief, is that part\'s new brief; the same brief again is still refused, and so is the part under another bot\'s name', async () => {
  const o = await office()
  const parts = [{ who: '지민', covers: '통영 굴 축제', brief: '통영 굴 축제 일정 찾아줘' }, { who: '서연', covers: '보령 머드 축제', brief: '보령 머드 축제 일정 찾아줘' }]
  await o.assign({ ask: '겨울 축제 일정', parts })
  for (const m of o.task.team!.members) m.state = 'working'
  o.steerable(true)
  expect(facts(await o.assign({ ask: '겨울 축제 일정', parts }))).toEqual({ started: [], refused: [{ who: '지민', part: '통영 굴 축제', reason: 'same-part', owner: '지민' }, { who: '서연', part: '보령 머드 축제', reason: 'same-part', owner: '서연' }] })
  const narrowed = parts.map(part => ({ ...part, brief: `${part.brief} 입장료 만 원 아래인 날만` }))
  expect(facts(await o.assign({ ask: '겨울 축제 일정, 입장료 만 원 아래', parts: narrowed }))).toEqual({ started: [], changedInPlace: ['지민', '서연'], ...RUNS })
  expect(o.task.team!.members.map(m => [m.role, m.state, m.brief])).toEqual([['지민', 'working', narrowed[0]!.brief], ['서연', 'working', narrowed[1]!.brief]])
  expect(o.task.team!.ask).toContain('입장료 만 원 아래')
  expect(facts(await o.assign({ ask: '겨울 축제 일정', parts: [{ who: '서연', covers: '통영 굴 축제', brief: '통영 굴 축제 주차 찾아줘' }] }))).toEqual({ started: [], refused: [{ who: '서연', part: '통영 굴 축제', reason: 'same-part', owner: '지민' }] })
})

test('a condition added by handing four working parts out again reaches all four where they are: a part changed in place needs no room among the open parts, so none is refused and none is taken off', async () => {
  const o = await office()
  const parts = ['강릉', '속초', '양양', '삼척'].map((town, at) => ({ who: ['지민', '서연', '도윤', '하람'][at]!, covers: `${town} 서핑 강습`, brief: `${town} 서핑 강습 찾아줘` }))
  expect(facts(await o.assign({ ask: '동해 서핑 강습', parts })).started).toHaveLength(4)
  for (const m of o.task.team!.members) m.state = 'working'
  o.steerable(true)
  const narrowed = parts.map(part => ({ ...part, brief: `${part.brief} 두 시간에 팔만 원 아래로` }))
  expect(facts(await o.assign({ ask: '동해 서핑 강습, 두 시간에 팔만 원 아래', parts: narrowed }))).toEqual({ started: [], changedInPlace: ['지민', '서연', '도윤', '하람'], ...RUNS })
  expect(o.task.team!.members.map(m => [m.role, m.state, m.brief])).toEqual(narrowed.map(part => [part.who, 'working', part.brief]))
})

test('a replacement that names another teammate takes the first one off, and one that names nobody goes to the bot already on that part', async () => {
  const o = await office()
  await o.assign({ ask: '봄 꽃 축제', parts: [{ who: '지민', covers: '진해 벚꽃 축제', brief: '진해 벚꽃 축제 찾아줘' }, { who: '서연', covers: '광양 매화 축제', brief: '광양 매화 축제 찾아줘' }] })
  for (const m of o.task.team!.members) m.state = 'working'
  o.steerable(true)
  expect(facts(await o.steer({ ask: '봄 꽃 축제, 진해 말고 구례', job: '진해 벚꽃 축제', replace: [{ brief: '구례 산수유 축제 찾아줘' }] }))).toEqual({ started: [], changedInPlace: ['지민'], ...RUNS })
  expect(facts(await o.steer({ ask: '봄 꽃 축제, 광양은 지민이', job: '광양 매화 축제', replace: [{ who: '지민', brief: '광양 매화 축제 일정 찾아줘' }] }))).toEqual({ started: [], refused: [{ who: '지민', reason: 'has-part', owner: '지민' }] })
  expect(o.task.team!.members.map(m => [m.role, m.state])).toEqual([['지민', 'working'], ['서연', 'working']])
  expect(facts(await o.steer({ ask: '봄 꽃 축제, 광양은 태오가', job: '광양 매화 축제', replace: [{ who: '태오', brief: '광양 매화 축제 일정 찾아줘' }] }))).toMatchObject({ started: [{ who: '태오' }], takenOff: ['광양 매화 축제'] })
  expect(o.task.team!.members.map(m => [m.role, m.state, m.brief])).toEqual([['지민', 'working', '구례 산수유 축제 찾아줘'], ['서연', 'released', '광양 매화 축제 찾아줘'], ['태오', 'hired', '광양 매화 축제 일정 찾아줘']])
  expect(cardParts(o.task).map(m => [m.role, partView(m)])).toEqual([['지민', 'running'], ['서연', 'stopped'], ['태오', 'queued']])
  expect(jobParts(o.task).map(m => m.role)).toEqual(['지민', '태오'])
  o.finish(['m3'])
  expect(facts(await o.steer({ ask: '봄 꽃 축제, 광양도 빼고', job: 'm3', replace: [] })).takenOff).toHaveLength(1)
  expect(cardParts(o.task).map(m => [m.id, partView(m)])).toEqual([['m1', 'running'], ['m2', 'stopped']])
  expect(o.rebriefed).toEqual([['m1:구례 산수유 축제 찾아줘']])
})

test('a replace row with no brief names a part to take off: the part it names by teammate or by label stops, the others go on, and nothing new starts', async () => {
  const o = await office()
  await o.assign({ ask: '주말 나들이', parts: [{ who: '지민', covers: '수목원 입장료', brief: '수목원 입장료 알아봐 줘' }, { who: '서연', covers: '기차 시간', brief: '춘천 가는 기차 시간 알아봐 줘' }, { covers: '닭갈비 골목', brief: '닭갈비 골목 가게 알아봐 줘' }] })
  for (const m of o.task.team!.members) m.state = 'working'
  o.steerable(true)
  expect(facts(await o.steer({ ask: '주말 나들이, 수목원은 빼고', replace: [{ who: '지민' }] })).takenOff).toHaveLength(1)
  expect(o.task.team!.members.map(m => m.state)).toEqual(['released', 'working', 'working'])
  expect(facts(await o.steer({ ask: '주말 나들이, 닭갈비도 빼고', replace: [{ covers: '닭갈비 골목' }] })).takenOff).toHaveLength(1)
  expect(o.task.team!.members.map(m => m.state)).toEqual(['released', 'working', 'released'])
  expect(o.task.team!.members).toHaveLength(3)
})

test('steer keeps add and replace apart: an added row always starts a new part and never stands in for a working part that replace names or takes off', async () => {
  const o = await office()
  await o.assign({ ask: '동해안 카페', parts: [{ brief: '강릉 카페 찾아줘' }, { brief: '속초 카페 찾아줘' }, { brief: '삼척 카페 찾아줘' }] })
  for (const m of o.task.team!.members) m.state = 'working'
  o.steerable(true)
  expect(facts(await o.steer({ ask: '동해안 카페, 강릉 대신 양양', job: 'm1', replace: [], add: [{ brief: '양양 카페 찾아줘' }] }))).toMatchObject({ started: [{ part: expect.any(String) }], takenOff: [expect.any(String)] })
  expect(facts(await o.steer({ ask: '동해안 카페, 속초는 바다뷰, 고성도', job: 'm2', replace: [{ brief: '속초 바다뷰 카페 찾아줘' }], add: [{ brief: '고성 카페 찾아줘' }] }))).toMatchObject({ started: [{ part: expect.any(String) }], changedInPlace: [expect.any(String)] })
  expect(facts(await o.steer({ ask: '동해안 카페, 서연도 묵호 맡아', add: [{ who: '서연', brief: '묵호 카페 찾아줘' }] })).started).toEqual([{ who: '서연', part: expect.any(String) }])
  expect(facts(await o.steer({ ask: '동해안 카페, 울진도', add: [{ brief: '울진 카페 찾아줘' }] })).started).toHaveLength(1)
  expect(o.task.team!.members.map(m => [m.id, m.state, m.brief])).toEqual([
    ['m1', 'released', '강릉 카페 찾아줘'],
    ['m2', 'working', '속초 바다뷰 카페 찾아줘'],
    ['m3', 'working', '삼척 카페 찾아줘'],
    ['m4', 'hired', '양양 카페 찾아줘'],
    ['m5', 'hired', '고성 카페 찾아줘'],
    ['m6', 'hired', '묵호 카페 찾아줘'],
    ['m7', 'hired', '울진 카페 찾아줘'],
  ])
  expect(o.rebriefed).toEqual([['m2:속초 바다뷰 카페 찾아줘']])
})

test('steer changes handed-off work that is still running even after its turn ended: a new name joins it, a taken-off part keeps no result', async () => {
  const o = await office()
  await o.assign({ ask: '광주, 전주 맛집', parts: [{ who: '지민', covers: '광주 맛집', brief: '광주 맛집 찾아줘' }, { who: '서연', covers: '전주 맛집', brief: '전주 맛집 찾아줘' }] })
  o.task.state = 'waiting'
  for (const m of o.task.team!.members) { m.state = 'working'; m.result = '반쯤 찾은 목록' }
  o.steerable(true)
  expect(facts(await o.steer({ ask: '광주, 여수 맛집', job: '전주 맛집', replace: [{ who: '하린', covers: '여수 맛집', brief: '여수 맛집 찾아줘' }] }))).toEqual({ started: [{ who: '하린', part: '여수 맛집' }], addedToTeam: ['하린'], takenOff: ['전주 맛집'], ...RUNS })
  expect(o.tool.closes).toBeUndefined()
  expect(o.task.team!.ask).toBe('광주, 전주 맛집\n광주, 여수 맛집')
  const members = o.task.team!.members
  expect(members.map(m => [m.role, m.title, m.state, !!m.background])).toEqual([['지민', '광주 맛집', 'working', true], ['서연', '전주 맛집', 'released', true], ['하린', '여수 맛집', 'hired', true]])
  expect(members[1]).toMatchObject({ review: { ok: false, note: TAKEN_OFF } })
  expect(members[1]!.result).toBeUndefined()
  expect(o.later.at(-1)).toEqual(['m3'])
  expect(o.task.state).toBe('waiting')
})

test('steer never starts work of its own: with nothing handed off still running, or a stop that matches no running part, it changes nothing and says why', async () => {
  const o = await office()
  expect(JSON.parse(await o.steer({ ask: '울산 날씨', job: '울산 날씨', add: [{ who: '지민', brief: '울산 날씨' }] }))).toEqual({ started: [], refused: [{ reason: 'no-open-job' }] })
  expect(o.task.team).toBeUndefined()
  await o.assign({ ask: '울산 날씨', parts: [{ who: '지민', brief: '울산 날씨' }] })
  for (const m of o.task.team!.members) m.state = 'working'
  o.steerable(true)
  expect(JSON.parse(await o.steer({ ask: '창원 날씨', job: '김해', replace: [{ who: '서연', brief: '창원 날씨' }] }))).toEqual({ started: [], refused: [{ reason: 'no-such-part', named: '김해', running: '지민 (울산 날씨)' }] })
  expect(JSON.parse(await o.steer({ ask: '창원 날씨', job: '마산', add: [{ who: '서연', brief: '창원 날씨' }] }))).toEqual({ started: [], refused: [{ reason: 'no-such-part', named: '마산', running: '지민 (울산 날씨)' }] })
  expect(JSON.parse(await o.steer({ ask: '창원 날씨', job: '울산 날씨' }))).toEqual({ started: [], refused: [{ reason: 'nothing-to-change' }] })
  expect(JSON.parse(await o.steer({ ask: '날씨는 됐어', replace: [] }))).toEqual({ started: [], refused: [{ reason: 'replace-names-no-part', running: '지민 (울산 날씨)' }] })
  expect(JSON.parse(await o.steer({ ask: '창원 날씨', job: '울산 날씨', add: [{ who: '서연', topic: '창원 날씨' }] }))).toEqual({ started: [], refused: [{ reason: 'no-brief' }] })
  expect(o.task.team!.members.map(m => [m.title, m.state])).toEqual([['울산 날씨', 'working']])
})

test('a change that would go past the job\'s hire cap is refused before the new name joins the team', async () => {
  const o = await office()
  await o.assign({ ask: '속초, 강릉 숙소', parts: [{ who: '지민', covers: '속초 숙소', brief: '속초 숙소 찾아줘' }, { who: '서연', covers: '강릉 숙소', brief: '강릉 숙소 찾아줘' }] })
  for (const m of o.task.team!.members) m.state = 'working'
  for (const [n, to] of ['지민', '서연', '지민', '서연'].entries()) expect((await sendPeer(o.paths, { task: o.task, part: { id: `x${n}`, brief: `다른 숙소 ${n}` }, from: { id: o.chief.id, name: '엔그램' }, to: { id: (await o.named(to))!.id, name: to } })).ok).toBe(true)
  o.steerable(true)
  expect(facts(await o.steer({ ask: '양양 숙소도', job: '속초 숙소', add: [{ who: '태오', brief: '양양 숙소 찾아줘' }] }))).toEqual({ started: [], refused: [{ who: '태오', reason: 'open-limit' }] })
  expect(await o.named('태오')).toBeUndefined()
  expect(o.later).toHaveLength(1)
  expect(o.task.team!.members.map(m => [m.title, m.state])).toEqual([['속초 숙소', 'working'], ['강릉 숙소', 'working']])
})

test('a replacement with no part named swaps out every part of the one running job, finished ones too, so the old scope leaves no words in its one result', async () => {
  const o = await office()
  await o.assign({ ask: '울릉도 배편 시간', parts: [{ who: '지민', brief: '포항-울릉도 배편 시간 찾아줘' }, { who: '서연', brief: '강릉-울릉도 배편 시간 찾아줘' }] })
  o.finish(['m1'])
  o.task.team!.members[1]!.state = 'working'
  o.steerable(true)
  expect(o.task.team!.members[0]!.result).toContain('지민 결과')
  expect(facts(await o.steer({ ask: '울릉도 말고 독도 배편 시간', replace: [{ who: '지민', brief: '울릉도-독도 배편 시간 찾아줘' }] }))).toEqual({ started: [{ who: '지민', part: '울릉도-독도 배편 시간 찾기' }], takenOff: ['포항-울릉도 배편 시간 찾기', '강릉-울릉도 배편 시간 찾기'], ...RUNS })
  expect(o.task.team!.ask).toBe('울릉도 배편 시간\n울릉도 말고 독도 배편 시간')
  expect(o.task.team!.members.map(m => [m.title, m.state])).toEqual([['포항-울릉도 배편 시간 찾기', 'released'], ['강릉-울릉도 배편 시간 찾기', 'released'], ['울릉도-독도 배편 시간 찾기', 'hired']])
  o.finish(['m3'])
  const { backs } = card(o.task)
  expect(backs.map(one => one.who)).toEqual(['지민'])
  expect(JSON.stringify(backs)).not.toMatch(/포항|강릉/)
})

test('with two jobs running, a change that names neither is refused and changes nothing', async () => {
  const o = await office()
  await o.assign({ ask: '제주 렌터카', parts: [{ who: '지민', brief: '제주 렌터카 요금' }] })
  for (const m of o.task.team!.members) m.state = 'working'
  const job = (parts: TeamMember[]) => ({ parts, change: async <T>(work: (task: DelegatedTask) => T) => work(o.task), later: async () => undefined, release: async () => undefined, steerable: () => true, rebrief: () => undefined, tell: async () => [] })
  const tool = steerTool(o.paths, { change: async work => work(o.task, []), release: async () => undefined, later: async () => undefined, running: async () => [job(o.task.team!.members), job([{ ...o.task.team!.members[0]!, id: 'm9', title: '부산 렌터카 요금' }])], ...peerEnds(o.paths, o.task), job: () => ({ change: async work => work(o.task, []), later: async () => undefined }) }, o.changed)
  expect(JSON.parse(await tool.run({ ask: '렌터카 말고 택시', replace: [] }, { task: '' }))).toEqual({ started: [], refused: [{ reason: 'replace-names-no-part', running: '지민 (제주 렌터카 요금)' }] })
  expect(o.task.team!.members.map(m => m.state)).toEqual(['working'])
})

test('a change that names no part of the running job is refused before anyone new joins the team', async () => {
  const o = await office()
  await o.assign({ ask: '한강 야경 명소, 자전거 대여소', parts: [{ who: '지민', brief: '야경 명소' }, { who: '서연', brief: '자전거 대여소' }] })
  for (const m of o.task.team!.members) m.state = 'working'
  o.steerable(true)
  expect(JSON.parse(await o.steer({ ask: '한강 캠핑장', job: '수영장', replace: [{ who: '유나', brief: '한강 캠핑장 찾아줘' }] }))).toEqual({ started: [], refused: [{ reason: 'no-such-part', named: '수영장', running: '지민 (야경 명소); 서연 (자전거 대여소)' }] })
  expect(await o.named('유나')).toBeUndefined()
  expect(o.task.team!.members.map(m => [m.title, m.state])).toEqual([['야경 명소', 'working'], ['자전거 대여소', 'working']])
})

test('assign runs each agent as a member of their own, adds an unknown name on the spot, and the one result step gets each part under its teammate', async () => {
  const o = await office()
  const said = facts(await o.assign({ ask: '노션, 슬랙, 리니어 신기능', parts: [{ who: '지민', brief: '노션 신기능' }, { who: '서연', brief: '슬랙 신기능' }, { who: '도윤', brief: '리니어 신기능' }] }))
  const lee = (await o.named('도윤'))!
  expect(lee.label).toBe('리니어 신기능')
  expect(said).toEqual({ started: [{ who: '지민', part: '노션 신기능' }, { who: '서연', part: '슬랙 신기능' }, { who: '도윤', part: '리니어 신기능' }], addedToTeam: ['도윤'], ...RUNS })
  o.finish(o.later.at(-1)!)
  const back = card(o.task)
  expect(back.ask).toBe('노션, 슬랙, 리니어 신기능')
  expect(back.backs.map(r => [r.who, r.part, r.state, r.result])).toEqual([['지민', '노션 신기능', 'done', '지민 결과 https://example.com/m1'], ['서연', '슬랙 신기능', 'done', '서연 결과 https://example.com/m2'], ['도윤', '리니어 신기능', 'done', '도윤 결과 https://example.com/m3']])
  expect(o.task.team!.members.map(m => [m.botId === (m.role === '도윤' ? lee.id : m.botId), m.lookup, m.state, m.background])).toEqual([[true, true, 'done', true], [true, true, 'done', true], [true, true, 'done', true]])
  expect(o.task.team!.members[0]!.botId).toBe((await o.named('지민'))!.id)
  expect(o.tool.closes).toBeUndefined()
  const making = await office()
  facts(await making.assign({ ask: '노션 신기능 표, 슬랙 신기능', parts: [{ who: '지민', brief: '노션 신기능 표로 저장', make: true }, { who: '서연', brief: '슬랙 신기능' }] }))
  expect(making.task.team!.members.map(m => [m.role, m.lookup, m.make])).toEqual([['지민', undefined, true], ['서연', true, undefined]])
  making.finish(making.later.at(-1)!)
  const out = card(making.task)
  expect(out.backs.map(r => [r.who, r.state])).toEqual([['지민', 'ended:no-result'], ['서연', 'done']])
  expect(out.backs[1]!.result).toContain('https://example.com/m2')
  const step = continuationPrompt(making.task, 'report')
  expect(step).toContain('not how it was made')
  expect(step).toContain('its source link')
  expect(MEMBER_BLOCKED.test('assign')).toBe(true)
  noLane()
})

test('assign answers with what started as facts, never closes the turn, and leaves the work running in the background', async () => {
  const o = await office()
  expect(facts(await o.assign({ ask: '다음 달 대전 IT 모임 날짜', parts: [{ who: '지민', brief: '다음 달 대전 IT 모임 날짜 정리' }] }))).toEqual({ started: [{ who: '지민', part: '다음 달 대전 IT 모임 날짜 정리' }], ...RUNS })
  expect(o.tool.closes).toBeUndefined()
  expect(o.later).toEqual([['m1']])
  expect(o.task.team!.members[0]).toMatchObject({ background: true, state: 'hired', role: '지민' })
  o.finish(['m1'])
  expect(facts(await o.assign({ ask: '조사하고 홍보 문구 3개', parts: [{ who: '지민', brief: '조사' }], then: { who: '서연', brief: '홍보 문구 3개' } }))).toEqual({ started: [{ who: '지민', part: '조사', thenTo: '서연' }], ...RUNS })
  expect(o.task.team!.members[1]!.then).toEqual({ botId: (await o.named('서연'))!.id, who: '서연', brief: '홍보 문구 3개' })
})

test('a part that ended with no accepted hand-back is said as unfinished, and an agent who needs the person is asked up', async () => {
  const failing = await office(member => member.role === '서연' ? { answer: '', error: 'no source' } : { answer: `${member.role} 결과 https://example.com/a` })
  await failing.assign({ ask: 'a, b', parts: [{ who: '지민', brief: 'a' }, { who: '서연', brief: 'b' }] })
  failing.finish(failing.later.at(-1)!)
  const out = card(failing.task)
  expect(out.backs.map(r => [r.who, r.state])).toEqual([['지민', 'done'], ['서연', 'ended:no-result']])
  expect(out.backs[0]!.result).toBe('지민 결과 https://example.com/a')
  expect(continuationPrompt(failing.task, 'report')).toContain('what was handed back, crediting each named teammate or friend by name, not how it was made')
  expect(failing.task.team!.members.map(m => [m.state, m.unfinished, m.result])).toEqual([['done', undefined, '지민 결과 https://example.com/a'], ['done', true, undefined]])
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
  expect(o.task.team!.members[0]).toMatchObject({ lookup: true, title: '홍보 문구 3개', background: true, givenBy: { task: earlier.id, part: 'm1' } })
  o.finish(o.later.at(-1)!)
  expect(card(o.task).backs.map(r => [r.who, r.state, r.result])).toEqual([['서연', 'done', '서연 결과 https://example.com/m1']])
  expect(continuationPrompt(o.task, 'report')).toContain('Write the one result from the ask card')
  expect(o.task.team!.members[0]!.lookup).toBe(true)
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

test('a finished job is remembered and leaves the conversation to the hand-off record', async () => {
  const o = await office()
  const { appendBotTurn } = await import('../src/bots.js')
  const kim = (await o.named('지민'))!, at = '2026-11-16T02:59:00.000Z'
  await appendBotTurn(o.paths, kim.id, { role: 'user', text: '내 질문', at })
  await employeeWriteBack(o.paths, { botId: kim.id, brief: '노션 조사', result: '노션 결과' }, new Date('2026-11-16T03:00:00.000Z'))
  expect((await loadBotMemory(o.paths, kim.id)).facts).toHaveLength(1)
  await appendBotTurn(o.paths, kim.id, { role: 'assistant', text: '내 답', at })
  expect((await readBotTranscript(o.paths, kim.id)).map(turn => [turn.role, turn.text])).toEqual([['user', '내 질문'], ['assistant', '내 답']])
})

test('a part addressed to the room\'s own bot is refused as its own row and the other rows of the same call still start; alone it starts nothing and brings nobody back', async () => {
  const o = await office()
  await o.run({ remove: ['서연'] })
  expect(facts(await o.assign({ ask: '혼자', parts: [{ who: '엔그램', brief: 'b' }] }))).toEqual({ started: [], refused: [{ who: '엔그램', reason: 'self' }] })
  expect(o.task.team).toBeUndefined()
  expect(o.later).toEqual([])
  expect(await o.named('서연')).toBeUndefined()
  const out = facts(await o.assign({ ask: '봄 소풍 갈 곳을 각자 하나씩', parts: [{ who: '지민', covers: '지민이 고른 곳' }, { who: '엔그램', covers: '내가 고른 곳' }, { who: '서연', covers: '서연이 고른 곳' }] }))
  expect(out.started).toEqual([{ who: '지민', part: '지민이 고른 곳' }, { who: '서연', part: '서연이 고른 곳' }])
  expect(out.refused).toEqual([{ who: '엔그램', reason: 'self' }])
  expect(o.task.team!.members.map(m => m.role)).toEqual(['지민', '서연'])
  expect(await o.named('서연')).toBeDefined()
})

test('a part whose teammate is written as the word for an unnamed helper is an unnamed helper\'s part, and no bot by that word joins the team', async () => {
  const o = await office()
  const out = facts(await o.assign({ ask: '김장 재료 시세', parts: [{ who: 'Helper', covers: '배추 시세' }, { who: '지민', covers: '고춧가루 시세' }] }))
  expect(out.started).toEqual([{ part: '배추 시세' }, { who: '지민', part: '고춧가루 시세' }])
  expect(out.addedToTeam).toBeUndefined()
  expect(await o.named('Helper')).toBeUndefined()
  expect(await o.named('helper')).toBeUndefined()
  expect(o.task.team!.members.map(m => m.botId ? m.role : '')).toEqual(['', '지민'])
})

test('a teammate taken off earlier and named in assign is back on the team with their own memory and voice and has the part, so a line said before the call holds', async () => {
  const o = await office()
  const before = (await o.named('서연'))!
  await o.run({ remove: ['서연'] })
  expect(facts(await o.assign({ ask: '도서관 두 곳 휴관일', parts: [{ who: '서연', brief: '중앙도서관 이번 달 휴관일 찾아줘' }, { who: '지민', brief: '시립도서관 이번 달 휴관일 찾아줘' }] }))).toEqual({ started: [{ who: '서연', part: '중앙도서관 이번 달 휴관일 찾기' }, { who: '지민', part: '시립도서관 이번 달 휴관일 찾기' }], addedToTeam: ['서연'], ...RUNS })
  const back = (await o.named('서연'))!
  expect(back.id).toBe(before.id)
  expect(back.purpose).toBe(before.purpose)
  expect(o.task.team!.members.map(m => [m.role, m.botId])).toEqual([['서연', before.id], ['지민', (await o.named('지민'))!.id]])
  expect(o.later).toHaveLength(1)
})

test('a call that could start nothing comes back as facts with nothing started and a reason code, never as a thrown sentence: too many or no parts, no brief, a hand-over to the giver, a build with no job', async () => {
  const o = await office()
  const five = Array.from({ length: 5 }, (_, n) => ({ who: '지민', brief: `온천 ${n + 1}번 요금` }))
  const none = (reason: string, more: Record<string, unknown> = {}) => ({ started: [], refused: [{ reason, ...more }] })
  expect(facts(await o.assign({ ask: '온천 요금', parts: five }))).toEqual(none('parts-count', { min: 1, max: 4 }))
  expect(facts(await o.assign({ ask: '온천 요금', parts: [] }))).toEqual(none('parts-count', { min: 1, max: 4 }))
  expect(facts(await o.assign({ ask: '온천 요금', parts: [{ who: '지민', brief: ' ' }] }))).toEqual(none('no-brief'))
  expect(facts(await o.assign({ ask: '온천 요금', parts: [{ brief: '노천탕 요금' }], then: { who: '서연', brief: '한 줄 소개' } }))).toEqual(none('then-needs-after'))
  expect(facts(await o.assign({ ask: '온천 요금', parts: [{ who: '서연', brief: '노천탕 요금' }], then: { who: '서연', brief: '한 줄 소개' } }))).toEqual(none('then-same-teammate', { who: '서연' }))
  o.steerable(true)
  expect(facts(await o.steer({ ask: '온천 요금', add: five }))).toEqual(none('parts-count', { min: 1, max: 4 }))
  const build = companyTools.buildTool({ change: async work => work(o.task, []), later: async () => undefined, running: async () => [] })
  expect(facts(await build.run({ what: '  ' }, { task: '' }))).toEqual(none('no-what'))
  expect(o.task.team?.members ?? []).toEqual([])
  expect(o.later).toEqual([])
})

test('every refusal assign can give leaves the team, the removed teammates and the jobs as they were', async () => {
  const cases: { why: string; setup?: (o: Awaited<ReturnType<typeof office>>) => void; args: Record<string, unknown>; steer?: true }[] = [
    { why: 'own bot', args: { ask: '꽃집, 빵집', parts: [{ who: '엔그램', brief: '시장 빵집 영업시간' }] } },
    { why: 'source not on the team', args: { ask: '서연이 하던 걸로 포스터 문구', then: { who: '하린', brief: '포스터 문구 한 줄', after: '서연' } } },
    { why: 'source has no work', args: { ask: '지민이 한 걸로 안내문', then: { who: '서연', brief: '안내문 두 줄 쓰기', after: '지민' } } },
    { why: 'source has no work, new recipient', args: { ask: '지민이 한 걸로 안내문', then: { who: '하린', brief: '안내문 두 줄 쓰기', after: '지민' } } },
    { why: 'job limit', setup: o => { o.task.turns = 999 }, args: { ask: '수영장 휴장일', parts: [{ who: '서연', brief: '구민 수영장 휴장일' }, { who: '하린', brief: '시립 수영장 휴장일' }] } },
    { why: 'job limit with only teammates on the team', setup: o => { o.task.turns = 999 }, args: { ask: '수영장 휴장일', parts: [{ who: '지민', brief: '구민 수영장 휴장일' }] } },
    { why: 'no running job', setup: o => { o.task.state = 'waiting' }, args: { ask: '전시 일정', parts: [{ who: '서연', brief: '미술관 전시 일정' }] } },
    { why: 'no running job for a hand-over', setup: o => { o.task.state = 'waiting' }, args: { ask: '전시 일정', parts: [{ who: '지민', brief: '미술관 전시 일정' }], then: { who: '서연', brief: '전시 소개 한 줄', after: '지민' } } },
    { why: 'missing brief', args: { ask: '전시', parts: [{ who: '서연', brief: '' }] } },
    { why: 'then without who', args: { ask: '전시', parts: [{ who: '서연', brief: '미술관 전시 일정' }], then: { who: '', brief: '소개 한 줄' } } },
    { why: 'then without after', args: { ask: '전시', parts: [{ brief: '미술관 전시 일정' }], then: { who: '서연', brief: '소개 한 줄' } } },
    { why: 'hand-over to a removed teammate when the job is out of steps', setup: o => { o.holding(true); o.task.turns = 999 }, args: { ask: '지민이 하던 꽃시장 조사로 지도 설명', then: { who: '서연', brief: '꽃시장 지도 설명 두 줄', after: '지민' } } },
    { why: 'hand-over to a new teammate when the job is out of steps', setup: o => { o.holding(true); o.task.turns = 999 }, args: { ask: '지민이 하던 꽃시장 조사로 지도 설명', then: { who: '하린', brief: '꽃시장 지도 설명 두 줄', after: '지민' } } },
    { why: 'steer with nothing running', args: { ask: '전시', job: '전시 일정', add: [{ who: '서연', brief: '박물관 전시 일정' }] }, steer: true },
  ]
  for (const one of cases) {
    const o = await office()
    await o.run({ remove: ['서연'] })
    one.setup?.(o)
    const { listTasks } = await import('../src/delegated-tasks.js')
    const state = async () => JSON.stringify([(await loadBots(o.paths)).map(bot => [bot.id, bot.name, bot.label]), (await loadArchivedBots(o.paths)).map(bot => bot.id), (await listTasks(o.paths)).map(t => [t.id, t.state, t.team]), o.task.team ?? null, o.later, o.away])
    const before = await state(), calls = o.changed.mock.calls.length
    const call = one.steer ? o.steer : o.assign
    expect(facts(await call(one.args)), one.why).toMatchObject({ started: [], refused: [expect.anything()] })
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
  o.away.team!.hires = TEAM_MAX_HIRES
  const out = facts(await o.assign({ ask: '지민이 보고 있는 야시장 정보로 방문 순서 짜기', then: { who: '하린', brief: '야시장 방문 순서 세 줄', after: '지민' } }))
  expect(out).toEqual({ started: [], addedToTeam: ['하린'], handsOverWhenDone: [{ from: '지민', to: '하린' }] })
  expect(o.away.team!.hires).toBe(TEAM_MAX_HIRES)
  const kim = o.away.team!.members[0]!
  expect(kim.then).toMatchObject({ who: '하린', botId: (await o.named('하린'))!.id })
  settleMember(kim, backed(kim, { answer: '야시장 세 곳 https://night.example/markets' }), '2026-11-16T02:00:00.000Z')
  const id = chainPart(o.away, { ...kim, then: kim.then! }, '2026-11-16T02:00:01.000Z')
  expect(o.away.team!.hires).toBe(TEAM_MAX_HIRES)
  const next = o.away.team!.members.find(m => m.id === id)!
  expect(next).toMatchObject({ role: '하린', background: true, givenBy: { task: o.away.id, part: kim.id }, sessionKey: '', peer: { inbox: `peer:${o.away.id}:${id}` } })
  expect(handedFrom(next.brief)).toMatchObject({ from: '지민', result: JSON.stringify(kim.handBack) })
  settleMember(next, backed(next, { answer: '1. 남문 야시장 2. 중앙 야시장 3. 강변 야시장' }), '2026-11-16T02:01:00.000Z')
  expect(card(o.away).backs.map(r => [r.who, r.state])).toContainEqual(['하린', 'done'])
  expect(continuationPrompt(o.away, 'report')).toContain('강변 야시장')
})

test('a source that finishes while assign brings someone back hands over that finished work at once, and one that stops with nothing says so; nothing is undone', async () => {
  const o = await office()
  await o.run({ remove: ['서연'] })
  o.holding(true)
  const kim = o.away.team!.members[0]!
  o.duringAttach(() => { settleMember(kim, backed(kim, { answer: '수목원 두 곳 https://arboretum.example/list' }), '2026-11-16T02:00:00.000Z') })
  const out = facts(await o.assign({ ask: '지민이 찾던 수목원으로 소풍 안내', then: { who: '서연', brief: '소풍 안내 두 줄', after: '지민' } }))
  expect(out).toEqual({ started: [], addedToTeam: ['서연'], handsOverWhenDone: [{ from: '지민', to: '서연' }] })
  expect(await o.named('서연')).toBeDefined()
  const next = o.away.team!.members.find(m => m.role === '서연')!
  expect(handedFrom(next.brief)).toMatchObject({ from: '지민', result: JSON.stringify(kim.handBack) })
  expect(next.givenBy).toEqual({ task: o.away.id, part: kim.id, botId: kim.botId })
  expect(o.later.at(-1)).toEqual([next.id])
  expect(o.away.team!.hires).toBe(1)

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
  expect(outs.filter(one => one.handsOverWhenDone).length).toBe(2)
  expect(outs.filter(one => one.refused).length).toBe(0)
  expect(away.hires).toBe(TEAM_MAX_HIRES - 1)
  expect(away.members.filter(m => m.then).length).toBe(2)
  const again = facts(await o.assign({ ask: '지민 걸로 한 번 더', then: { who: '도윤', brief: '또 다른 문구', after: '지민' } }))
  expect(again.handsOverWhenDone).toBeUndefined()
  expect(away.members.filter(m => m.then).length).toBe(2)

  o.holding(false)
  o.task.team = { members: [], hires: 0, maxHires: TEAM_MAX_HIRES, maxDepth: 2, big: false }
  for (const [n, to] of ['하린', '도윤', '하린', '도윤', '하린'].entries()) expect((await sendPeer(o.paths, { task: o.task, part: { id: `x${n}`, brief: `먼저 맡긴 일 ${n}` }, from: { id: o.chief.id, name: '엔그램' }, to: { id: (await o.named(to))!.id, name: to } })).ok).toBe(true)
  const parts = await Promise.all([
    o.assign({ ask: '동물원 휴무', parts: [{ who: '지민', brief: '어린이대공원 휴무일' }] }),
    o.assign({ ask: '식물원 휴무', parts: [{ who: '서연', brief: '서울식물원 휴무일' }] }),
  ]).then(all => all.map(facts))
  expect(parts.filter(one => one.started.length).length).toBe(1)
  expect(parts.filter(one => one.refused).map(one => one.refused![0]!.reason)).toEqual(['open-limit'])
  expect(o.task.team.hires).toBe(0)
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
  expect(continuationPrompt(p.away, 'report')).toMatch(/- 지민 \[ended without a result: it hit an error; nobody is working on it\] → 서연 \[not started\]/)
})

test('a finished job is written to the agent\'s own conversation, their memory and the one team record', async () => {
  const o = await office()
  const kim = (await o.named('지민'))!
  await employeeWriteBack(o.paths, { botId: kim.id, brief: '노션 신기능 조사', result: '노션이 AI 회의록을 추가했습니다. https://notion.so/releases' }, new Date('2026-11-16T03:00:00.000Z'))
  expect(await readBotTranscript(o.paths, kim.id)).toEqual([])
  const line = '노션 신기능 조사 → 노션이 AI 회의록을 추가했습니다. (지민, 2026-11-16)'
  expect((await loadBotMemory(o.paths, kim.id)).facts.map(fact => fact.text)).toEqual([line])
  expect((await loadBotMemory(o.paths, TEAM_MEMORY)).facts.map(fact => fact.text)).toEqual([line])
  await employeeWriteBack(o.paths, { botId: kim.id, brief: '슬랙 조사', result: '가'.repeat(400) }, new Date('2026-11-16T04:00:00.000Z'))
  const long = (await loadBotMemory(o.paths, kim.id)).facts[1]!.text
  expect(long.length).toBeLessThanOrEqual(160)
  expect(long.endsWith('(지민, 2026-11-16)')).toBe(true)
  const memory = memoryBlock(await loadBotMemory(o.paths, PERSON_MEMORY), await loadBotMemory(o.paths, kim.id), '', new Date('2026-11-16T05:00:00.000Z'))
  const note = `${whoLine({ name: kim.name, role: kim.label! })}\n${memory}`
  const mate = await teammateOf(o.paths, kim.id, '', new Date('2026-11-16T05:00:00.000Z')), me = { role: '지민', brief: '리니어 조사' } as TeamMember
  const peerNote = `${peerPersona(me.role, mate).who}\n${memberTask(me, '경쟁사 조사', undefined, new Date('2026-11-16T05:00:00.000Z'), mate)}`
  expect(peerNote).toContain('You are 지민, 리서치 담당, on this person\'s team.')
  expect(peerNote).toContain('What the person said to the team earlier.')
  expect(peerNote).toContain('노션 신기능 조사 →')
  expect(peerNote.match(/You are /g)).toHaveLength(1)
  expect(peerNote).not.toMatch(/employee|company|chief of staff|boss/i)
  expect(note).toContain('You are 지민, a capable, friendly colleague on this person\'s team, talking with them on a messenger. 리서치 담당 is your work, not a limit on what you talk about.')
  expect(note).toContain('What the person said to the team earlier.')
  expect(note).toContain('노션 신기능 조사 →')
  expect(note.match(/You are /g)).toHaveLength(1)
  expect(note).not.toMatch(/employee|company|chief of staff|boss/i)
  await writeFile(join(o.paths.cache, 'sidebar-layout.json'), JSON.stringify({ chat: { folders: [{ id: 'f1', name: '마케팅팀' }], items: [{ id: kim.id, folder: 'f1' }] }, routine: { folders: [], items: [] } }))
  await employeeWriteBack(o.paths, { botId: kim.id, brief: '리니어 조사', result: '결과' }, new Date('2026-11-16T06:00:00.000Z'))
  expect((await loadBotMemory(o.paths, TEAM_MEMORY)).facts).toHaveLength(3)
  expect((await loadBotMemory(o.paths, '_team-f1')).facts).toEqual([])
})

const part = (id: string, role: string, brief: string, rest: Partial<TeamMember> = {}): TeamMember => ({ id, parentId: null, depth: 1, role, brief, botId: `bot-${id}`, lookup: true, state: 'done', sessionKey: `s-${id}`, hiredAt: '', ...rest })

test('the hand-back holds one report per agent with their words and their link, and a part that failed is in it as failed', () => {
  const bread = part('m1', '하늘', '밀밭 빵집 개점일 알아봐', { title: '빵집', result: `밀밭 빵집은 3월 4일에 문을 열어요. ${BAKERY}`, sources: [BAKERY], review: { ok: true, note: 'auto' } })
  const trail = part('m2', '보람', '둘레길 통제 구간 알아봐', { title: '둘레길', state: 'failed', result: 'Failed: it ended without an answer.' })
  expect(handed([bread, trail]).parts).toEqual([{ who: '하늘', part: '빵집', state: 'done', result: bread.result, sources: [BAKERY] }, { who: '보람', part: '둘레길', state: 'ended:error', result: trail.result }])
})

test('one agent\'s background result is handed back as they wrote it, and a hand-off brief keeps the facts it was made from', () => {
  const words = `여객선 첫 배는 아침 6시 40분이에요. ${FERRY}`
  expect(card(teamTask([part('m1', '하늘', '여객선 첫 배 시간', { background: true, result: words })])).backs).toEqual([{ who: '하늘', state: 'done', result: words }])
  expect(handedFrom(handoffBrief('안내판 글귀 하나 지어', '하늘', words, '여객선 첫 배 시간'))).toEqual({ brief: '안내판 글귀 하나 지어', from: '하늘', job: '여객선 첫 배 시간', result: words })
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
  expect(note).toContain('- 지민 (리서치 담당). Last finished: 캠핑장 예약 가능한 날 모으기')
  expect(note).toContain('캠핑장 예약 가능한 날 모으기')
  expect(note).toContain('- 서연 (카피 담당)')
  expect(note).not.toContain('말투')
  expect(Object.keys(companyTools)).not.toContain('aboutEmployee')
})

import stored from './fixtures/stack2-team.json' with { type: 'json' }
const c3 = stored.c3.members as TeamMember[], c5 = stored.c5.members as TeamMember[]


test('the results as they were stored reach the lead whole: every teammate\'s words and pages, and the voice rule asks for no account of the looking', () => {
  const out = handed(c3)
  expect(out.parts.map(r => r.result ?? '')).toEqual(c3.map(m => m.result ?? ''))
  expect(out.parts.map(r => r.sources ?? [])).toEqual(c3.map(m => m.sources ?? []))
  expect(handed(c5).parts[0]!.result).toBe(c5[0]!.result)
  expect(openRuleLines().join('\n')).toContain(SPEAK_RULE)
  expect(promptParts({ desktop: false }).speak).toBe(SPEAK_RULE)
  expect(promptParts({ desktop: false }, { who: 'You are 하늘.', rule: '' }).speak).toBe('')
})

test('no writer pass follows the lead: its merged draft, table and link included, is the answer byte for byte', async () => {
  const draft = `빵집이랑 둘레길 소식 모아 왔어요.\n\n| 항목 | 내용 |\n|---|---|\n| 빵집 | 3월 4일 개점 [밀밭 빵집](${BAKERY}) |\n| 둘레길 | 2구간 통제 [공원 공지](${TRAIL}) |`
  expect(await posted(draft, '빵집 개점일이랑 둘레길 통제 구간 표로 알려줘')).toBe(draft)
  expect(Object.keys(companyTools).filter(name => /report|answer|hand|summary/i.test(name)).sort()).toEqual(['ANSWERS_ITSELF', 'handedFrom', 'handoffBrief'])
})

test('a hand-off in the background: while the receiver works the giver is handed back with the receiver still at work, then both done, and a part that asks the person is left to the lead', () => {
  const giver = part('m1', '하늘', '도서관 개관 시간 알아봐', { background: true, result: `새 도서관은 평일 9시에 열어요. ${LIBRARY}`, then: { botId: 'bot-m2', who: '보람', brief: '안내 문구 두 줄 써' } })
  const receiver = part('m2', '보람', handoffBrief('안내 문구 두 줄 써', '하늘', giver.result!, giver.brief), { background: true, lookup: true, state: 'working', givenBy: { task: 'job', part: 'm1' } })
  expect(card(teamTask([giver, receiver])).backs.map(r => [r.who, r.state])).toEqual([['하늘', 'done'], ['보람', 'working']])
  const lines = '평일 아침 9시, 새 도서관이 문을 열어요\n퇴근길에도 들르세요'
  expect(card(teamTask([giver, { ...receiver, state: 'done', result: lines }])).backs.map(r => [r.who, r.result])).toEqual([['하늘', giver.result], ['보람', lines]])
  const asking = readCard(continuationPrompt(teamTask([{ ...giver, state: 'waiting' }]), 'report'))
  expect(asking.parts.map(r => [r.who, r.state, r.result])).toEqual([['하늘', 'asking', giver.result]])
  expect(asking.fact).toContain('waiting on the person\'s answer: 하늘')
})

test('a hand-back carries the pages a teammate read when their words name none', () => {
  expect(handed([part('m1', '하늘', '주말 산행 날씨', { result: '토요일 정상은 맑고 영하 2도예요.', sources: ['https://weather.example/peak'] })]).parts[0]).toEqual({ who: '하늘', state: 'done', result: '토요일 정상은 맑고 영하 2도예요.', sources: ['https://weather.example/peak'] })
})

test('a part keeps exactly the pages it handed back, in its own order: no page it only read is added and none is reordered', () => {
  const search = 'https://search.naver.com/search.naver?query=peak', page = 'https://weather.example/peak'
  const m = part('m1', '하늘', '주말 산행 날씨', { state: 'working' })
  settleMember(m, { answer: '', handBack: { items: [{ text: '토요일 정상은 맑고 영하 2도예요.', sources: [search, page] }], status: 'done' } }, '2026-11-17T03:00:00.000Z')
  expect(m.sources).toEqual([search, page])
  expect(handed([m]).parts[0]!.sources).toEqual([search, page])
})

test('assign matches the name the model passes exactly: a name with a particle is a new teammate, never the one it starts with', async () => {
  const o = await office()
  expect(facts(await o.assign({ ask: '전시 일정과 굿즈 문구', parts: [{ who: '지민', brief: '전시 일정 조사' }, { who: '지민이랑', brief: '굿즈 가격 조사' }], then: { who: '서연', brief: '굿즈 글귀 한 줄 써줘' } }))).toEqual({ started: [{ who: '지민', part: '전시 일정 조사', thenTo: '서연' }, { who: '지민이랑', part: '굿즈 가격 조사' }], addedToTeam: ['지민이랑'], ...RUNS })
  expect((await loadBots(o.paths)).map(bot => bot.name).sort()).toEqual(['서연', '엔그램', '지민', '지민이랑'])
  expect(o.task.team!.members.map(m => [m.role, m.then?.who])).toEqual([['지민', '서연'], ['지민이랑', undefined]])
  noLane()
})

test('the live team lines stop at their cap and name the rest of the team only', async () => {
  const { paths, run } = await company()
  const many = Array.from({ length: 60 }, (_, i) => ({ name: `팀원${String(i + 1).padStart(2, '0')}`, role: `연구 담당 ${'가'.repeat(40)}` }))
  await run({ add: many })
  const lines = await context(paths)
  expect(lines.length).toBeLessThanOrEqual(TEAM_LINES_CHARS + 60 * 8)
  expect(lines.split('\n').slice(0, -1).join('\n').length).toBeLessThanOrEqual(TEAM_LINES_CHARS)
  expect(lines.split('\n').at(-1)).toMatch(/^Also on the team: .*팀원60\.$/)
  for (const one of many) expect(lines).toContain(one.name)
})

test('one hand-off sentence, whoever is new and however many take a part', async () => {
  const o = await office()
  const three = { ask: 'a, b, 리니어', parts: [{ who: '지민', brief: 'a' }, { who: '서연', brief: 'b' }, { who: '도윤', brief: '리니어 조사' }] }
  const started = [{ who: '지민', part: 'a' }, { who: '서연', part: 'b' }, { who: '도윤', part: '리니어 조사' }]
  expect(facts(await o.assign(three))).toEqual({ started, addedToTeam: ['도윤'], ...RUNS })
  expect(facts(await o.assign(three))).toEqual({ started: [], refused: [{ who: '지민', part: 'a', reason: 'same-part', owner: '지민' }, { who: '서연', part: 'b', reason: 'same-part', owner: '서연' }, { who: '도윤', part: '리니어 조사', reason: 'same-part', owner: '도윤' }] })
  for (const m of o.task.team!.members) Object.assign(m, { state: 'released', finishedAt: '2026-11-16T01:00:00.000Z' })
  expect(facts(await o.assign(three))).toEqual({ started, ...RUNS })
  expect(o.task.team!.members.at(-1)).toMatchObject({ title: '리니어 조사' })
  expect(card(o.task).backs.map(r => [r.who, r.state, r.result])).toEqual([['지민', 'working', undefined], ['서연', 'working', undefined], ['도윤', 'working', undefined]])
  const later = handed([o.task.team!.members.at(-1)!, o.task.team!.members.at(-3)!])
  expect(later.parts.map(r => [r.who, r.state, r.result])).toEqual([['도윤', 'working', undefined], ['지민', 'working', undefined]])
  expect(later.parts[0]!.part).toBe('리니어 조사')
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
  expect(facts(await o.assign(hand))).toEqual({ started: [{ who: '서연', part: '안내 글귀 두 개 쓰기', from: '지민' }], ...RUNS })
  expect(o.task.team!.members[0]).toMatchObject({ role: '서연', lookup: true, background: true, title: '안내 글귀 두 개 쓰기' })
  expect(o.task.team!.members[0]).not.toHaveProperty('writer')
  expect(handedFrom(o.task.team!.members[0]!.brief)).toMatchObject({ from: '지민', job: '노션 신기능 조사', result: 'Notion Agent 개선 https://www.notion.com/releases' })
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
  expect(note).toContain(`- 지우 (리서치 담당). Last finished: ${c5[0]!.brief} (`)
  expect(note).toMatch(/- 서연 \(카피 담당\)\. Last finished: 슬랙의 이번 주 신기능 조사 \(/)
  expect(note).toMatch(/- 도윤 \(리서치 담당\)\. Last finished: 리니어의 이번 주 신기능 조사 \(/)
  expect(note).not.toMatch(/해줘|최근에 한 일:/)
  const cut = [{ ...tasks[0]!, team: { ...tasks[0]!.team, members: tasks[0]!.team.members.map((m, i) => i === 1 ? { ...m, title: '슬랙 신기능 조사' } : m) } }, tasks[1]!]
  expect(await context(c.paths, cut)).toContain('- 서연 (카피 담당). Last finished: 슬랙 신기능 조사 (')
  noLane()
})

test('work a teammate does in its own room for another bot reads as the part it serves, while it works and once it is done', async () => {
  const c = await company()
  await c.run({ add: [{ name: '보람', role: '정리 담당' }] })
  const bora = (await loadBots(c.paths)).find(bot => bot.name === '보람')!
  const part = member({ id: 'm2', botId: bora.id, role: '보람', brief: 'Put every new Figma feature from the notes into one spreadsheet with its date', title: 'Figma feature sheet', state: 'working' })
  const asked = { ...task({ id: 'job', botId: c.chief.id, state: 'running', goal: '피그마 새 기능 정리' }), team: { members: [part], hires: 0, maxHires: 6, maxDepth: 3, big: false } }
  const own = (state: DelegatedTask['state']) => task({ id: 'own', botId: bora.id, state, goal: part.brief, from: { botId: c.chief.id, job: 'job', part: 'm2', hop: 1, root: 'job', path: [c.chief.id] }, updatedAt: '2026-11-16T05:00:00.000Z' })
  expect(await context(c.paths, [asked, own('running')])).toContain('- 보람 (정리 담당). Now: working on Figma feature sheet.')
  expect(await context(c.paths, [{ ...asked, state: 'done', team: { ...asked.team, members: [{ ...part, state: 'done' }] } }, own('done')])).toContain('- 보람 (정리 담당). Last finished: Figma feature sheet (')
  noLane()
})

test('the team record gets a line for every finished part: a hand-off says whose work it was made from, and nothing found is said plainly', async () => {
  const o = await office()
  const kim = (await o.named('지민'))!, park = (await o.named('서연'))!, at = new Date('2026-11-16T03:00:00.000Z')
  await employeeWriteBack(o.paths, { botId: park.id, brief: handoffBrief('홍보 문구 3개 뽑기', '지민', 'Notion Agent 개선', '노션 신기능 조사'), result: '1. 일은 에이전트에게\n2. 하루를 맡기세요', title: '홍보 문구 3개 뽑기' }, at)
  await employeeWriteBack(o.paths, { botId: park.id, brief: '슬랙의 이번 주 신기능을 조사해서 정리해줘.', result: '' }, at)
  const empty = quiet(c3[1]!)
  await employeeWriteBack(o.paths, { botId: kim.id, brief: empty.brief, result: '', data: empty.data }, at)
  await employeeWriteBack(o.paths, { botId: kim.id, brief: '리니어 조사', result: '' }, at)
  const lines = (await loadBotMemory(o.paths, TEAM_MEMORY)).facts.map(fact => fact.text)
  expect(lines).toEqual([
    '홍보 문구 3개 뽑기 (지민한테 받아서) → 1. 일은 에이전트에게 2. 하루를 맡기세요 (서연, 2026-11-16)',
    '슬랙의 이번 주 신기능 조사 → 다 못 끝냈어요 (서연, 2026-11-16)',
    '슬랙의 이번 주 신기능 조사 → 새로 나온 게 없었어요 (지민, 2026-11-16)',
    '리니어 조사 → 다 못 끝냈어요 (지민, 2026-11-16)',
  ])
  expect(lines.join('\n')).not.toMatch(/Failed|ran out of time|실패|턴|확인 불가/)
  expect(await readBotTranscript(o.paths, park.id)).toEqual([])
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

import { askedCount } from '../src/company-tools.js'
import type { BotTask } from '../src/bots.js'

test('c4 C3: a split across named teammates is matched by no host words, and the assign call the model makes gives part i to name i', async () => {
  noLane()
  const o = await office()
  const line = facts(await o.assign({ ask: '노션, 슬랙, 리니어 요금제 변화', parts: [{ who: '지민', brief: '노션 요금제 변화 알아봐줘' }, { who: '서연', brief: '슬랙 요금제 변화 알아봐줘' }, { who: '도윤', brief: '리니어 요금제 변화 알아봐줘' }] }))
  expect(line).toEqual({ started: [{ who: '지민', part: '노션 요금제 변화 알아보기' }, { who: '서연', part: '슬랙 요금제 변화 알아보기' }, { who: '도윤', part: '리니어 요금제 변화 알아보기' }], addedToTeam: ['도윤'], ...RUNS })
  expect((await o.named('도윤'))?.label).toBe('리니어 요금제 변화 알아보기')
  expect(o.task.team!.members.map(m => [m.role, m.title, m.lookup, m.background])).toEqual([['지민', '노션 요금제 변화 알아보기', true, true], ['서연', '슬랙 요금제 변화 알아보기', true, true], ['도윤', '리니어 요금제 변화 알아보기', true, true]])
  expect(Object.keys(companyTools)).not.toContain('plainSplit')
})

test('a teammate whose time ran out with no accepted hand-back is unfinished with no host text, pages read or not; a partial hand-back counts as found', () => {
  const late = part('m1', '하늘', '여객선 겨울 시간표', { state: 'working' }), stopped = part('m2', '보람', '둘레길 통제 구간', { state: 'working' })
  settleMember(late, { answer: '', handBack: { items: [{ text: '겨울철 첫 배는 7시 10분', sources: [FERRY] }], status: 'partial' } }, 'now')
  settleMember(stopped, { answer: '' }, 'now')
  expect(late).toMatchObject({ state: 'done', result: '겨울철 첫 배는 7시 10분', sources: [FERRY] })
  expect(late.result).not.toMatch(CUT_SHORT)
  expect(stopped).toMatchObject({ state: 'done', unfinished: true })
  expect(stopped.result).toBeUndefined()
  expect(handed([late, stopped]).parts.map(r => [r.who, r.state, r.result])).toEqual([['하늘', 'partial', '겨울철 첫 배는 7시 10분'], ['보람', 'ended:no-result', undefined]])
  expect([partOutcome(late), partOutcome(stopped)]).toEqual(['found', 'unfinished'])
})

test('three short lines handed back come back as their three lines, and an asked count is read from the brief', () => {
  const lines = ['갓 구운 아침을 드려요', '오늘의 빵은 오늘만', '골목 끝 밀밭 빵집']
  const m = part('m1', '보람', '빵집 간판 글귀 셋 지어', { state: 'working' })
  settleMember(m, { answer: '', handBack: { items: lines.map(text => ({ text, sources: [BAKERY] })), status: 'done' } }, 'now')
  expect(handed([m]).parts[0]!.result!.split('\n')).toEqual(lines)
  for (const [brief, n] of [['홍보 문구 3개 뽑기', 3], ['장점 3가지 정리', 3], ['소개 글 세 줄 쓰기', 3], ['후보 두 개 고르기', 2], ['문구 한 줄 쓰기', 0], ['12월 행사 일정 정리', 0], ['노션 신기능 조사', 0]] as const) expect(askedCount(brief), brief).toBe(n)
})

test('c4 C7: asking for the schedules or cancelling the one just listed is the model\'s schedule call, which lists and removes by id; no host matcher reads the words', async () => {
  const tasks: BotTask[] = [{ id: 'a', name: '등대 개방 시간 알려줘', goal: '등대 개방 시간 알려줘', schedule: { days: [3], hour: 10, minute: 0 } } as BotTask]
  const tool = scheduleTool({ list: async () => tasks, add: async () => { throw new Error('not here') }, remove: async id => { const at = tasks.findIndex(one => one.id === id); if (at < 0) return false; tasks.splice(at, 1); return true }, change: async () => false })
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

test('a teammate\'s English hand-back reaches the lead in its own words, link kept: the host translates nothing and the voice rule asks for Korean', () => {
  const row = 'Harbor ferry adds a late sailing on Fridays'
  const m = part('m1', '하늘', '여객선 증편 소식', { state: 'working' })
  settleMember(m, { answer: '', handBack: { items: [{ text: row, sources: ['https://ferry.example/news'] }], status: 'done' } }, 'now')
  expect(handed([m]).parts[0]).toMatchObject({ result: row, sources: ['https://ferry.example/news'] })
  expect(openRuleLines().join('\n')).toContain(SPEAK_RULE)
})

test('every dated item a teammate listed is in the hand-back, and a lead draft that leaves one out is still posted as written', async () => {
  const listed = ['- 3월 4일 밀밭 빵집 개점 https://bakery.example/a', '- 3월 9일 호두 과자점 개점 https://bakery.example/b', '- 3월 15일 단팥 공방 개점 https://bakery.example/c'].join('\n')
  const m = part('m1', '하늘', '3월 빵집 개점 일정 정리', { state: 'working' })
  settleMember(m, { answer: '', handBack: { items: listed.split('\n').map(text => ({ text, sources: [text.split(' ').at(-1)!] })), status: 'done' } }, 'now')
  expect(handed([m]).parts[0]!.result).toBe(listed)
  const draft = '3월엔 4일에 밀밭 빵집, 9일에 호두 과자점이 열어요.'
  expect(await posted(draft, '3월 빵집 개점 일정 알려줘')).toBe(draft)
})


test('three events on one day stay three lines in what the teammate hands back', () => {
  const day = ['- 4월 5일 오전 산악회 시산제 https://club.example/1', '- 4월 5일 낮 둘레길 걷기 https://club.example/2', '- 4월 5일 저녁 회원 총회 https://club.example/3'].join('\n')
  const m = part('m1', '보람', '4월 산악회 일정 정리', { state: 'working' })
  settleMember(m, { answer: '', handBack: { items: day.split('\n').map(text => ({ text, sources: [text.split(' ').at(-1)!] })), status: 'done' } }, 'now')
  expect(handed([m]).parts[0]!.result!.split('\n')).toEqual(day.split('\n'))
})

test('a draft with a raw address or a line that is only a name is posted as the model wrote it; the rules ask for a link and for no name-and-colon line', async () => {
  const draft = `하늘:\n새 도서관은 평일 9시에 열어요. ${LIBRARY}`
  expect(await posted(draft, '도서관 여는 시간 알려줘')).toBe(draft)
  expect(openRuleLines().join('\n')).toContain(SPEAK_RULE)
  expect(handed([]).parts).toEqual([])
})

test('a schedule cut short before it handed anything back is unfinished: the pages it read are not turned into its words', () => {
  const m = part('m1', '하늘', '6월 도서관 행사 일정', { state: 'working', background: true })
  settleMember(m, { answer: '' }, 'now')
  expect(partOutcome(m)).toBe('unfinished')
  expect(m.result).toBeUndefined()
  expect(m.sources).toBeUndefined()
})

test('nothing is asked of a second model for a part that read English pages: the hand-back is made at once from the stored words', () => {
  const m = part('m1', '하늘', 'ferry news', { background: true, result: 'New pier opens in June https://ferry.example/pier' })
  expect(card(teamTask([m])).backs).toEqual([{ who: '하늘', state: 'done', result: m.result }])
})

import { lateParts, lateShown, markLate } from '../src/company-tools.js'
const teamTask = (members: TeamMember[], over: Partial<DelegatedTask> = {}): DelegatedTask => ({ ...task({ id: 'job', botId: 'lead', state: 'running', goal: '맡긴 일', ...over }), team: { members, hires: members.length, maxHires: 8, maxDepth: 3, big: false } })

test('a steer that writes the ask card again adds to it and never drops what the card held', async () => {
  const o = await office()
  await o.assign({ ask: '동네 서점 세 곳 영업 시간, 일요일 포함', parts: [{ who: '지민', covers: '역 앞 서점 영업 시간', brief: '역 앞 서점 영업 시간 찾아줘' }, { who: '서연', covers: '시장 옆 서점 영업 시간', brief: '시장 옆 서점 영업 시간 찾아줘' }] })
  for (const m of o.task.team!.members) m.state = 'working'
  o.steerable(true)
  await o.steer({ ask: '주차 되는 곳만', tell: '주차 되는 곳만 남겨 주세요' })
  await o.steer({ ask: '시장 옆 서점은 빼기', job: '시장 옆 서점 영업 시간', replace: [] })
  expect(askCard(o.task.team)).toBe('동네 서점 세 곳 영업 시간, 일요일 포함\n시장 옆 서점은 빼기\n주차 되는 곳만 남겨 주세요')
})

test('an address and the name of a file a part read both reach the lead step as the source of what was handed back', () => {
  const page = part('m1', '하늘', '도서관 이용 안내', { state: 'working', background: true }), file = part('m2', '보람', '시간표 파일 만들기', { state: 'working', background: true, lookup: undefined })
  settleMember(page, { answer: '', handBack: { items: [{ text: '이용 안내는 여기 있어요.', sources: ['https://library.example/guide.html'] }], status: 'done' } }, 'now')
  settleMember(file, { answer: '', handBack: { items: [{ text: '시간표 만들었어요.', sources: ['시간표.xlsx'] }], status: 'done' } }, 'now')
  expect(page.sources).toEqual(['https://library.example/guide.html'])
  expect(file.sources).toEqual(['시간표.xlsx'])
  expect(continuationPrompt(teamTask([page]), 'report')).toContain('guide.html')
  expect(continuationPrompt(teamTask([file]), 'report')).toContain('시간표 만들었어요.[1:시간표.xlsx]')
})

test('a team result the lead wrote with a bare host and a raw address stays its own: nothing gives way to a host list', async () => {
  const draft = `하늘이 찾아보니 둘레길 2구간이 막혔대요. trail.example 공지예요: ${TRAIL}`
  expect(await posted(draft, '둘레길 통제 구간 알려줘')).toBe(draft)
})

test('a teammate who looked and found nothing new hands back the latest it saw, and the voice rule has such a part said in one sentence', () => {
  const m = part('m1', '하늘', '산악회 새 공지', { state: 'working' })
  settleMember(m, { answer: '', handBack: { items: [{ text: '지난 공지: 2월 정기 산행 안내', sources: ['https://club.example/notice'] }], status: 'nothing' } }, 'now')
  expect(m).toMatchObject({ state: 'done', handBack: { status: 'nothing' }, sources: ['https://club.example/notice'] })
  expect(handed([m]).parts[0]).toMatchObject({ state: 'nothing', sources: ['https://club.example/notice'] })
  expect(openRuleLines().join('\n')).toContain(SPEAK_RULE)
})

test('c5 C4: "다들 뭐 하고 있어?" is answered from one live line per teammate, read fresh from stored state on every turn; the host writes no status sentence', async () => {
  const c = await company()
  await c.run({ add: [{ name: '지민', role: '리서치 담당' }] })
  const one = await loadBots(c.paths), kim = one.find(bot => bot.name === '지민')!.id
  const did = (id: string, botId: string, topic: string): TeamMember => member({ id, botId, state: 'released', brief: `이번 주 ${topic} 새 기능 살펴봐서 알려줘`, title: topic, result: 'x', finishedAt: '2026-11-16T01:05:00.000Z' })
  expect(await context(c.paths)).toBe('Your team:\n- 지민 (리서치 담당).')
  expect(await context(c.paths, [teamTask([did('m1', kim, '노션')], { state: 'done' })])).toMatch(/^- 지민 \(리서치 담당\)\. Last finished: [^\n]*노션[^\n]* \(2026-11-16\)\.$/m)
  await c.run({ add: [{ name: '서연', role: '카피 담당' }, { name: '도윤', role: '리서치 담당' }] })
  const bots = await loadBots(c.paths), id = (name: string) => bots.find(bot => bot.name === name)!.id
  const split = teamTask([did('m1', id('지민'), '노션'), did('m2', id('서연'), '슬랙'), did('m3', id('도윤'), '리니어')], { state: 'done' })
  const idle = await context(c.paths, [split])
  for (const [name, topic] of [['지민', '노션'], ['서연', '슬랙'], ['도윤', '리니어']]) expect(idle).toMatch(new RegExp(`^- ${name} \\([^)]*\\)\\. Last finished: [^\\n]*${topic}`, 'm'))
  const busy = teamTask([member({ id: 'm1', botId: id('지민'), state: 'working', brief: '다음 달 서울 IT 행사 일정 정리' })], { id: 'next', state: 'waiting' })
  const working = await context(c.paths, [split, busy])
  expect(working).toMatch(/^- 지민 \(리서치 담당\)\. Now: working on [^\n]*서울 IT 행사 일정/m)
  expect(working.match(/Now:/g)).toHaveLength(1)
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

test('a part still at work when the others are handed back is in the hand-back as working, and afterwards the whole result is handed back again with the earlier part marked told', () => {
  const done = part('m1', '하늘', '빵집 개점일', { background: true, result: `3월 4일에 열어요. ${BAKERY}` }), slow = part('m2', '보람', '둘레길 통제 구간', { background: true, state: 'working' })
  const t = teamTask([done, slow])
  expect(lateParts(t)).toEqual(['m2'])
  expect(markLate(t)).toEqual(['m2'])
  expect(lateParts(t)).toEqual([])
  expect(lateParts(teamTask([{ ...done, then: { botId: 'bot-m2', who: '보람', brief: '안내 문구 써' } }, part('m2', '보람', handoffBrief('안내 문구 써', '하늘', done.result!), { background: true, state: 'working', givenBy: { task: 'job', part: 'm1' } })]))).toEqual(['m2'])
  expect(card(t).backs.map(r => [r.who, r.state, r.result])).toEqual([['하늘', 'done', done.result], ['보람', 'working', undefined]])
  done.told = true
  lateShown(t)
  Object.assign(slow, { state: 'done', result: `2구간이 막혔어요. ${TRAIL}` })
  expect(card(t).backs.map(r => [r.who, r.result, r.told])).toEqual([['하늘', done.result, true], ['보람', slow.result, undefined]])
  lateShown(t)
  expect(lateOwed(t)).toBe(false)
})

test('a part that searched and kept no words still hands back where it looked', () => {
  const search = 'https://search.naver.com/search.naver?query=bakery'
  expect(handed([part('m1', '하늘', '빵집 개점일', { result: '', sources: [search] })]).parts[0]).toEqual({ who: '하늘', state: 'ended:no-result', result: '', sources: [search] })
})

test('an address handed back without its scheme is not taken for a file a teammate made', () => {
  const m = part('m1', '하늘', '여객선 시간표', { state: 'working', background: true })
  settleMember(m, { answer: '', handBack: { items: [{ text: '시간표는 www.ferry.example/timetable.pdf 에 있어요.', sources: ['https://www.ferry.example/timetable.pdf'] }], status: 'done' } }, 'now')
  expect(m.sources).toEqual(['https://www.ferry.example/timetable.pdf'])
  expect(continuationPrompt(teamTask([m]), 'report')).toContain('www.ferry.example/timetable.pdf')
})

test('a handed-back source is kept as it was given, whether it is an address or the name of a file', () => {
  const kept = (source: string) => { const m = part('m1', '하늘', '자료 찾기', { state: 'working' }); settleMember(m, { answer: '', handBack: { items: [{ text: '자료', sources: [source] }], status: 'done' } }, 'now'); return m.sources }
  expect(kept('https://library.example/guide.pdf')).toEqual(['https://library.example/guide.pdf'])
  expect(kept('http://library.example/hours.html')).toEqual(['http://library.example/hours.html'])
  expect(kept('산행계획.docx')).toEqual(['산행계획.docx'])
})

import { keepSources } from '../src/team-hire-tools.js'
test('a member that searched twice keeps both searches in what it read', async () => {
  const read: string[] = [], seen = new Set<string>()
  const results = (q: string) => `results for "${q}" at https://search.example/?q=${q}:\n- 산악회 지난 공지 — https://club.example/${q} — 정기 산행 안내`
  const tool: AgentTool = { name: 'search_web', effect: 'read', description: '', argsSchema: {}, run: async args => results(String(args['query'])) }
  const search = keepSources(tool, seen)
  for (const query of ['one', 'two']) read.push(await search.run({ query }, { task: '' }))
  expect(read).toEqual([results('one'), results('two')])
  expect([...seen]).toEqual(['https://search.example/?q=one', 'https://search.example/?q=two'])
  for (const page of ['one', 'two']) expect(read.join('\n')).toContain(`https://club.example/${page}`)
})

test('the hand-back carries no note of its own: the speak block holds the one rule for words in another language', () => {
  expect(handed([]).parts).toEqual([])
  expect(SPEAK_RULE).toContain('Names, code, addresses, file names and text asked for in another stay as written.')
})

test('a line that is only a link stays on its own line in the posted answer', async () => {
  const draft = `둘레길 2구간이 막혔어요.\n[공원 공지](${TRAIL})`
  expect(await posted(draft, '둘레길 통제 구간')).toBe(draft)
})


test('a member that named a blog post by its address alone hands back that post beside the search page it came from', () => {
  const post = 'https://blog.naver.com/hiker/2231', search = 'https://search.naver.com/search.naver?query=trail'
  const [back] = handed([part('m1', '하늘', '둘레길 후기', { result: `2구간은 돌아가야 해요. ${post}`, sources: [search] })]).parts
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
  for (const members of [s5.c3, s5.c5, s5.c6]) expect(handed(members).parts.map(r => [r.who, r.result ?? ''])).toEqual(members.map(m => [m.role, m.result ?? '']))
})

test('a link line under a list or a table is posted where the model put it', async () => {
  const draft = `- 밀밭 빵집 3월 4일 개점\n- 호두 과자점 3월 9일 개점\n[상가 소식](${BAKERY})\n\n| 가게 | 날짜 |\n|---|---|\n| 단팥 공방 | 3월 15일 |\n[공방 안내](https://bakery.example/c)`
  expect(await posted(draft, '3월에 여는 빵집')).toBe(draft)
})

test('a find dated outside the time asked is handed back with its own date, for the lead to say as it is', () => {
  const old = '가장 최근 개점은 작년 11월 2일 호두 과자점이에요. https://bakery.example/b'
  expect(handed([part('m1', '하늘', '이번 달 새로 연 빵집', { result: old })]).parts[0]!.result).toBe(old)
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

test('a late part that never came is handed back as failed beside the part already told, for the lead to say in one plain line', () => {
  const done = part('m1', '하늘', '빵집 개점일', { background: true, result: `3월 4일에 열어요. ${BAKERY}` }), slow = part('m2', '보람', '둘레길 통제 구간', { background: true, state: 'working' })
  const t = teamTask([done, slow])
  markLate(t)
  done.told = true
  lateShown(t)
  Object.assign(slow, { state: 'failed', result: 'Failed: it ran out of time before it reported anything.' })
  expect(card(t).backs.map(r => [r.who, r.state, r.told])).toEqual([['하늘', 'done', true], ['보람', 'ended:error', undefined]])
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
  settleMember(m, { answer: '', handBack: { items: [{ text: said, sources: ['https://library.example/fest2025'] }], status: 'done' } }, 'now')
  expect(handed([m]).parts[0]!.result).toBe(said)
})

import stack6 from './fixtures/stack6-team.json' with { type: 'json' }
import { updateBot } from '../src/bots.js'
import { voiceOf, workOf } from '../src/company-tools.js'
async function mateOf(paths: Parameters<typeof loadBots>[0], id: string): Promise<{ role?: string; work?: string; how?: string }> {
  const bot = (await loadBots(paths)).find(one => one.id === id)!, role = bot.label?.trim(), work = workOf(bot.purpose), how = voiceOf(bot)
  return { ...(role ? { role } : {}), ...(work && work !== role ? { work } : {}), ...(how ? { how } : {}) }
}
const s6 = { c3: stack6.c3.members as TeamMember[], c5: stack6.c5.members as TeamMember[], c6: stack6.c6.members as TeamMember[], h5: stack6.h5.members as TeamMember[] }

test('c7: a way of speaking is the person\'s to give: none is picked when a teammate joins, a given one is kept through a rename and a change of how they work, reaches only that teammate\'s turn, and never a reply or the team lines', async () => {
  const { paths, run, named } = await company()
  const replies = [await run({ add: [{ name: '지민', role: '리서치 담당', voice: '느긋하고 다정하게' }] }), await run({ add: [{ name: '서연', role: '카피 담당' }] }), await run({ add: [{ name: '도윤', role: '리니어 담당', how: '변경 기록을 먼저 본다' }] })]
  expect(await Promise.all(['지민', '서연', '도윤'].map(async name => voiceOf((await named(name))!)))).toEqual(['느긋하고 다정하게', undefined, undefined])
  replies.push(await run({ rename: [{ who: '지민', name: '지우' }] }), await run({ rename: [{ who: '지우', how: '출처를 꼭 붙인다' }] }))
  expect(replies.at(-1)).toEqual({ changed: true, changedTeammates: [{ was: '지우', how: true }] })
  expect((await named('지우'))!.purpose).toBe('출처를 꼭 붙인다\n말투: 느긋하고 다정하게')
  expect((await named('도윤'))!.purpose).toBe('변경 기록을 먼저 본다')
  const jiu = (await named('지우'))!, seoyeon = (await named('서연'))!
  expect([jiu.label, workOf(jiu.purpose), voiceOf(jiu)]).toEqual(['리서치 담당', '출처를 꼭 붙인다', '느긋하고 다정하게'])
  expect([seoyeon.label, voiceOf(seoyeon)]).toEqual(['카피 담당', undefined])
  const turn = (mate: typeof jiu) => contextText({ self: { name: mate.name, brief: mate.purpose } })
  expect(turn(jiu)).toContain('말투: 느긋하고 다정하게')
  expect(turn(seoyeon)).not.toContain('말투')
  const jiuMate = await teammateOf(paths, jiu.id, ''), seoyeonMate = await teammateOf(paths, seoyeon.id, '')
  expect(jiuMate).toEqual({ role: '리서치 담당', work: '출처를 꼭 붙인다', how: '느긋하고 다정하게' })
  expect(seoyeonMate).toEqual({ role: '카피 담당' })
  const part = (mate: typeof jiuMate) => memberTask({ role: '지우', brief: '동네 빵집 개점 소식' } as TeamMember, '동네 빵집 개점 소식 모아줘', undefined, new Date('2026-11-16T05:00:00.000Z'), mate)
  expect(part(jiuMate)).toContain('How you put things: 느긋하고 다정하게')
  expect(part(seoyeonMate)).not.toContain('How you put things')
  for (const one of [peerPersona('지우', jiuMate), peerPersona('지우', jiuMate)]) expect(`${one.who}${one.rule}`).not.toMatch(/temperament|말투|느긋/)
  expect(memberTask({ role: 'helper', brief: '동네 빵집 개점 소식' } as TeamMember, '동네 빵집 개점 소식 모아줘', undefined, new Date('2026-11-16T05:00:00.000Z'))).not.toMatch(/How you put things|말투/)
  for (const one of [memberPersona({ role: '지우' } as TeamMember), memberPersona({ role: '지우', lookup: true } as TeamMember)]) expect(`${one.who}${one.rule}`).not.toMatch(/temperament|말투|느긋/)
  const old = await createBot(paths, { name: '하린', purpose: '디자인 담당' })
  await updateBot(paths, old.id, { label: '디자인 담당' })
  expect([(await named('하린'))!.label, voiceOf((await named('하린'))!)]).toEqual(['디자인 담당', undefined])
  expect((await named('하린'))!.purpose).toBe('디자인 담당')
  const o = await office()
  const handedOut = await o.assign({ ask: '리니어 조사', parts: [{ who: '도윤', brief: '리니어 조사' }] })
  expect(voiceOf((await o.named('도윤'))!)).toBeUndefined()
  for (const text of [...replies.map(one => JSON.stringify(one)), handedOut, await context(paths)]) expect(text).not.toMatch(/말투|느긋|다정/)
})

test('a part sent again after it ended without a result tells its teammate this is a new try, and a first try carries no such line', () => {
  const again = { role: '도윤', brief: '수영장 겨울 강습 시간표', attempts: [{ state: 'failed', result: '', at: '2026-11-16T05:00:00.000Z' }] } as unknown as TeamMember
  const task = memberTask(again, '수영장 강습 알아봐줘', undefined, new Date('2026-11-16T05:10:00.000Z')).split('\n')
  expect(task[task.indexOf(SENT_AGAIN) - 2]).toContain('수영장 겨울 강습 시간표')
  expect(memberTask({ ...again, attempts: undefined }, '수영장 강습 알아봐줘', undefined, new Date('2026-11-16T05:10:00.000Z'))).not.toContain(SENT_AGAIN)
  expect(memberTask({ ...again, attempts: [] }, '수영장 강습 알아봐줘', undefined, new Date('2026-11-16T05:10:00.000Z'))).not.toContain(SENT_AGAIN)
})

test('this run\'s stored results go to the lead under each teammate\'s name and part, and the note asks for one answer that reads as the teammates talking', () => {
  const out = handed(s6.c3)
  expect(out.parts.map(r => r.who)).toEqual(s6.c3.map(m => m.role))
  expect(out.parts.map(r => r.result ?? '')).toEqual(s6.c3.map(m => m.result ?? ''))
  expect(handed(s6.c3.map(m => ({ ...m, state: 'working' }))).parts.map(r => [r.who, r.part])).toEqual(s6.c3.map(m => [m.role, m.title]))
})

test('stored single parts and a hand-off are handed back in the teammates\' own words, and the note keeps a name-and-colon line and a closing offer out', () => {
  for (const members of [s6.c5, s6.c6, s6.h5]) expect(handed(members).parts.map(r => r.result ?? '')).toEqual(members.map(m => m.result ?? ''))
  const named = jobTitle(s6.c5[0]!.brief)
  expect(handed([{ ...s6.c5[0]!, title: named, state: 'working' }]).parts[0]!.part).toBe(named)
  expect(named.length).toBeGreaterThan(0)
})

test('a hand-off is handed back with both parts in order, and the note makes the last result the deliverable', () => {
  const giver = part('m1', '하늘', '도서관 개관 시간', { result: `평일 9시에 열어요. ${LIBRARY}`, then: { botId: 'bot-m2', who: '보람', brief: '안내판 글귀 하나 지어' } })
  const receiver = part('m2', '보람', handoffBrief('안내판 글귀 하나 지어', '하늘', giver.result!, giver.brief), { lookup: true, result: '평일 아침 9시, 새 도서관에서 만나요' })
  expect(handed([giver, receiver]).parts.map(r => [r.who, r.result])).toEqual([['하늘', giver.result], ['보람', receiver.result]])
})

test('stack-7: a named teammate on a lookup gets the member rule once and its name and role in the who line; an anonymous helper gets the same rule and no role (c11a: structure)', async () => {
  const { paths, run, named: find } = await company()
  await run({ add: [{ name: '지민', role: '리서치 담당' }] })
  const kim = (await find('지민'))!
  const member = part('m1', '지민', '갤럭시 S27 가격이랑 출시일 조사', { botId: kim.id })
  expect(member.botId).toBe(kim.id)
  const persona = memberPersona({ role: 'helper' })
  expect(persona.rule).toBe(MEMBER_RULE)
  expect(judged(MEMBER_RULE, persona)).toEqual(JUDGED)
  expect(whoLine({ name: kim.name, role: kim.label! })).toBe('You are 지민, a capable, friendly colleague on this person\'s team, talking with them on a messenger. 리서치 담당 is your work, not a limit on what you talk about.')
  expect(persona.who).toBe('You are helper, on this person\'s team. A colleague who talks with the person gave you one part of a job: hand it back. You never write to the person.')
  expect(`${persona.who}${persona.rule}`).not.toMatch(/```report|in every sentence|더라고요|temperament/)
  const named = peerPersona(member.role, await teammateOf(paths, kim.id, ''))
  expect(named.rule).toBe(MEMBER_RULE)
  expect(judged(MEMBER_RULE, named)).toEqual(JUDGED)
  expect(named.who).toBe('You are 지민, 리서치 담당, on this person\'s team. A colleague who talks with the person gave you one part of a job: hand it back. You never write to the person.')
  const helper = memberPersona(part('m2', 'galaxyS27', '갤럭시 S27의 가격과 출시일 조사', { botId: undefined }))
  expect(helper.rule).toBe(MEMBER_RULE)
  expect(helper.who).toMatch(/^You are galaxyS27, on this person's team\./)
})
import { MEMBER_RULE, memberPersona, peerPersona } from '../src/team-hire-tools.js'

test('c9 fix 5: each later hand-off in one thread comes back as its own facts naming who has which part, and the host writes no sentence, never 보고', async () => {
  const said = async (o: Awaited<ReturnType<typeof office>>, args: Record<string, unknown>): Promise<Started> => {
    const line = await o.assign(args)
    expect(line).not.toMatch(/보고/u)
    expect(o.tool.closes).toBeUndefined()
    return facts(line)
  }
  const o = await office()
  expect(await said(o, { ask: '다음 달 대전 IT 모임 날짜', parts: [{ who: '지민', brief: '다음 달 대전 IT 모임 날짜 정리' }] })).toEqual({ started: [{ who: '지민', part: '다음 달 대전 IT 모임 날짜 정리' }], ...RUNS })
  expect(await said(o, { ask: '알림 글귀 세 개', parts: [{ who: '서연', brief: '알림 글귀 세 개 써줘' }] })).toEqual({ started: [{ who: '서연', part: '알림 글귀 세 개 쓰기' }], ...RUNS })
  o.finish(['m1'])
  expect(await said(o, { ask: '부산 맛집 목록', parts: [{ who: '지민', brief: '부산 맛집 목록 정리' }] })).toEqual({ started: [{ who: '지민', part: '부산 맛집 목록 정리' }], ...RUNS })
  const p = await office()
  expect(await said(p, { ask: '노션, 슬랙 신기능', parts: [{ who: '지민', brief: '노션 신기능 조사' }, { who: '서연', brief: '슬랙 신기능 조사' }] })).toEqual({ started: [{ who: '지민', part: '노션 신기능 조사' }, { who: '서연', part: '슬랙 신기능 조사' }], ...RUNS })
  p.finish(['m1', 'm2'])
  expect(await said(p, { ask: '피그마, 지라 신기능', parts: [{ who: '지민', brief: '피그마 신기능 조사' }, { who: '서연', brief: '지라 신기능 조사' }] })).toEqual({ started: [{ who: '지민', part: '피그마 신기능 조사' }, { who: '서연', part: '지라 신기능 조사' }], ...RUNS })
  p.finish(['m3', 'm4'])
  expect(await said(p, { ask: '대전 날씨로 글귀 한 줄', parts: [{ who: '지민', brief: '이번 주말 대전 날씨 찾기' }], then: { who: '서연', brief: '글귀 한 줄 써줘' } })).toEqual({ started: [{ who: '지민', part: '이번 주말 대전 날씨 찾기', thenTo: '서연' }], ...RUNS })
  delete p.task.team
  expect(await said(p, { ask: '부산 날씨로 문구 한 줄', parts: [{ who: '지민', brief: '오는 토요일 울산 날씨 찾기' }], then: { who: '서연', brief: '글귀 한 줄 적어줘' } })).toEqual({ started: [{ who: '지민', part: '오는 토요일 울산 날씨 찾기', thenTo: '서연' }], ...RUNS })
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
  const schedule = scheduleTool({ list: async () => kept, add: async input => { const one = { id: `k${kept.length + 1}`, ...input }; kept.push(one); return one }, remove: async () => true, change: async () => false, now: () => new Date(2026, 10, 18, 9, 0) })
  const menu = [teamTool(o.paths, o.changed), o.tool, schedule]
  const seen: { tools: string[]; effort?: string; hint?: string }[] = []
  const replies: Record<string, unknown>[] = []
  const turn = async (message: string, name: string, args: Record<string, unknown>, lead: string) => {
    const engine = { id: 'mock', detect: async () => ({ installed: true, loggedIn: true }), run: async function* () { yield { type: 'result', text: '' } }, runTools: async (job: ToolSessionJob) => {
      seen.push({ tools: job.tools.map(tool => tool.name), effort: job.effort, hint: job.tier })
      replies.push(JSON.parse(String(await job.tools.find(tool => tool.name === name)!.run(args))) as Record<string, unknown>)
      return { answer: lead }
    } } as never
    return (await runBot({ engine, workdir: 'C:/tmp' as EngineCwd, tools: menu }, message, { guided: false, role: 'lead' })).answer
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
  expect(said).toBe('A teammate\'s work is theirs: hand an ask\'s parts to teammates or helpers side by side, faster than you. then hands a part\'s result to another teammate. One merged result comes here.')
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
  expect(facts(await o.assign({ ask: '도서관 세 곳 열람실 좌석 수를 모아 한 줄로', parts: [{ who: '서연', brief: '시립 도서관 좌석 수' }, { who: '지민', brief: '구립 도서관 좌석 수' }], then: { who: '서연', brief: '두 결과를 한 줄로 묶기' } }))).toEqual({ started: [], refused: [{ reason: 'then-same-teammate', who: '서연' }] })
  expect(facts(await o.assign({ ask: '전시 목록으로 감상 한 줄', parts: [{ who: '지민', brief: '전시 목록 찾기' }], then: { who: '지민', brief: '감상 한 줄', after: '지민' } }))).toEqual({ started: [], refused: [{ reason: 'then-same-teammate', who: '지민' }] })
  expect(o.task.team?.members ?? []).toEqual([])
  expect(facts(await o.assign({ ask: '전시 목록으로 감상 한 줄', parts: [{ who: '지민', brief: '전시 목록 찾기' }], then: { who: '서연', brief: '감상 한 줄', after: '지민' } })).started).toEqual([{ who: '지민', part: expect.any(String) as string, thenTo: '서연' }])
})

test('assigning to the name of an ordinary chat hands it the work in its own room and adds no second teammate under that name', async () => {
  const o = await office()
  const diary = await createBot(o.paths, { name: '여름 일기' })
  expect(facts(await o.assign({ ask: '바다 사진 골라', parts: [{ who: '여름 일기', brief: '바다 사진 골라' }] }))).toEqual({ started: [{ who: '여름 일기', part: expect.any(String) as string }], ...RUNS })
  expect(o.task.team!.members.map(m => [m.role, m.botId, m.sessionKey])).toEqual([['여름 일기', diary.id, '']])
  expect((await readBotTranscript(o.paths, diary.id)).map(turn => [turn.text, turn.by?.name])).toEqual([['바다 사진 골라', '엔그램']])
  expect((await loadBots(o.paths)).filter(bot => bot.name === '여름 일기').map(bot => [bot.id, bot.label])).toEqual([[diary.id, undefined]])
})

test('in a room whose open job is another member\'s, assign and build come back as a fact with the reason code and the owner\'s name: nothing is changed, sent or started', async () => {
  const touched: string[] = []
  const theirs = { parts: [], owner: '한결', change: async () => { touched.push('job change'); return undefined }, later: async () => { touched.push('job later') }, release: async () => { touched.push('job release') }, steerable: () => true, rebrief: () => { touched.push('rebrief') }, tell: async () => { touched.push('tell'); return [] } }
  const host: AssignHost = { change: async () => { touched.push('change'); return undefined }, release: async () => { touched.push('release') }, later: async () => { touched.push('later') }, running: async () => [theirs], self: 'me', peer: async () => { touched.push('peer'); return { ok: false, reason: 'target-gone' } }, job: () => ({ change: async () => undefined, later: async () => undefined }) }
  const refused = { started: [], refused: [{ reason: ROOM_JOB_OPEN, owner: '한결' }] }
  expect(JSON.parse(await assignTool({} as never, host, () => { touched.push('staff') }).run({ ask: '벚꽃 명소 세 곳', parts: [{ brief: '진해 벚꽃 개화 시기 찾아줘' }] }, { task: '' }))).toEqual(refused)
  expect(JSON.parse(await buildTool(host).run({ what: '벚꽃 명소 지도 파일' }, { task: '' }))).toEqual(refused)
  expect(touched).toEqual([])
})

const turnTask = (o: { chief: { id: string } }, id: string, goal: string): DelegatedTask => ({ id, goal, botId: o.chief.id, state: 'running', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [] }) as DelegatedTask
function twoJobHost(o: Awaited<ReturnType<typeof office>>, open: DelegatedTask[], turn: DelegatedTask, group?: string) {
  const told: string[] = []
  const entry = (task: DelegatedTask) => ({ parts: task.team?.members ?? [], ...(group ? { group } : {}), change: async <T>(work: (task: DelegatedTask, tasks?: readonly DelegatedTask[]) => T) => work(task, [...open, turn]), later: async () => undefined, release: async () => undefined, steerable: () => true, rebrief: () => undefined, tell: async (line: string) => { told.push(task.id); return companyTools.tellParts(task, line).map(m => m.id) } })
  const host: AssignHost = { change: async work => work(turn, [...open, turn]), release: async () => undefined, later: async () => undefined, running: async () => open.map(entry), ...peerEnds(o.paths, turn), job: () => ({ change: async () => undefined, later: async () => undefined }) }
  return { told, assign: (args: Record<string, unknown>) => assignTool(o.paths, host, o.changed).run(args, { task: '' }), steer: (args: Record<string, unknown>) => steerTool(o.paths, host, o.changed).run(args, { task: '' }) }
}

test('an assign the model marks as a different ask starts on the turn\'s own task with its own ask card and leaves the open job untouched; unmarked, the same parts join the open job', async () => {
  const o = await office()
  await o.assign({ ask: '옥상 텃밭 상추 모종 파는 곳', parts: [{ who: '지민', covers: '상추 모종 가게', brief: '상추 모종 파는 가게 찾아줘' }] })
  for (const m of o.task.team!.members) m.state = 'working'
  const before = structuredClone(o.task.team), turn = turnTask(o, 't2', '중고 자전거 시세')
  const desk = twoJobHost(o, [o.task], turn)
  expect(facts(await desk.assign({ ask: '중고 자전거 시세', separate: true, parts: [{ covers: '접이식 자전거 시세', brief: '접이식 중고 자전거 시세 찾아줘' }] })).started).toEqual([{ part: '접이식 자전거 시세' }])
  expect(o.task.team).toEqual(before)
  expect([turn.team!.ask, turn.team!.members.map(m => m.title)]).toEqual(['중고 자전거 시세', ['접이식 자전거 시세']])
  const joining = turnTask(o, 't3', '물뿌리개도')
  expect(facts(await twoJobHost(o, [o.task], joining).assign({ ask: '옥상 텃밭, 물뿌리개도', parts: [{ covers: '물뿌리개 파는 곳', brief: '물뿌리개 파는 곳 찾아줘' }] })).started).toEqual([{ part: '물뿌리개 파는 곳' }])
  expect(joining.team).toBeUndefined()
  expect(o.task.team!.members.map(m => m.title)).toEqual(['상추 모종 가게', '물뿌리개 파는 곳'])
  expect(o.task.team!.ask).toBe('옥상 텃밭 상추 모종 파는 곳\n옥상 텃밭, 물뿌리개도')
})

test('with two jobs open, a steer that names a part goes to that part\'s job, and a line for everyone with no name goes to the newest job and leaves the other\'s briefs and card alone', async () => {
  const o = await office()
  await o.assign({ ask: '옥상 텃밭 상추 모종 파는 곳', parts: [{ who: '지민', covers: '상추 모종 가게', brief: '상추 모종 파는 가게 찾아줘' }] })
  const newer = turnTask(o, 't2', '중고 자전거 시세')
  await twoJobHost(o, [o.task], newer).assign({ ask: '중고 자전거 시세', separate: true, parts: [{ covers: '접이식 자전거 시세', brief: '접이식 중고 자전거 시세 찾아줘' }] })
  for (const m of [...o.task.team!.members, ...newer.team!.members]) m.state = 'working'
  const desk = twoJobHost(o, [newer, o.task], turnTask(o, 't3', '다음 말'))
  expect((JSON.parse(await desk.steer({ ask: '상추 말고 깻잎 모종', job: '상추 모종 가게', replace: [{ who: '지민', covers: '깻잎 모종 가게', brief: '깻잎 모종 파는 가게 찾아줘' }] })) as { changedInPlace: string[] }).changedInPlace).toEqual(['지민'])
  expect([o.task.team!.members.map(m => m.title), newer.team!.members.map(m => m.title)]).toEqual([['깻잎 모종 가게'], ['접이식 자전거 시세']])
  expect(JSON.parse(await desk.steer({ ask: '중고 자전거 시세', tell: '이십만 원 아래만' })).told).toEqual(['m1'])
  expect(desk.told).toEqual(['t2'])
  expect([newer.team!.told, newer.team!.members[0]!.brief]).toEqual([['이십만 원 아래만'], '접이식 중고 자전거 시세 찾아줘\n이십만 원 아래만'])
  expect([o.task.team!.told, o.task.team!.members[0]!.brief, o.task.team!.ask]).toEqual([undefined, '깻잎 모종 파는 가게 찾아줘', '옥상 텃밭 상추 모종 파는 곳\n상추 말고 깻잎 모종'])
  expect(JSON.parse(await desk.steer({ ask: '옥상 텃밭', job: '깻잎 모종 가게', tell: '걸어서 갈 수 있는 곳만' })).told).toEqual(['m1'])
  expect(desk.told).toEqual(['t2', 't1'])
})

test('in a room that keeps one job, an assign marked as a different ask is refused with the owner\'s name, the caller\'s own job included, and nothing starts; unmarked it joins', async () => {
  const o = await office()
  await o.assign({ ask: '옥상 텃밭 상추 모종 파는 곳', parts: [{ who: '지민', covers: '상추 모종 가게', brief: '상추 모종 파는 가게 찾아줘' }] })
  for (const m of o.task.team!.members) m.state = 'working'
  const before = structuredClone(o.task.team), turn = turnTask(o, 't2', '중고 자전거 시세')
  const desk = twoJobHost(o, [o.task], turn, '엔그램')
  expect(JSON.parse(await desk.assign({ ask: '중고 자전거 시세', separate: true, parts: [{ covers: '접이식 자전거 시세', brief: '접이식 중고 자전거 시세 찾아줘' }] }))).toEqual({ started: [], refused: [{ reason: ROOM_JOB_OPEN, owner: '엔그램' }] })
  expect([o.task.team, turn.team]).toEqual([before, undefined])
  expect(facts(await desk.assign({ ask: '물뿌리개도', parts: [{ covers: '물뿌리개 파는 곳', brief: '물뿌리개 파는 곳 찾아줘' }] })).started).toEqual([{ part: '물뿌리개 파는 곳' }])
})

test('two parts with one label, or one brief in other spacing and case, start once: the second is refused with the reason and the name of the bot that has the part', async () => {
  const o = await office()
  const first = facts(await o.assign({ ask: '울진 대게 철', parts: [{ who: '지민', covers: 'crab 시세', brief: 'Uljin crab prices this week' }, { who: '서연', covers: 'ＣＲＡＢ  시세', brief: '울진 대게 값 알아봐줘' }, { covers: '찜집', brief: 'uljin  CRAB prices   this week' }] }))
  expect(first.started).toEqual([{ who: '지민', part: 'crab 시세' }])
  expect(first.refused).toEqual([{ who: '서연', part: 'ＣＲＡＢ 시세', reason: 'same-part', owner: '지민' }, { part: '찜집', reason: 'same-part', owner: '지민' }])
  expect(o.task.team!.members.map(m => [m.role, m.title])).toEqual([['지민', 'crab 시세']])
  for (const m of o.task.team!.members) m.state = 'working'
  o.steerable(true)
  expect(facts(await o.assign({ ask: '울진 대게 철', parts: [{ covers: 'Crab 시세', brief: '다른 말로 쓴 같은 일' }] }))).toEqual({ started: [], refused: [{ part: 'Crab 시세', reason: 'same-part', owner: '지민' }] })
  expect(o.task.team!.members).toHaveLength(1)
})

test('a bot with an open part in the job gets no second one, a helper\'s part is owned by the lead, and a finished bot can take a new part', async () => {
  const o = await office()
  await o.assign({ ask: '삼척 동굴', parts: [{ who: '지민', covers: '환선굴 입장', brief: '환선굴 입장 시간 찾아줘' }, { covers: '대금굴 예약', brief: '대금굴 예약 방법 찾아줘' }] })
  for (const m of o.task.team!.members) m.state = 'working'
  o.steerable(true)
  expect(facts(await o.assign({ ask: '삼척 동굴', parts: [{ who: '지민', covers: '주차', brief: '동굴 주차장 찾아줘' }, { who: '서연', covers: '대금굴 예약', brief: '대금굴 표 예매' }, { who: '서연', covers: '모노레일', brief: '모노레일 시간 찾아줘' }] }))).toMatchObject({
    started: [{ who: '서연', part: '모노레일' }],
    refused: [{ who: '지민', part: '주차', reason: 'has-part', owner: '지민' }, { who: '서연', part: '대금굴 예약', reason: 'same-part', owner: '엔그램' }],
  })
  expect(await o.named('태오')).toBeUndefined()
  o.finish(['m1'])
  expect(facts(await o.assign({ ask: '삼척 동굴', parts: [{ who: '지민', covers: '주차', brief: '동굴 주차장 찾아줘' }] })).started).toEqual([{ who: '지민', part: '주차' }])
})

test('a new name whose only part is refused as a duplicate does not join the team', async () => {
  const o = await office()
  expect(facts(await o.assign({ ask: '영덕 블루로드', parts: [{ who: '지민', covers: 'B코스 거리', brief: '블루로드 B코스 거리 찾아줘' }, { who: '한결', covers: 'b코스 거리', brief: 'B코스 길이' }] })).refused).toEqual([{ who: '한결', part: 'b코스 거리', reason: 'same-part', owner: '지민' }])
  expect(await o.named('한결')).toBeUndefined()
})

test('a part or a hand-over addressed to the person by their own name is refused as a fact, no bot with that name joins the team, and the part beside it still starts', async () => {
  const o = await office()
  expect(facts(await o.assign({ ask: '동네 빵집 두 곳 비교', parts: [{ who: '지민', covers: '빵집 가격', brief: '동네 빵집 두 곳 식빵 가격' }], then: { who: '가람', brief: '두 곳을 표로 모아 줘' } })).refused).toEqual([{ who: '가람', reason: 'the-person' }])
  expect(facts(await o.assign({ ask: '주말 영화 시간', parts: [{ who: '가람', covers: '영화 시간', brief: '토요일 저녁 상영 시간' }] })).refused).toEqual([{ who: '가람', reason: 'the-person' }])
  expect(await o.named('가람')).toBeUndefined()
  expect((o.task.team?.members ?? []).map(m => m.role)).toEqual(['지민'])
})

import { jobBoard } from '../src/job-ledger.js'

test('assign takes the ask once and a label per part: five parts with no brief start, each is told the ask through its board, and a part with words of its own gets them', async () => {
  const o = await office()
  const ask = '다섯 도시 주말 벼룩시장 일정, 도시마다 두 곳씩', cities = ['대전', '청주', '원주', '포항', '목포']
  const label = (city: string) => ({ covers: `${city} 벼룩시장` }), started = (from: string[]) => from.map(city => ({ part: `${city} 벼룩시장` }))
  expect(facts(await o.assign({ ask, parts: cities.slice(0, 4).map(label) })).started).toEqual(started(cities.slice(0, 4)))
  for (const m of o.task.team!.members) m.state = 'working'
  o.steerable(true)
  expect(facts(await o.assign({ ask, parts: cities.slice(4).map(label) })).started).toEqual(started(cities.slice(4)))
  const parts = o.task.team!.members
  expect(parts.map(m => m.brief)).toEqual(cities.map(city => `${city} 벼룩시장`))
  for (const m of parts) expect(memberTask(m, o.task.goal, undefined, new Date(), {}, jobBoard(o.task, m.id))).toContain(`Ask card: ${ask}`)
  expect(facts(await o.assign({ ask, parts: [{ covers: '목포 벼룩시장' }] })).refused).toEqual([{ part: '목포 벼룩시장', reason: 'same-part', owner: expect.any(String) }])
  const own = await office()
  await own.assign({ ask, parts: [{ covers: '울산 벼룩시장', brief: '울산은 태화강 둔치 쪽만 봐 줘' }] })
  expect(own.task.team!.members.map(m => [m.title, m.brief])).toEqual([['울산 벼룩시장', '울산은 태화강 둔치 쪽만 봐 줘']])
})
