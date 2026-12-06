import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { loadBotMemory, PERSON_MEMORY, PROFILE_NOTE_ID, profileLines, recordFacts, syncPersonNote, type Engine, type VaultPaths } from 'core'
vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))
import { rememberTurn } from '../src/main/bot-memory.js'
import { learningTools } from '../src/main/learning-wiring.js'

async function tempPaths(): Promise<VaultPaths> {
  await mkdir(resolve('tmp'), { recursive: true })
  const root = await mkdtemp(resolve('tmp/memory-kinds-'))
  const paths = { root, workspace: root, cache: join(root, '.engram'), notes: join(root, 'notes') } as unknown as VaultPaths
  await mkdir(paths.notes, { recursive: true })
  return paths
}
const keeper = (paths: VaultPaths, channel = 'bot-florist') => learningTools(paths, channel, () => '').find(tool => tool.name === 'keep_in_mind')!
const kinds = async (paths: VaultPaths, id: string) => (await loadBotMemory(paths, id)).facts.map(fact => [fact.text, fact.kind])
const note = async (paths: VaultPaths) => readFile(join(paths.notes, `${PROFILE_NOTE_ID}.md`), 'utf8')
const saying = (text: string): Engine => ({ id: 'claude', async *run() { yield { type: 'result', text } } }) as unknown as Engine

describe('keep_in_mind takes a kind', () => {
  it('refuses a call with no kind and keeps nothing; keeps the kind it is given', async () => {
    const paths = await tempPaths()
    await expect(keeper(paths).run({ facts: ['꽃 배달은 화요일과 금요일에만 간다'] }, { task: '' })).rejects.toThrow('kind')
    expect(await kinds(paths, PERSON_MEMORY)).toEqual([])
    await keeper(paths).run({ kind: 'how', facts: ['청구서 파일 이름은 날짜로 시작한다'] }, { task: '' })
    expect(await kinds(paths, PERSON_MEMORY)).toEqual([['청구서 파일 이름은 날짜로 시작한다', 'how']])
    await keeper(paths).run({ kind: 'project', facts: ['청구서 파일 이름은 날짜로 시작한다'] }, { task: '' })
    expect(await kinds(paths, PERSON_MEMORY)).toEqual([['청구서 파일 이름은 날짜로 시작한다', 'project']])
  })

  it('with replaces alone it drops exactly that line from the store and the profile note and adds nothing', async () => {
    const paths = await tempPaths()
    await keeper(paths).run({ kind: 'profile', facts: ['단골 손님 수아 님은 백합을 싫어한다', '꽃집 문은 아침 10시에 연다'] }, { task: '' })
    await keeper(paths).run({ kind: 'profile', replaces: ['단골 손님 수아 님은 백합을 싫어한다'] }, { task: '' })
    expect(await kinds(paths, PERSON_MEMORY)).toEqual([['꽃집 문은 아침 10시에 연다', 'profile']])
    expect(profileLines(await note(paths))).toEqual(['꽃집 문은 아침 10시에 연다'])
    await expect(keeper(paths).run({ kind: 'profile', replaces: ['꽃집 문은 아침 9시에 연다'] }, { task: '' })).rejects.toThrow('not kept')
    expect(await kinds(paths, PERSON_MEMORY)).toEqual([['꽃집 문은 아침 10시에 연다', 'profile']])
  })

  it('a kept way of working is one more bullet on the profile note, and a sync right after forgets nothing', async () => {
    const paths = await tempPaths()
    await recordFacts(paths, PERSON_MEMORY, ['꽃집 문은 아침 10시에 연다'])
    await syncPersonNote(paths)
    const before = await note(paths)
    await keeper(paths).run({ kind: 'how', facts: ['청구서 파일 이름은 날짜로 시작한다'] }, { task: '' })
    const after = await note(paths)
    expect(profileLines(after)).toEqual([...profileLines(before), '청구서 파일 이름은 날짜로 시작한다'])
    expect(after.split('\n').filter(line => !before.includes(line) && !/^updated:/.test(line))).toEqual(['- 청구서 파일 이름은 날짜로 시작한다'])
    await syncPersonNote(paths)
    expect((await kinds(paths, PERSON_MEMORY)).map(([text]) => text)).toEqual(['꽃집 문은 아침 10시에 연다', '청구서 파일 이름은 날짜로 시작한다'])
  })
})

describe('the after-turn call gives a kind per fact', () => {
  const turn = (paths: VaultPaths, reply: unknown) => rememberTurn({ engine: saying(JSON.stringify(reply)), workdir: paths.workspace as never, paths, botId: 'florist', message: '앞으로 이렇게 해 줘', answer: '그렇게 할게요.' })

  it('keeps each fact under its kind and scope', async () => {
    const paths = await tempPaths()
    await turn(paths, { facts: [
      { scope: 'everyone', kind: 'profile', text: '꽃집 사장님 이름은 하늘이다' },
      { scope: 'everyone', kind: 'how', text: '견적서는 부가세 포함 금액으로 쓴다' },
      { scope: 'own', kind: 'project', text: '어버이날 꽃바구니 예약은 5월 6일에 마감한다' },
    ], outdated: [] })
    expect(await kinds(paths, PERSON_MEMORY)).toEqual([['꽃집 사장님 이름은 하늘이다', 'profile'], ['견적서는 부가세 포함 금액으로 쓴다', 'how']])
    expect(await kinds(paths, 'florist')).toEqual([['어버이날 꽃바구니 예약은 5월 6일에 마감한다', 'project']])
  })

  it('keeps nothing from a reply where one fact has no kind', async () => {
    const paths = await tempPaths()
    await turn(paths, { facts: [{ scope: 'everyone', kind: 'how', text: '견적서는 부가세 포함 금액으로 쓴다' }, { scope: 'own', text: '어버이날 예약은 5월 6일에 마감한다' }], outdated: [] })
    expect(await kinds(paths, PERSON_MEMORY)).toEqual([])
    expect(await kinds(paths, 'florist')).toEqual([])
  })
})
