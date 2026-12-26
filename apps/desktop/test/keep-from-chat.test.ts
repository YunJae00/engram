import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { botTools, KEPT_UNSAID, loadBotMemory, PERSON_MEMORY, PROFILE_NOTE_ID, profileLines, memoryBlock, recallFacts, type VaultPaths } from 'core'
vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))
import { learningTools } from '../src/main/learning-wiring.js'

async function vault(): Promise<VaultPaths> {
  await mkdir(resolve('tmp'), { recursive: true })
  const root = await mkdtemp(resolve('tmp/keep-from-chat-'))
  const paths = { root, workspace: root, cache: join(root, '.engram'), notes: join(root, 'notes') } as unknown as VaultPaths
  await mkdir(paths.notes, { recursive: true })
  return paths
}
const keeper = (paths: VaultPaths, room = 'bot-harbor') => learningTools(paths, room, () => '').find(tool => tool.name === 'keep_in_mind')!
const facts = async (paths: VaultPaths, id: string) => (await loadBotMemory(paths, id)).facts.map(fact => fact.text)
const noteLines = async (paths: VaultPaths) => profileLines(await readFile(join(paths.notes, `${PROFILE_NOTE_ID}.md`), 'utf8'))

describe('a decision said in a teammate room is kept for the whole team', () => {
  it.each([
    '분기 결산 자료는 매달 셋째 주 화요일까지 올린다',
    '출장 영수증은 스캔해서 재무 공유 폴더에 둔다',
    '고객 미팅은 오전 10시 이후로만 잡는다',
    'The design review moves to Wednesday afternoons',
    'Invoices above two million won need a second signer',
    '사내 세미나실 예약은 하루 전까지 한다',
    'Weekly backups run on Saturday at midnight',
    '신입 온보딩 자료는 위키 첫 페이지에 둔다',
  ])('%s', async fact => {
    const paths = await vault()
    const out = await keeper(paths).run({ kind: 'how', facts: [fact] }, { task: '' })
    expect(JSON.parse(out)).toEqual({ kept: [fact], unsaid: KEPT_UNSAID })
    expect(KEPT_UNSAID).not.toMatch(/[가-힣]/)
    expect(await facts(paths, PERSON_MEMORY)).toEqual([fact])
    expect(await noteLines(paths)).toContain(fact)
    expect(memoryBlock(await loadBotMemory(paths, PERSON_MEMORY), await loadBotMemory(paths, 'lighthouse'), '')).toContain(fact)
  })

  it('what the tool returns for a kept, changed or dropped line holds no count to report, only the lines now kept and that it is unsaid', async () => {
    const paths = await vault()
    const kept = await keeper(paths).run({ kind: 'how', facts: ['도자기 공방 수업은 격주 목요일이다'] }, { task: '' })
    const changed = await keeper(paths).run({ kind: 'how', facts: ['도자기 공방 수업은 격주 금요일이다'], replaces: ['도자기 공방 수업은 격주 목요일이다'] }, { task: '' })
    const dropped = await keeper(paths).run({ kind: 'how', replaces: ['도자기 공방 수업은 격주 금요일이다'] }, { task: '' })
    expect([kept, changed, dropped].map(out => JSON.parse(out))).toEqual([['도자기 공방 수업은 격주 목요일이다'], ['도자기 공방 수업은 격주 금요일이다'], []].map(lines => ({ kept: lines, unsaid: KEPT_UNSAID })))
    for (const out of [kept, changed, dropped]) expect(out).not.toMatch(/count|dropped|\d/)
    expect(await facts(paths, PERSON_MEMORY)).toEqual([])
  })

  it('keeps several decisions from one message in the order they were said', async () => {
    const paths = await vault()
    const said = ['주간 회의록은 금요일 오후에 공유한다', '휴가 신청은 2주 전까지 올린다', 'The office closes early on the last Friday']
    expect(JSON.parse(await keeper(paths).run({ kind: 'how', facts: said }, { task: '' }))).toEqual({ kept: said, unsaid: KEPT_UNSAID })
    expect(await facts(paths, PERSON_MEMORY)).toEqual(said)
  })
})

describe('a correction replaces the old fact in every room', () => {
  it.each([
    ['정기 점검은 매월 1일이다', '정기 점검은 매월 15일이다', '정기 점검은 매월 1일이다.'],
    ['The team lunch is on Tuesdays', 'The team lunch is on Thursdays', 'The team lunch is on Tuesdays'],
    ['사무실 이사 목표는 3월 말이다', '사무실 이사 목표는 4월 말이다', '- (2026-03-02) 사무실 이사 목표는 3월 말이다'],
    ['Quarterly goals are set by the 5th', 'Quarterly goals are set by the 10th', 'quarterly goals are set by the 5th'],
  ])('%s → %s', async (before, after, old) => {
    const paths = await vault()
    await keeper(paths).run({ kind: 'how', facts: [before] }, { task: '' })
    await keeper(paths, 'bot-orchard').run({ kind: 'how', facts: [after], replaces: [old] }, { task: '' })
    expect(await facts(paths, PERSON_MEMORY)).toEqual([after])
    expect(await noteLines(paths)).toEqual([after])
    const other = memoryBlock(await loadBotMemory(paths, PERSON_MEMORY), await loadBotMemory(paths, 'harbor'), '')
    expect(other).toContain(after)
    expect(other).not.toContain(before)
  })
})

describe('what the person keeps for one teammate stays with that teammate', () => {
  it.each([
    '이 방의 배포 체크리스트는 위키 운영 페이지에 있다',
    'This room tracks the shipping dashboard at ops.example',
    '이 팀원은 매일 아침 재고 현황을 먼저 본다',
  ])('%s', async fact => {
    const paths = await vault()
    await keeper(paths).run({ kind: 'how', facts: [fact], scope: 'this bot' }, { task: '' })
    expect(await facts(paths, 'harbor')).toEqual([fact])
    expect(await facts(paths, PERSON_MEMORY)).toEqual([])
  })
})

describe('a fact holding a credential or nothing is refused and nothing is kept', () => {
  it.each([
    ['재무팀 연락처는 money.team@corp.example 이다'],
    ['The deploy key is ghp_abcdefghijklmnopqrstuvwxyz0123'],
    ['결제 키는 sk-abcdefghijklmnopqrstuvwx 이다'],
    [''],
    ['   '],
  ])('%j', async fact => {
    const paths = await vault()
    await expect(keeper(paths).run({ kind: 'how', facts: [fact] }, { task: '' })).rejects.toThrow()
    expect(await facts(paths, PERSON_MEMORY)).toEqual([])
  })
})

describe('a fact kept in one room answers a question in another room when the notes have nothing', () => {
  it.each([
    ['보안 교육은 매년 6월에 받는다', '보안 교육 언제 받아?'],
    ['The parking pass renews every January', 'When does the parking pass renew?'],
    ['법인카드 한도는 월 300만 원이다', '법인카드 한도 얼마야?'],
    ['Server patches go out on the second Sunday', 'which sunday do server patches go out'],
  ])('%s', async (fact, question) => {
    const paths = await vault()
    await keeper(paths).run({ kind: 'how', facts: [fact] }, { task: '' })
    const search = botTools({ paths, retrieve: async () => [], facts: query => recallFacts(paths, 'harbor', query) }).find(tool => tool.name === 'search_memory')!
    const out = await search.run({ query: question }, { task: question })
    expect(out).toContain(`- ${fact}`)
  })
})
