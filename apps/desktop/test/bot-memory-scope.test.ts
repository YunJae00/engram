import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { appendBotTurn, createBot, loadBotMemory, recordFacts, PERSON_MEMORY, PROFILE_NOTE_ID, profileLines, REMEMBER_SCHEMA, memoryBlock, syncPersonNote, type Engine, type EngineJobInput, type VaultPaths } from 'core'
vi.mock('core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('core')>()
  return { ...actual, syncPersonNote: vi.fn(actual.syncPersonNote) }
})
vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('../src/main/engine-health.js', () => ({ broadcast: vi.fn() }))
vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))
import { rememberTurn } from '../src/main/bot-memory.js'
import { learningTools } from '../src/main/learning-wiring.js'

async function tempPaths(): Promise<VaultPaths> {
  await mkdir(resolve('tmp'), { recursive: true })
  const root = await mkdtemp(resolve('tmp/bot-scope-'))
  const paths = { root, workspace: root, cache: join(root, '.engram'), notes: join(root, 'notes') } as unknown as VaultPaths
  await mkdir(paths.notes, { recursive: true })
  return paths
}
const jobs: EngineJobInput[] = []
const engineSaying = (text: string) => ({ id: 'claude', async *run(job: EngineJobInput) { jobs.push(job); yield { type: 'result', text } } }) as unknown as Engine
const factsReply = (notation: string): string => {
  const facts: { scope: string; kind: string; text: string }[] = [], outdated: string[] = []
  for (const line of notation.split('\n')) {
    const mark = /^\s*(?:[-*•]\s*)?(everyone|this bot|outdated)\s*:\s*/i.exec(line)
    if (!mark) continue
    const kind = mark[1]!.toLowerCase(), text = line.slice(mark[0].length)
    if (kind === 'outdated') outdated.push(text)
    else facts.push({ kind: 'how', text })
  }
  return JSON.stringify({ facts, outdated })
}
const remember = (paths: VaultPaths, text: string, message = text) => rememberTurn({ engine: engineSaying(factsReply(text)), workdir: paths.workspace as never, paths, botId: 'atlas', message, answer: '목요일 오후입니다.' })
const texts = async (paths: VaultPaths, id: string) => (await loadBotMemory(paths, id)).facts.map((f) => f.text)
const noteLines = async (paths: VaultPaths) => profileLines(await readFile(join(paths.notes, `${PROFILE_NOTE_ID}.md`), 'utf8'))
const KOREAN = ['보고서는 표로 받는 걸 좋아한다', '결정: 배포는 목요일 오후에만 한다', '진행 중인 프로젝트: Falcon 이전, 12월 말 완료 목표']
beforeEach(() => { vi.mocked(syncPersonNote).mockClear() })

it('Korean facts marked everyone are shared and read by a different bot', async () => {
  const paths = await tempPaths()
  await remember(paths, KOREAN.map((line) => `- everyone: ${line}`).join('\n'))
  expect(await texts(paths, PERSON_MEMORY)).toEqual(KOREAN)
  expect(await texts(paths, 'atlas')).toEqual([])
  expect((await loadBotMemory(paths, PERSON_MEMORY)).facts.map((f) => f.kind)).toEqual(['how', 'how', 'how'])
  expect(vi.mocked(syncPersonNote).mock.calls[0]![2]).toEqual([])
  const nova = memoryBlock(await loadBotMemory(paths, PERSON_MEMORY), await loadBotMemory(paths, 'nova'), '')
  for (const line of KOREAN) expect(nova).toContain(line)
})

it('the memory step has no scope of the bot\'s own: every fact it keeps is the person\'s, and it is given what the turn\'s hand-off calls did', async () => {
  const paths = await tempPaths()
  await rememberTurn({ engine: engineSaying(factsReply('- this bot: 사내 포털 주소는 https://portal.example/ 이다')), workdir: paths.workspace as never, paths, botId: 'atlas', message: '사내 포털 주소는 https://portal.example/ 이야', answer: '둘한테 나눠 줬어요.', handed: ['assign: started nothing'] })
  expect(await texts(paths, 'atlas')).toEqual([])
  expect(await texts(paths, PERSON_MEMORY)).toEqual(['사내 포털 주소는 https://portal.example/ 이다'])
  expect(jobs.at(-1)!.jsonSchema).toEqual(REMEMBER_SCHEMA)
  expect(JSON.stringify(REMEMBER_SCHEMA)).not.toMatch(/scope|own/)
  expect(jobs.at(-1)!.prompt).toContain('What the hand-off calls of this turn did, as facts:\n- assign: started nothing')
  expect(jobs.at(-1)!.prompt).not.toMatch(/own job|scope/)
})

it('the memory step reads the person\'s line and not the bot\'s answer of that turn, so what a bot says of itself is never kept as theirs', async () => {
  const paths = await tempPaths()
  await rememberTurn({ engine: engineSaying(factsReply('')), workdir: paths.workspace as never, paths, botId: 'atlas', message: '다들 제일 아끼는 필기구 하나씩 알려 줘', answer: '저는 뭉툭한 연필을 제일 아껴요.', previous: '점심은 국수로 정했어요.' })
  expect(jobs.at(-1)!.prompt).toContain('Person: 다들 제일 아끼는 필기구 하나씩 알려 줘')
  expect(jobs.at(-1)!.prompt).toContain('What the colleague had just said to them: 점심은 국수로 정했어요.')
  expect(jobs.at(-1)!.prompt).not.toContain('뭉툭한 연필')
})

it('a row an earlier memory step kept in a bot\'s own file is not shown back to the bot or to the next memory step, and stays on disk', async () => {
  const paths = await tempPaths()
  await recordFacts(paths, 'atlas', [{ text: '꽃꽂이 질문은 이 봇이 맡은 일이 아니다', kind: 'profile' }, { text: '주간 보고는 월요일에 쓴다', kind: 'how', told: true }])
  const shown = memoryBlock(await loadBotMemory(paths, PERSON_MEMORY), await loadBotMemory(paths, 'atlas'), '')
  expect(shown).toContain('주간 보고는 월요일에 쓴다')
  expect(shown).not.toContain('꽃꽂이')
  await remember(paths, '- everyone: 회의는 화요일 오전이다')
  expect(jobs.at(-1)!.prompt).toContain('주간 보고는 월요일에 쓴다')
  expect(jobs.at(-1)!.prompt).not.toContain('꽃꽂이')
  expect(await texts(paths, 'atlas')).toHaveLength(2)
})

it('a fact the model gave no kind is not kept', async () => {
  const paths = await tempPaths()
  await rememberTurn({ engine: engineSaying('{"facts":[{"text":"이름은 윤재라고 불러 달라고 했다"}],"outdated":[]}'), workdir: paths.workspace as never, paths, botId: 'atlas', message: '- 이름은 윤재라고 불러 달라고 했다', answer: '목요일 오후입니다.' })
  expect(await texts(paths, PERSON_MEMORY)).toEqual([])
  expect(await texts(paths, 'atlas')).toEqual([])
})

it('a correction in words no harness has replaces the kept line', async () => {
  const paths = await tempPaths()
  await remember(paths, '- everyone: 견적서는 부가세 별도 금액으로 적는다', '견적서는 부가세 별도 금액으로 적는다고 기억해 줘')
  await remember(paths, '- everyone: 견적서는 부가세 포함 금액으로만 적는다\n- outdated: 견적서는 부가세 별도 금액으로 적는다', '앞으로 견적서는 부가세 포함 금액으로만 적어줘')
  expect(await texts(paths, PERSON_MEMORY)).toEqual(['견적서는 부가세 포함 금액으로만 적는다'])
  expect(await texts(paths, 'atlas')).toEqual([])
  await remember(paths, '- everyone: 치과 예약은 12월 9일 오전 11시다\n- this bot: 화분 물 주는 날은 매주 화요일이다', '치과 예약은 12월 9일 오전 11시야. 그리고 화분 물 주는 날은 매주 화요일이야')
  expect(await texts(paths, PERSON_MEMORY)).toContain('치과 예약은 12월 9일 오전 11시다')
  expect(await texts(paths, PERSON_MEMORY)).toContain('화분 물 주는 날은 매주 화요일이다')
  expect(await texts(paths, 'atlas')).toEqual([])
})

it('keep_in_mind shares by default and keeps this bot facts in the bot file', async () => {
  const paths = await tempPaths()
  const keep = learningTools(paths, 'bot-atlas', () => '').find((tool) => tool.name === 'keep_in_mind')!
  await keep.run({ kind: 'how', facts: ['결정: 회의록은 금요일에 보낸다'] }, { task: '' })
  expect(await texts(paths, PERSON_MEMORY)).toEqual(['결정: 회의록은 금요일에 보낸다'])
  expect(await noteLines(paths)).toContain('결정: 회의록은 금요일에 보낸다')
  await keep.run({ kind: 'how', facts: ['이 봇의 점검 사이트는 status.example 이다'], scope: 'this bot' }, { task: '' })
  expect(await texts(paths, 'atlas')).toEqual(['이 봇의 점검 사이트는 status.example 이다'])
  expect(await texts(paths, PERSON_MEMORY)).toEqual(['결정: 회의록은 금요일에 보낸다'])
})

it('the host keeps what a valid reply gives', async () => {
  const paths = await tempPaths()
  await remember(paths, '- everyone: 앱 보관 폴더의 이전 버전 파일은 삭제가 불가능하다\n- everyone: 팀 코드명은 은하수다', '파일을 만들어 줘. 우리 팀 코드명은 은하수야.')
  expect(await texts(paths, PERSON_MEMORY)).toEqual(['앱 보관 폴더의 이전 버전 파일은 삭제가 불가능하다', '팀 코드명은 은하수다'])
})

it('qa146 r2: keep_in_mind with "replaces" takes the old line out of memory and the profile note', async () => {
  const paths = await tempPaths()
  const keep = learningTools(paths, 'bot-atlas', () => '').find((tool) => tool.name === 'keep_in_mind')!
  await keep.run({ kind: 'how', facts: ['은하호 프로젝트의 새 출시 목표는 12월 2일이다', '은하호 프로젝트의 킥오프 일정은 12월 2일이다'] }, { task: '' })
  await keep.run({ kind: 'how', facts: ['은하호 프로젝트의 출시일은 12월 5일이다'], replaces: ['은하호 프로젝트의 새 출시 목표는 12월 2일이다'] }, { task: '' })
  const left = ['은하호 프로젝트의 킥오프 일정은 12월 2일이다', '은하호 프로젝트의 출시일은 12월 5일이다']
  expect(await texts(paths, PERSON_MEMORY)).toEqual(left)
  expect(await noteLines(paths)).toEqual(left)
})

it('keep_in_mind refuses a replaces entry that is not a kept line and keeps nothing', async () => {
  const paths = await tempPaths()
  const keep = learningTools(paths, 'bot-atlas', () => '').find((tool) => tool.name === 'keep_in_mind')!
  const first = ['은하호 프로젝트의 새 출시 목표는 12월 2일이다', '은하호 프로젝트의 킥오프 일정은 12월 2일이다']
  await keep.run({ kind: 'how', facts: first }, { task: '' })
  await expect(keep.run({ kind: 'how', facts: ['은하호 프로젝트의 출시일은 12월 5일이다'], replaces: ['12월 2일'] }, { task: '' })).rejects.toThrow('not kept')
  expect(await texts(paths, PERSON_MEMORY)).toEqual(first)
  expect(await noteLines(paths)).toEqual(first)
})

it('a kept line copied with its date and a full stop is replaced', async () => {
  const paths = await tempPaths()
  const keep = learningTools(paths, 'bot-atlas', () => '').find((tool) => tool.name === 'keep_in_mind')!
  await keep.run({ kind: 'how', facts: ['Der Wochenbericht geht freitags raus'] }, { task: '' })
  await keep.run({ kind: 'how', facts: ['Der Wochenbericht geht donnerstags raus'], replaces: ['- (2026-12-03) Der Wochenbericht geht freitags raus.'] }, { task: '' })
  expect(await texts(paths, PERSON_MEMORY)).toEqual(['Der Wochenbericht geht donnerstags raus'])
  expect(await noteLines(paths)).toEqual(['Der Wochenbericht geht donnerstags raus'])
})

it('search_chats leaves a saved error turn out of what earlier conversations said', async () => {
  const paths = await tempPaths()
  const bot = await createBot(paths, { name: 'Minutes' })
  await appendBotTurn(paths, bot.id, { role: 'user', text: '회의록 quarterly 정리해줘', at: '2026-11-15T01:00:00Z' })
  await appendBotTurn(paths, bot.id, { role: 'assistant', text: 'Invalid model quarterly', at: '2026-11-15T01:00:05Z', error: true, errorKind: 'unknown', provider: 'Claude' })
  const search = learningTools(paths, 'bot-atlas', () => '').find((tool) => tool.name === 'search_chats')!
  const found = await search.run({ query: 'quarterly' }, { task: '' })
  expect(found).toContain('회의록 quarterly 정리해줘')
  expect(found).not.toContain('Invalid model')
})

it('qa145: a corrected date replaces the old one in memory and in the profile note', async () => {
  const paths = await tempPaths()
  await remember(paths, '- everyone: 다음 스프린트 마감은 11월 20일이다\n- everyone: 팀 코드명은 은하수다')
  await remember(paths, '- everyone: 다음 스프린트 마감은 11월 25일이다\n- outdated: 다음 스프린트 마감은 11월 20일이다')
  expect(await texts(paths, PERSON_MEMORY)).toEqual(['팀 코드명은 은하수다', '다음 스프린트 마감은 11월 25일이다'])
  expect(await noteLines(paths)).toEqual(['팀 코드명은 은하수다', '다음 스프린트 마감은 11월 25일이다'])
  await remember(paths, '- everyone: 팀 코드명은 노을이다\n- outdated: 팀 코드명은 은하수다')
  expect(await texts(paths, PERSON_MEMORY)).toEqual(['다음 스프린트 마감은 11월 25일이다', '팀 코드명은 노을이다'])
  expect(await noteLines(paths)).toEqual(['다음 스프린트 마감은 11월 25일이다', '팀 코드명은 노을이다'])
  const nova = memoryBlock(await loadBotMemory(paths, PERSON_MEMORY), await loadBotMemory(paths, 'nova'), '')
  expect(nova).not.toContain('11월 20일')
  expect(nova).not.toContain('은하수')
})

it('qa145 r3: an outdated line with no kept replacement leaves the real fact alone', async () => {
  const paths = await tempPaths()
  await remember(paths, '- everyone: 다음 스프린트 마감은 11월 25일이다')
  await remember(paths, '- everyone: # 답변\n- outdated: 다음 스프린트 마감은 11월 25일이다')
  expect(await texts(paths, PERSON_MEMORY)).toEqual(['다음 스프린트 마감은 11월 25일이다'])
  expect(await noteLines(paths)).toEqual(['다음 스프린트 마감은 11월 25일이다'])
})
