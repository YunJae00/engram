import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { KIND_BUDGET, loadBotMemory, memoryBlock, PERSON_MEMORY, recallFacts, recordFacts, type BotFact } from '../src/bot-memory.js'
import { botTools } from '../src/bot-tools.js'
import { createBot } from '../src/bots.js'
import { employeeWriteBack, TEAM_MEMORY, teamDone } from '../src/company-tools.js'
import { initVault, type VaultPaths } from '../src/vault.js'
import { copyRefused, tmpVaultRoot } from './helpers.js'

vi.mock('node:fs/promises', async real => { const fs = await real<typeof import('node:fs/promises')>(); return { ...fs, cp: vi.fn(fs.cp) } })

const NOW = new Date('2026-12-06T03:00:00Z')
const MEMORY_CEILING = 2037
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
    vi.mocked(cp).mockRejectedValueOnce(copyRefused())
    await expect(recordFacts(paths, 'florist', ['꽃병은 매주 월요일에 씻는다'], NOW)).rejects.toThrow()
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

describe('one function builds the remembered block by kind', () => {
  const at = (n: number, extra: Partial<BotFact> = {}): Pick<BotFact, 'at' | 'touchedAt'> => ({ at: day(n), touchedAt: day(n), ...extra })
  const file = (facts: BotFact[]) => ({ facts, turns: 1 })
  const none = file([])
  const under = (block: string, label: string) => { const lines = block.split('\n'), from = lines.indexOf(label); if (from < 0) return []; const rest = lines.slice(from + 1); const end = rest.findIndex(line => !line.startsWith('- ')); return end < 0 ? rest : rest.slice(0, end) }

  it('a way of working said 90 days ago stays in the block under its label beside 40 newer pieces of ongoing work', () => {
    const work = Array.from({ length: 40 }, (_, n): BotFact => ({ id: `w${n}`, text: `어버이날 꽃바구니 ${n}번 주문 준비 중`, ...at(n % 7), kind: 'project' }))
    const rule: BotFact = { id: 'r', text: '청구서 파일 이름은 날짜로 시작한다', ...at(90), kind: 'how' }
    const block = memoryBlock(file([...work, rule]), none, '이번 주 주문 정리해줘', NOW)
    expect(under(block, 'How they want things done:')).toEqual(['- (2026-09-07) 청구서 파일 이름은 날짜로 시작한다'])
    expect(under(block, 'Their ongoing work:').length).toBeLessThanOrEqual(KIND_BUDGET.project.lines)
  })

  it('a teammate\'s 30 newer job lines leave both things it was told in its block, with at most four job lines', () => {
    const jobs = Array.from({ length: 30 }, (_, n): BotFact => ({ id: `j${n}`, text: `튤립 시세 조사 ${n}번 → 찾았어요 (다온, 2026-12-0${n % 6 + 1})`, ...at(n % 5), kind: 'done' }))
    const told: BotFact[] = [{ id: 't1', text: '도매 시장은 새벽 4시에 연다', ...at(50), kind: 'how', told: true }, { id: 't2', text: '시세는 한 단 기준으로 적는다', ...at(70), told: true }]
    const block = memoryBlock(none, file([...jobs, ...told]), '장미 시세 찾아줘', NOW)
    for (const one of told) expect(block).toContain(one.text)
    expect(under(block, 'Jobs you finished:').length).toBeLessThanOrEqual(4)
    expect(under(block, 'Jobs you finished:').length).toBeGreaterThan(0)
  })

  it('the oldest of 30 facts about the person is shown when it shares a word with the ask, not otherwise, and search_memory still finds it', async () => {
    const many = Array.from({ length: 29 }, (_, n): BotFact => ({ id: `p${n}`, text: `단골 손님 ${n}번은 오전에 들른다`, ...at(n), kind: 'profile' }))
    const oldest: BotFact = { id: 'o', text: '가게 앞치마 치수는 라지다', ...at(120), kind: 'profile' }
    expect(memoryBlock(file([...many, oldest]), none, '앞치마 새로 주문할 때 치수 뭐로 해?', NOW)).toContain(oldest.text)
    expect(memoryBlock(file([...many, oldest]), none, '오늘 날씨 어때?', NOW)).not.toContain(oldest.text)
    const paths = await vault()
    await plant(paths, PERSON_MEMORY, [...many, oldest])
    const search = botTools({ paths, retrieve: async () => [], facts: query => recallFacts(paths, '', query) }).find(tool => tool.name === 'search_memory')!
    expect(await search.run({ query: '앞치마' }, { task: '앞치마' })).toContain(oldest.text)
  })

  it('a fact that shares a word with the ask is shown whichever file holds it, even when the other file fills that kind', () => {
    for (const kind of ['how', 'profile', 'project'] as const) {
      const crowd = (prefix: string) => file(Array.from({ length: 12 }, (_, n): BotFact => ({ id: `${prefix}${n}`, text: `배송 기사 ${n}번은 오후에 들른다`, ...at(n), kind, told: true })))
      const match: BotFact = { id: 'm', text: '내 자전거 보관함 번호는 17번이다', ...at(200), kind, told: true }
      const ask = '자전거 보관함 번호 몇 번이었지?'
      expect(memoryBlock(file([match]), crowd('o'), ask, NOW)).toContain(match.text)
      expect(memoryBlock(crowd('p'), file([match]), ask, NOW)).toContain(match.text)
      expect(memoryBlock(file([match]), crowd('o'), '오늘 점심 뭐 먹지?', NOW)).not.toContain(match.text)
    }
  })

  it('facts with no kind sit under the profile label and an empty store gives no block at all', () => {
    expect(under(memoryBlock(file([{ id: 'a', text: '꽃집은 망원동에 있다', ...at(3) }]), none, '', NOW), 'Who they are and who they work with:')).toEqual(['- (2026-12-03) 꽃집은 망원동에 있다'])
    expect(memoryBlock(none, none, '꽃 주문', NOW)).toBe('')
  })

  it('never grows past its ceiling, whatever the stores hold', () => {
    const kinds = ['how', 'profile', 'project', 'done', undefined] as const
    const full = (prefix: string) => file(Array.from({ length: 200 }, (_, n): BotFact => ({ id: `${prefix}${n}`, text: `${prefix}${n} ${'꽃'.repeat(10 + (n % 8) * 20)}`, ...at(n % 60), ...(kinds[n % 5] ? { kind: kinds[n % 5] } : {}) })))
    const block = memoryBlock(full('p'), full('o'), '꽃', NOW)
    expect(block.length).toBeLessThanOrEqual(MEMORY_CEILING)
    expect(block.split('\n').filter(line => line.startsWith('- ')).length).toBeLessThanOrEqual(26)
  })

  it('a teammate\'s part reads its own file and the person\'s through the same block, with its brief as the ask', async () => {
    const paths = await vault()
    const daon = await createBot(paths, { name: '다온', purpose: '꽃 시세를 찾아요' })
    await recordFacts(paths, PERSON_MEMORY, [{ text: '시세는 부가세 포함으로 적는다', kind: 'how' }], NOW)
    await recordFacts(paths, daon.id, [{ text: '도매 시장은 새벽 4시에 연다', kind: 'how', told: true }], NOW)
    const memory = memoryBlock(await loadBotMemory(paths, PERSON_MEMORY), await loadBotMemory(paths, daon.id), '장미 시세 찾아줘', NOW)
    expect(memory).toContain('시세는 부가세 포함으로 적는다')
    expect(memory).toContain('도매 시장은 새벽 4시에 연다')
    expect(memoryBlock(await loadBotMemory(paths, PERSON_MEMORY), await loadBotMemory(paths, 'another-bot'), '장미 시세 찾아줘', NOW)).not.toContain('도매 시장은 새벽 4시에 연다')
  })
})
