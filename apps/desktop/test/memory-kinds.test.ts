import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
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

describe('old facts are sorted in the background', () => {
  const plant = async (paths: VaultPaths, id: string, facts: unknown[]) => { await mkdir(join(paths.cache, 'bot-memory'), { recursive: true }); await writeFile(join(paths.cache, 'bot-memory', `${id}.json`), JSON.stringify({ facts, turns: 4 }, null, 2)) }
  const old = (id: string, text: string, n: number, extra: Record<string, unknown> = {}) => ({ id, text, at: `2026-10-0${n}T01:00:00.000Z`, touchedAt: `2026-10-0${n}T02:00:00.000Z`, ...extra })
  const raw = (paths: VaultPaths, id: string) => readFile(join(paths.cache, 'bot-memory', `${id}.json`), 'utf8')
  const without = (facts: Record<string, unknown>[], ...keys: string[]) => facts.map(fact => Object.fromEntries(Object.entries(fact).filter(([key]) => !keys.includes(key))))
  const factsOf = (text: string) => (JSON.parse(text) as { facts: Record<string, unknown>[] }).facts
  const sorter = (reply: (prompt: string) => string | Promise<string>, calls: string[] = []): Engine => ({ id: 'claude', async *run(job: { prompt: string }) { calls.push(job.prompt); yield { type: 'result', text: await reply(job.prompt) } } }) as unknown as Engine
  const fresh = async () => { vi.resetModules(); return (await import('../src/main/bot-memory.js')).sortOldFacts }
  const FIVE = ['꽃집 사장님 이름은 하늘이다', '견적서는 부가세 포함 금액으로 쓴다', '어버이날 꽃바구니 예약은 5월 6일에 마감한다', '단골 손님 수아 님은 백합을 싫어한다', '청구서 파일 이름은 날짜로 시작한다']

  it('the record pass marks every team line done, and a teammate\'s copy of one, and nothing else', async () => {
    const paths = await tempPaths()
    await plant(paths, '_team', [old('t1', '튤립 시세 조사 → 찾았어요 (다온, 2026-10-01)', 1)])
    await plant(paths, '_team-fold-2', [old('t2', '장미 시세 조사 → 찾았어요 (다온, 2026-10-02)', 2)])
    await plant(paths, 'daon', [old('d1', '튤립 시세 조사 → 찾았어요 (다온, 2026-10-01)', 1), old('d2', '도매 시장은 새벽 4시에 연다', 3)])
    await plant(paths, PERSON_MEMORY, [old('p1', '꽃집은 망원동에 있다', 4)])
    const before = await raw(paths, PERSON_MEMORY)
    const sortOldFacts = await fresh()
    await sortOldFacts({ engine: sorter(() => JSON.stringify({ kinds: [] })), workdir: paths.workspace as never, paths })
    expect(await kinds(paths, '_team')).toEqual([['튤립 시세 조사 → 찾았어요 (다온, 2026-10-01)', 'done']])
    expect(await kinds(paths, '_team-fold-2')).toEqual([['장미 시세 조사 → 찾았어요 (다온, 2026-10-02)', 'done']])
    expect(await kinds(paths, 'daon')).toEqual([['튤립 시세 조사 → 찾았어요 (다온, 2026-10-01)', 'done'], ['도매 시장은 새벽 4시에 연다', undefined]])
    expect(await raw(paths, PERSON_MEMORY)).toBe(before)
  })

  it('a reply sets only missing kinds; texts, dates, ids and order stay byte for byte, and a fact a turn kept meanwhile keeps its own kind', async () => {
    const paths = await tempPaths()
    await plant(paths, PERSON_MEMORY, FIVE.map((text, n) => old(`f${n}`, text, n + 1, n === 4 ? { kind: 'how' } : {})))
    const before = await raw(paths, PERSON_MEMORY)
    const sortOldFacts = await fresh()
    await sortOldFacts({ engine: sorter(async prompt => {
      expect(prompt).toContain('4. 단골 손님 수아 님은 백합을 싫어한다')
      expect(prompt).not.toContain('청구서 파일 이름은')
      await recordFacts(paths, PERSON_MEMORY, [{ text: FIVE[2]!, kind: 'project' }])
      return JSON.stringify({ kinds: [{ n: 1, kind: 'profile' }, { n: 2, kind: 'how' }, { n: 3, kind: 'how' }, { n: 4, kind: 'profile' }] })
    }), workdir: paths.workspace as never, paths })
    expect((await kinds(paths, PERSON_MEMORY)).map(([, kind]) => kind)).toEqual(['profile', 'how', 'project', 'profile', 'how'])
    const after = factsOf(await raw(paths, PERSON_MEMORY))
    expect(without(after, 'kind', 'touchedAt')).toEqual(without(factsOf(before), 'kind', 'touchedAt'))
    expect(after.filter((_, n) => n !== 2).map(fact => fact['touchedAt'])).toEqual(factsOf(before).filter((_, n) => n !== 2).map(fact => fact['touchedAt']))
  })

  it('a skipped line, a line named twice, a number out of range or a reply off the schema changes only the valid lines, or nothing', async () => {
    const paths = await tempPaths()
    await plant(paths, PERSON_MEMORY, FIVE.slice(0, 4).map((text, n) => old(`f${n}`, text, n + 1)))
    const sortOldFacts = await fresh()
    await sortOldFacts({ engine: sorter(() => JSON.stringify({ kinds: [{ n: 1, kind: 'profile' }, { n: 2, kind: 'how' }, { n: 2, kind: 'project' }, { n: 9, kind: 'how' }, { n: 3, kind: 'colour' }] })), workdir: paths.workspace as never, paths })
    expect((await kinds(paths, PERSON_MEMORY)).map(([, kind]) => kind)).toEqual(['profile', undefined, undefined, undefined])
    const off = await tempPaths()
    await plant(off, PERSON_MEMORY, FIVE.slice(0, 2).map((text, n) => old(`f${n}`, text, n + 1)))
    const before = await raw(off, PERSON_MEMORY)
    await sortOldFacts({ engine: sorter(() => '1: profile, 2: how'), workdir: off.workspace as never, paths: off })
    expect(await raw(off, PERSON_MEMORY)).toBe(before)
  })

  it('a rejected or aborted call leaves the files byte for byte, the next start tries again, and a start with nothing left to sort makes no call', async () => {
    const paths = await tempPaths()
    await plant(paths, PERSON_MEMORY, FIVE.slice(0, 2).map((text, n) => old(`f${n}`, text, n + 1)))
    const before = await raw(paths, PERSON_MEMORY)
    await (await fresh())({ engine: sorter(() => { throw new Error('usage limit') }), workdir: paths.workspace as never, paths })
    expect(await raw(paths, PERSON_MEMORY)).toBe(before)
    const stop = new AbortController()
    stop.abort()
    await (await fresh())({ engine: sorter(() => JSON.stringify({ kinds: [{ n: 1, kind: 'profile' }] })), workdir: paths.workspace as never, paths, signal: stop.signal })
    expect(await raw(paths, PERSON_MEMORY)).toBe(before)
    const calls: string[] = []
    await (await fresh())({ engine: sorter(() => JSON.stringify({ kinds: [{ n: 1, kind: 'profile' }, { n: 2, kind: 'how' }] }), calls), workdir: paths.workspace as never, paths })
    expect(calls).toHaveLength(1)
    expect((await kinds(paths, PERSON_MEMORY)).map(([, kind]) => kind)).toEqual(['profile', 'how'])
    await (await fresh())({ engine: sorter(() => JSON.stringify({ kinds: [] }), calls), workdir: paths.workspace as never, paths })
    expect(calls).toHaveLength(1)
  })

  it('the copy of the store exists before the sort writes its first kind, when the sort is the first writer', async () => {
    const paths = await tempPaths()
    await plant(paths, PERSON_MEMORY, FIVE.slice(0, 1).map((text, n) => old(`f${n}`, text, n + 1)))
    const before = await raw(paths, PERSON_MEMORY)
    await (await fresh())({ engine: sorter(() => JSON.stringify({ kinds: [{ n: 1, kind: 'profile' }] })), workdir: paths.workspace as never, paths })
    expect(await readFile(join(paths.cache, 'bot-memory.pre-kinds', `${PERSON_MEMORY}.json`), 'utf8')).toBe(before)
    expect(await kinds(paths, PERSON_MEMORY)).toEqual([[FIVE[0], 'profile']])
  })

  it('reads at most sixty lines a call', async () => {
    const paths = await tempPaths()
    await plant(paths, PERSON_MEMORY, Array.from({ length: 61 }, (_, n) => old(`f${n}`, `단골 손님 ${n}번은 오전에 들른다`, 1)))
    const calls: string[] = []
    await (await fresh())({ engine: sorter(() => JSON.stringify({ kinds: [{ n: 1, kind: 'profile' }] }), calls), workdir: paths.workspace as never, paths })
    expect(calls).toHaveLength(2)
    expect(calls[0]).toContain('60. 단골 손님 59번')
    expect(calls[0]).not.toContain('61.')
    expect(calls[1]).toContain('1. 단골 손님 60번')
  })
})
