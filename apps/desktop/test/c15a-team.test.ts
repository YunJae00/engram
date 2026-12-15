import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { continuationPrompt, createBot, createTask, listTasks, updateTask, type AgentTool, type DelegatedTask, type VaultPaths } from 'core'
import { type TurnKit } from '../src/main/team-runner.js'
import { teamRunner } from './peer-room.js'
import { asides, turnGoals } from '../src/main/turn-state.js'
import { readCard } from '../../../packages/core/test/result-card.js'
import { updateBot } from 'core/src/bots'
import { fakeClock } from './helpers/fake-clock.js'

beforeEach(() => { fakeClock() })

type Run = NonNullable<Parameters<typeof teamRunner>[0]['run']>
const handBack = (tools: AgentTool[], items: { text: string; sources: string[]; date?: string }[]) => tools.find(t => t.name === 'hand_back')!.run({ items, status: 'done' }, { task: '' })
const temporary = async (tag: string): Promise<VaultPaths> => {
  const root = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(root, { recursive: true })
  return { cache: join(await mkdtemp(join(root, `engram-c15a-${tag}-`)), '.engram') } as unknown as VaultPaths
}
afterEach(() => { turnGoals.delete('bot-b1'); asides.delete('bot-b1') })
type HandBack = { who: string; part?: string; state: string; result?: string; sources?: string[] }
const handed = (task: DelegatedTask): HandBack[] => readCard(continuationPrompt(task, 'report')).parts

it('C5 class: a quick model that would take 4.5 s is never asked about a teammate\'s answer: two entries without their days reach the hand-back as written, after one model run', async () => {
  const paths = await temporary('no-judge')
  for (const name of ['엔그램', '보람']) await updateBot(paths, (await createBot(paths, { name })).id, name === '엔그램' ? {} : { label: '팀원' })
  const brief = '다음 달 동네 벼룩시장 일정 정리'
  const created = await createTask(paths, `보람한테 맡겨: ${brief}`, 'b1')
  await updateTask(paths, created.id, t => { t.state = 'running'; t.turns = 1 })
  const PAGE = 'https://market.example.kr/flea/2026'
  const prompts: string[] = []
  const run: Run = async (deps, prompt, options = {}) => { options.onStart?.(); prompts.push(prompt); await handBack(deps.tools, [{ text: '성북 벼룩시장이 12월에 열려요.', sources: [PAGE] }, { text: '마포 헌책 장터가 12월에 열려요.', sources: [PAGE] }]); return { answer: '', steps: [], fellBack: false } }
  const asked: string[] = []
  const quick = (prompt: string): Promise<string | undefined> => { asked.push(prompt); return new Promise(resolve => setTimeout(() => resolve('{"keep":[1,2]}'), 4_500)) }
  const search: AgentTool = { name: 'search_web', description: '', argsSchema: {}, run: async args => `results for "${String(args['query'])}" at https://search.example/?q=x:\n- 동네 벼룩시장 — ${PAGE} — 12월 — 2026` }
  const team = teamRunner({ paths, askFor: () => undefined, waitingForPerson: () => false, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, run })
  const kit: TurnKit = { engine: { id: 'claude', quick } as unknown as TurnKit['engine'], workdir: {} as TurnKit['workdir'], guided: false, said: () => '', toolsFor: async lane => [...team.tools(lane, kit, () => undefined), search] }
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
  expect(m.handBack?.items.map(f => [f.text, f.sources])).toEqual([['성북 벼룩시장이 12월에 열려요.', [PAGE]], ['마포 헌책 장터가 12월에 열려요.', [PAGE]]])
  const back = handed(task)
  expect(back).toHaveLength(1)
  expect(back[0]).toMatchObject({ who: '보람', state: 'done' })
  expect(back[0]!.result).toBe(m.result)
  expect(back[0]!.result).toBe('성북 벼룩시장이 12월에 열려요.\n마포 헌책 장터가 12월에 열려요.')
  expect(back[0]!.sources).toEqual([PAGE, PAGE])
}, 20_000)

it('each teammate\'s hand-back, a handed-over writer\'s pieces too, reaches the one result card under that teammate\'s name with its own words and pages', async () => {
  const paths = await temporary('handed')
  for (const name of ['엔그램', '다온', '세린', '우진']) await updateBot(paths, (await createBot(paths, { name })).id, name === '엔그램' ? {} : { label: '팀원' })
  const created = await createTask(paths, '도서관 겨울 휴관일이랑 야간 개방 알아보고 안내 문구도 써 줘', 'b1')
  await updateTask(paths, created.id, t => { t.state = 'running'; t.turns = 1 })
  const CLOSED = 'https://library.example.kr/notice/winter', NIGHT = 'https://library.example.kr/night'
  const prompts = new Map<string, string>()
  const run: Run = async (deps, prompt, options = {}) => {
    options.onStart?.()
    const who = ['다온', '세린', '우진'].find(name => options.persona?.who.includes(name))!
    prompts.set(who, prompt)
    await handBack(deps.tools, who === '다온' ? [{ text: '겨울 휴관은 1월 첫째 주예요.', sources: [CLOSED], date: '2027-01-04' }] : who === '세린' ? [{ text: '야간 개방은 평일 밤 10시까지예요.', sources: [NIGHT] }] : [{ text: '겨울에도 책은 쉬지 않아요', sources: [NIGHT] }, { text: '밤 10시까지 열려 있어요', sources: [NIGHT] }])
    return { answer: '', steps: [], fellBack: false }
  }
  const team = teamRunner({ paths, askFor: () => undefined, waitingForPerson: () => false, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, run })
  const task = async () => (await listTasks(paths)).find(t => t.id === created.id)!
  const cards: HandBack[][] = []
  team.reportTo(async () => { cards.push(handed(await task())) })
  const kit: TurnKit = { engine: { id: 'claude' } as unknown as TurnKit['engine'], workdir: {} as TurnKit['workdir'], guided: false, said: () => '', toolsFor: async lane => team.tools(lane, kit, () => undefined) }
  const out = JSON.parse(await team.tools('bot-b1', kit, () => undefined).find(t => t.name === 'assign')!.run({ ask: '도서관 겨울 휴관일이랑 야간 개방 알아보고 안내 문구도 써 줘', parts: [{ who: '다온', brief: '도서관 겨울 휴관일 찾기' }, { who: '세린', brief: '도서관 야간 개방 시간 찾기' }], then: { after: '세린', who: '우진', brief: '안내 문구를 2개 쓰기' } }, { task: '' })) as { started: { who: string; thenTo?: string }[] }
  expect(out.started).toMatchObject([{ who: '다온' }, { who: '세린', thenTo: '우진' }])
  await vi.waitFor(() => expect(cards).toHaveLength(1))
  expect(prompts.get('우진')).toContain('야간 개방은 평일 밤 10시까지예요.')
  expect(prompts.get('우진')).toContain(NIGHT)
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(cards).toHaveLength(1)
  const [card] = cards as [HandBack[]]
  expect(card.map(one => [one.who, one.state])).toEqual([['다온', 'done'], ['세린', 'done'], ['우진', 'done']])
  expect(card[0]).toMatchObject({ result: '겨울 휴관은 1월 첫째 주예요. (2027-01-04)', sources: [CLOSED] })
  expect(card[1]).toMatchObject({ result: '야간 개방은 평일 밤 10시까지예요.', sources: [NIGHT] })
  expect(card[2]).toMatchObject({ result: '겨울에도 책은 쉬지 않아요\n밤 10시까지 열려 있어요', sources: [NIGHT, NIGHT] })
}, 20_000)
