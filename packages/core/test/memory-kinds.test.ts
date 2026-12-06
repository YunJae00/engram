import { chmod, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadBotMemory, PERSON_MEMORY, recordFacts, type BotFact } from '../src/bot-memory.js'
import { createBot } from '../src/bots.js'
import { employeeWriteBack, TEAM_MEMORY, teamDone } from '../src/company-tools.js'
import { initVault, type VaultPaths } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'

const NOW = new Date('2026-12-06T03:00:00Z')
const day = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString()
const vault = async (): Promise<VaultPaths> => initVault(await tmpVaultRoot('memory-kinds'), { git: false })
const store = (paths: VaultPaths) => join(paths.cache, 'bot-memory')
const copy = (paths: VaultPaths) => join(paths.cache, 'bot-memory.pre-kinds')
const plant = async (paths: VaultPaths, id: string, facts: unknown[]) => { await mkdir(store(paths), { recursive: true }); await writeFile(join(store(paths), `${id}.json`), JSON.stringify({ facts, turns: 2 })) }
const fact = (id: string, text: string, extra: Record<string, unknown> = {}) => ({ id, text, at: day(10), touchedAt: day(10), ...extra })

describe('a kind on every fact, old files read as they are', () => {
  it('reads a file with no kind, an unknown kind and an extra field whole, and a later write keeps all three', async () => {
    const paths = await vault()
    await plant(paths, 'florist', [fact('a', '꽃 배달은 화요일과 금요일에만 간다'), fact('b', '포장지는 연두색으로 한다', { kind: 'colour' }), fact('c', '리본은 금색으로 묶는다', { tag: 'kept-by-hand' })])
    expect((await loadBotMemory(paths, 'florist')).facts.map(one => one.text)).toEqual(['꽃 배달은 화요일과 금요일에만 간다', '포장지는 연두색으로 한다', '리본은 금색으로 묶는다'])
    await recordFacts(paths, 'florist', [{ text: '꽃다발 사진은 보내기 전에 찍어 둔다', kind: 'how' }], NOW)
    const saved = JSON.parse(await readFile(join(store(paths), 'florist.json'), 'utf8')) as { facts: Record<string, unknown>[] }
    expect(saved.facts.slice(0, 3)).toEqual([fact('a', '꽃 배달은 화요일과 금요일에만 간다'), fact('b', '포장지는 연두색으로 한다', { kind: 'colour' }), fact('c', '리본은 금색으로 묶는다', { tag: 'kept-by-hand' })])
    expect(saved.facts[3]).toMatchObject({ text: '꽃다발 사진은 보내기 전에 찍어 둔다', kind: 'how' })
  })

  it('the same text said again with another kind stays one fact with the newer kind', async () => {
    const paths = await vault()
    await recordFacts(paths, PERSON_MEMORY, [{ text: '청구서 파일 이름은 날짜로 시작한다', kind: 'how' }], NOW)
    await recordFacts(paths, PERSON_MEMORY, [{ text: '청구서 파일 이름은 날짜로 시작한다', kind: 'project' }], NOW)
    expect((await loadBotMemory(paths, PERSON_MEMORY)).facts.map(one => [one.text, one.kind])).toEqual([['청구서 파일 이름은 날짜로 시작한다', 'project']])
  })
})

describe('the store is copied before the new code first rewrites it', () => {
  it('copies every fact file byte for byte on the first write and leaves the copy alone after', async () => {
    const paths = await vault()
    await plant(paths, PERSON_MEMORY, [fact('p', '가게는 망원동에 있다')])
    await plant(paths, 'florist', [fact('f', '화환 주문은 하루 전까지 받는다')])
    const before = Object.fromEntries(await Promise.all((await readdir(store(paths))).map(async name => [name, await readFile(join(store(paths), name), 'utf8')])))
    await recordFacts(paths, 'florist', ['꽃병은 매주 월요일에 씻는다'], NOW)
    const copied = async () => Object.fromEntries(await Promise.all((await readdir(copy(paths))).map(async name => [name, await readFile(join(copy(paths), name), 'utf8')])))
    expect(await copied()).toEqual(before)
    await recordFacts(paths, PERSON_MEMORY, ['가게 쉬는 날은 일요일이다'], NOW)
    expect(await copied()).toEqual(before)
  })

  it('a vault with no store yet gets an empty copy, and a later write does not fill it', async () => {
    const paths = await vault()
    await recordFacts(paths, PERSON_MEMORY, ['가게는 망원동에 있다'], NOW)
    await recordFacts(paths, 'florist', ['화환 주문은 하루 전까지 받는다'], NOW)
    expect(await readdir(copy(paths))).toEqual([])
  })

  it('when the copy cannot be made the write fails and the file on disk is unchanged', async () => {
    const paths = await vault()
    await plant(paths, PERSON_MEMORY, [fact('p', '가게는 망원동에 있다')])
    await plant(paths, 'florist', [fact('f', '화환 주문은 하루 전까지 받는다')])
    const held = await readFile(join(store(paths), 'florist.json'), 'utf8')
    await chmod(join(store(paths), `${PERSON_MEMORY}.json`), 0o000)
    try {
      await expect(recordFacts(paths, 'florist', ['꽃병은 매주 월요일에 씻는다'], NOW)).rejects.toThrow()
    } finally { await chmod(join(store(paths), `${PERSON_MEMORY}.json`), 0o644) }
    expect(await readFile(join(store(paths), 'florist.json'), 'utf8')).toBe(held)
    await recordFacts(paths, 'florist', ['꽃병은 매주 월요일에 씻는다'], NOW)
    expect((await readdir(copy(paths))).sort()).toEqual([`${PERSON_MEMORY}.json`, 'florist.json'])
  })
})

describe('a finished part is a done line', () => {
  it('goes to the teammate\'s file and the team record as done, and the record still lists old lines with no kind', async () => {
    const paths = await vault()
    const daon = await createBot(paths, { name: '다온', purpose: '꽃 시세를 찾아요' })
    await plant(paths, TEAM_MEMORY, [{ id: 'old', text: '지난주 꽃 시세 조사 → 장미가 올랐어요 (다온, 2026-12-04)', at: '2026-12-04T03:00:00.000Z', touchedAt: '2026-12-04T03:00:00.000Z' }])
    await employeeWriteBack(paths, { botId: daon.id, brief: '이번 주 튤립 도매가 찾아줘', result: '튤립 한 단은 8천 원이에요.', title: '튤립 도매가 찾기' }, NOW)
    expect((await loadBotMemory(paths, daon.id)).facts.map(one => one.kind)).toEqual(['done'])
    expect((await loadBotMemory(paths, TEAM_MEMORY)).facts.map(one => one.kind)).toEqual([undefined, 'done'])
    expect((await teamDone(paths, '2026-12-01', '2026-12-07')).done).toHaveLength(2)
  })
})

describe('the file cap evicts by kind', () => {
  it('a teammate with 200 job lines and 30 told facts keeps every told fact after the next write', async () => {
    const paths = await vault()
    const done: BotFact[] = Array.from({ length: 200 }, (_, n) => ({ id: `d${n}`, text: `꽃 시세 조사 ${n}번 → 찾았어요`, at: day(n % 30), touchedAt: day(n % 30), kind: 'done' }))
    const told: BotFact[] = Array.from({ length: 30 }, (_, n) => ({ id: `t${n}`, text: `거래처 ${n}번은 오전에만 받는다`, at: day(60 + n), touchedAt: day(60 + n), ...(n % 2 ? { kind: 'how' as const } : {}) }))
    await plant(paths, 'daon', [...told, ...done])
    await recordFacts(paths, 'daon', [{ text: '튤립 조사 → 찾았어요', kind: 'done' }], NOW)
    const after = (await loadBotMemory(paths, 'daon')).facts
    expect(after).toHaveLength(200)
    expect(after.filter(one => one.id.startsWith('t')).map(one => one.id)).toEqual(told.map(one => one.id))
    expect(after.at(-1)!.text).toBe('튤립 조사 → 찾았어요')
  })
})
