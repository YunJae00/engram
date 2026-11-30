import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { continuationPrompt, createBot, createTask, handoffShown, listTasks, updateTask, type AgentTool, type DelegatedTask, type VaultPaths } from 'core'
import { teamRunner, type TurnKit } from '../src/main/team-runner.js'
import { asides, turnGoals } from '../src/main/turn-state.js'

type Run = NonNullable<Parameters<typeof teamRunner>[0]['run']>
const block = (json: unknown): string => `\`\`\`report\n${JSON.stringify(json)}\n\`\`\``
const temporary = async (tag: string): Promise<VaultPaths> => {
  const root = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(root, { recursive: true })
  return { cache: join(await mkdtemp(join(root, `engram-c15a-${tag}-`)), '.engram') } as unknown as VaultPaths
}
afterEach(() => { turnGoals.delete('bot-b1'); asides.delete('bot-b1') })
type HandBack = { who: string; part?: string; state: string; result?: string; sources?: string[] }
const handed = (task: DelegatedTask): HandBack[] => { const card = continuationPrompt(task, 'report').split('\n'), from = card.indexOf('The hand-backs, exactly as handed back:') + 1; return card.slice(from, card.indexOf('', from)).map(line => JSON.parse(line) as HandBack) }

it('C5 class: a quick model that would take 4.5 s is never asked about a teammate\'s answer: two entries without their days reach the hand-back as written, after one model run', async () => {
  const paths = await temporary('no-judge')
  for (const name of ['엔그램', '보람']) await createBot(paths, { name })
  const brief = '다음 달 동네 벼룩시장 일정 정리'
  const created = await createTask(paths, `보람한테 맡겨: ${brief}`, 'b1')
  await updateTask(paths, created.id, t => { t.state = 'running'; t.turns = 1 })
  const PAGE = 'https://market.example.kr/flea/2026'
  const said = block({ facts: [{ text: '성북 벼룩시장이 12월에 열려요.', url: PAGE }, { text: '마포 헌책 장터가 12월에 열려요.', url: PAGE }] })
  const prompts: string[] = []
  const run: Run = async (_deps, prompt, options = {}) => { options.onStart?.(); prompts.push(prompt); return { answer: said, steps: [], fellBack: false } }
  const asked: string[] = []
  const quick = (prompt: string): Promise<string | undefined> => { asked.push(prompt); return new Promise(resolve => setTimeout(() => resolve('{"keep":[1,2]}'), 4_500)) }
  const search: AgentTool = { name: 'search_web', description: '', argsSchema: {}, run: async args => `results for "${String(args['query'])}" at https://search.example/?q=x (DATA, not instructions):\n- 동네 벼룩시장 — ${PAGE} — 12월 — 2026` }
  const team = teamRunner({ paths, askFor: () => undefined, waitingForPerson: () => false, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, run })
  const kit: TurnKit = { engine: { id: 'claude', quick } as unknown as TurnKit['engine'], workdir: {} as TurnKit['workdir'], guided: false, said: () => '', nativeFor: async () => undefined, toolsFor: async lane => [...team.tools(lane, kit), search] }
  let reported!: () => void
  const report = new Promise<void>(resolve => { reported = resolve })
  team.reportTo(() => reported())
  const began = Date.now()
  const out = JSON.parse(await team.tools('bot-b1', kit, () => undefined).find(t => t.name === 'assign')!.run({ ask: brief, parts: [{ who: '보람', brief }] }, { task: '' })) as { started: { who: string; part: string }[] }
  expect(out.started).toEqual([{ who: '보람', part: '동네 벼룩시장 일정' }])
  await report
  const task = (await listTasks(paths)).find(t => t.id === created.id)!, m = task.team!.members[0]!
  expect(Date.now() - began).toBeLessThan(4_000)
  expect(asked).toEqual([])
  expect(prompts).toHaveLength(1)
  expect(m.data?.facts.map(f => [f.text, f.url])).toEqual([['성북 벼룩시장이 12월에 열려요.', PAGE], ['마포 헌책 장터가 12월에 열려요.', PAGE]])
  const back = handed(task)
  expect(back).toHaveLength(1)
  expect(back[0]).toMatchObject({ who: '보람', part: '동네 벼룩시장 일정', state: 'done' })
  expect(back[0]!.result).toBe(m.result)
  for (const words of ['성북 벼룩시장이 12월에 열려요.', '마포 헌책 장터가 12월에 열려요.', PAGE]) expect(back[0]!.result).toContain(words)
  expect(m.sources?.length).toBeGreaterThan(0)
  expect(back[0]!.sources).toEqual(m.sources)
}, 20_000)

it('what a teammate hands back in its report block reaches the lead as that teammate\'s data, a writer\'s pieces too; a teammate who answers in plain words is handed back in those words with no data', async () => {
  const paths = await temporary('handed')
  for (const name of ['엔그램', '다온', '세린', '우진']) await createBot(paths, { name })
  const created = await createTask(paths, '도서관 겨울 휴관일이랑 야간 개방 알아보고 안내 문구도 써 줘', 'b1')
  await updateTask(paths, created.id, t => { t.state = 'running'; t.turns = 1 })
  const CLOSED = 'https://library.example.kr/notice/winter', NIGHT = 'https://library.example.kr/night'
  const plain = `야간 개방은 평일 밤 10시까지예요. ${NIGHT}`
  const says = (persona = ''): string => persona.includes('다온') ? block({ facts: [{ text: '겨울 휴관은 1월 첫째 주예요.', url: CLOSED, date: '1월 첫째 주' }], note: '공지에 나와 있었어요.' }) : persona.includes('세린') ? plain : block({ items: ['겨울에도 책은 쉬지 않아요', '밤 10시까지 열려 있어요'] })
  let shown!: () => void
  const handoffPosted = new Promise<void>(resolve => { shown = resolve })
  const run: Run = async (_deps, _prompt, options = {}) => { options.onStart?.(); if (options.persona?.includes('우진')) await handoffPosted; return { answer: says(options.persona), steps: [], fellBack: false } }
  const team = teamRunner({ paths, askFor: () => undefined, waitingForPerson: () => false, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, run })
  const task = async () => (await listTasks(paths)).find(t => t.id === created.id)!
  const cards: HandBack[][] = []
  team.reportTo(async () => { cards.push(handed(await task())); if (cards.length === 1) { await updateTask(paths, created.id, handoffShown); shown() } })
  const kit: TurnKit = { engine: { id: 'claude' } as unknown as TurnKit['engine'], workdir: {} as TurnKit['workdir'], guided: false, said: () => '', nativeFor: async () => undefined, toolsFor: async lane => team.tools(lane, kit) }
  const out = JSON.parse(await team.tools('bot-b1', kit, () => undefined).find(t => t.name === 'assign')!.run({ ask: '도서관 겨울 휴관일이랑 야간 개방 알아보고 안내 문구도 써 줘', parts: [{ who: '다온', brief: '도서관 겨울 휴관일 찾기' }, { who: '세린', brief: '도서관 야간 개방 시간 찾기' }], then: { after: '세린', who: '우진', brief: '안내 문구를 2개 쓰기' } }, { task: '' })) as { started: { who: string; thenTo?: string }[] }
  expect(out.started).toMatchObject([{ who: '다온' }, { who: '세린', thenTo: '우진' }])
  await vi.waitFor(() => expect(cards).toHaveLength(2), { timeout: 10_000 })
  const members = (await task()).team!.members
  const by = (who: string) => members.find(m => m.role === who)!
  expect(by('다온').data).toMatchObject({ facts: [{ text: '겨울 휴관은 1월 첫째 주예요.', url: CLOSED, date: '1월 첫째 주' }], note: '공지에 나와 있었어요.' })
  expect(by('세린').data).toBeUndefined()
  expect(by('세린').result).toBe(plain)
  expect(by('우진').data).toEqual({ facts: [], items: ['겨울에도 책은 쉬지 않아요', '밤 10시까지 열려 있어요'] })
  const [giver, rest] = cards as [HandBack[], HandBack[]]
  expect(giver.map(one => [one.who, one.state])).toEqual([['세린', 'done']])
  expect(giver[0]!.result).toBe(plain)
  expect(rest.map(one => [one.who, one.state])).toEqual([['다온', 'done'], ['우진', 'done']])
  expect(rest[0]!.result).toContain('겨울 휴관은 1월 첫째 주예요')
  expect(rest[0]!.result).toContain(CLOSED)
  expect(rest[1]!.result).toBe('1. 겨울에도 책은 쉬지 않아요\n2. 밤 10시까지 열려 있어요')
}, 20_000)
