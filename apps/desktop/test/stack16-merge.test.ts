import { existsSync } from 'node:fs'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AUTO_REVIEW, continuationPrompt, createBot, createTask, employeeWriteBack, listTasks, loadBots, MockEngine, runToolSession, settleMember, teamTool, updateTask, type AgentTool, type DelegatedTask, type EngineCwd, type TeamMember, type ToolSessionJob, type ToolSessionResult, type VaultPaths } from 'core'
vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))
vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('../src/main/engine-health.js', () => ({ broadcast: vi.fn() }))
import { answer as answerTurn, openWorld, placeOfWorld } from '../src/main/answer.js'
import { ownWork } from './helpers/own-work.js'
import { type TurnKit } from '../src/main/team-runner.js'
import { teamRunner } from './peer-room.js'
import { assigned } from './assigned.js'
import { promptFor, SPEAK_RULE } from '../../../packages/core/src/prompt.js'
import { judged, JUDGED, openRuleLines } from '../../../packages/core/test/rules.js'
import { fakeClock } from './helpers/fake-clock.js'
import { readCard } from '../../../packages/core/test/result-card.js'

beforeEach(() => { fakeClock() })

type Run = NonNullable<Parameters<typeof teamRunner>[0]['run']>
const card = (members: TeamMember[]): string => continuationPrompt({ id: 'job', goal: '', botId: 'lead', state: 'running', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [], team: { members, hires: members.length, maxHires: 8, maxDepth: 3, big: false } } as DelegatedTask, 'report')
const handed = (members: TeamMember[]) => readCard(card(members)).parts
const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const vault = async (tag: string): Promise<VaultPaths> => { await mkdir(temporary, { recursive: true }); return { cache: join(await mkdtemp(join(temporary, `engram-s16-${tag}-`)), '.engram') } as unknown as VaultPaths }
const PAGE: Record<string, string> = { 강릉: 'https://surf.example/gangneung', 속초: 'https://surf.example/sokcho', 양양: 'https://surf.example/yangyang', 고성: 'https://surf.example/goseong' }
const results = (query: string, rows: string[]): string => [`results for "${query}" at https://search.example/?q=${encodeURIComponent(query)}:`, ...rows].join('\n')
afterEach(() => { vi.useRealTimers() })
const tick = (ms: number, signal?: AbortSignal): Promise<void> => new Promise((resolve, reject) => { const timer = setTimeout(resolve, ms); signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('aborted')) }, { once: true }) })
const own = (town: string): string => `${town}은 이번 주말 파도가 1m 안팎이에요. [${town} 파도 예보](${PAGE[town]})`

async function lane(tag: string, ask: string, opts: { searchMs?: number; modelMs?: number; silent?: string } = {}) {
  const paths = await vault(tag)
  const created = await createTask(paths, ask, 'b1')
  await updateTask(paths, created.id, t => { t.state = 'running'; t.turns = 1 })
  const models: string[] = [], quick: string[] = [], searches: string[] = []
  const search: AgentTool = { name: 'search_web', effect: 'read', description: '', argsSchema: {}, acts: false, run: async (args, context) => {
    const q = String(args['query']); searches.push(q); await tick(opts.searchMs ?? 0, context.signal)
    const town = Object.keys(PAGE).find(name => q.includes(name)) ?? '강릉'
    return results(q, [`- ${town} 이번 주말 파도 1m 안팎 — ${PAGE[town]} — 예보 — 11월 20일`])
  } }
  const run: Run = async (deps, prompt, options = {}) => {
    options.onStart?.()
    const part = prompt.split('Your part:\n')[1]?.split('\n')[0] ?? '', town = Object.keys(PAGE).find(name => part.includes(name)) ?? '강릉'
    models.push(town)
    const tool = deps.tools?.find(t => t.name === 'search_web')
    if (tool) await tool.run({ query: `${town} 서핑 파도` }, { task: prompt, ...(options.signal ? { signal: options.signal } : {}) })
    await tick(opts.modelMs ?? 0, options.signal)
    if (town !== opts.silent) await deps.tools.find(t => t.name === 'hand_back')!.run({ items: [{ text: own(town), sources: [PAGE[town]!] }], status: 'done' }, { task: '' })
    return { answer: '', steps: [], fellBack: false }
  }
  const engine = { id: 'claude', quick: async (prompt: string) => { quick.push(prompt); return undefined } } as unknown as TurnKit['engine']
  const team = teamRunner({ paths, askFor: () => undefined, waitingForPerson: () => false, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, run })
  const kit: TurnKit = { engine, workdir: {} as TurnKit['workdir'], guided: false, said: () => ask, toolsFor: async one => [...team.tools(one, kit, () => undefined), search] }
  const tools = team.tools('bot-b1', kit, () => undefined)
  const job = (towns: string[]) => assigned(paths, team, kit, created.id, parts(towns), ask)
  const steer = (args: Record<string, unknown>) => tools.find(t => t.name === 'steer')!.run(args, { task: '' })
  const stored = async () => (await listTasks(paths))[0]!.team!.members
  return { paths, job, steer, stored, team, assign: tools.find(t => t.name === 'assign')!, models, quick, searches, since: Date.now() }
}
const parts = (towns: string[]) => towns.map(town => ({ brief: `${town} 이번 주말 서핑 파도 높이` }))
const modelSearches = (searches: string[]) => searches.filter(query => query.endsWith('서핑 파도'))
const SPLIT = '강릉 속초 양양 토요일 서핑 파도 견줘줘'

describe('stack-16: judge fields reach the writer (c16b → c16a)', () => {
  it('no judge stands between a helper and the lead: each helper\'s own sentence, with its value and its page, is what the lead is handed, under the note that shapes the one answer', async () => {
    const { job, quick } = await lane('fields', '강릉 속초 이번 주말 파도 각각')
    const members = await job(['강릉', '속초'])
    const out = handed(members)
    expect(out.map(m => m.result)).toEqual([own('강릉'), own('속초')])
    expect(out.map(m => m.sources)).toEqual(members.map(m => m.sources))
    expect(out.map(m => m.sources)).toEqual([[PAGE['강릉']], [PAGE['속초']]])
    expect(members.map(m => m.review)).toEqual([{ ok: true, note: AUTO_REVIEW }, { ok: true, note: AUTO_REVIEW }])
    expect(quick).toEqual([])
    expect(out).toHaveLength(2)
  })
})

describe('stack-16: missing on the team path (c16c inside c16a)', () => {
  it('a helper that hands nothing back is handed over as unfinished with no words, beside the others\' own words; the host makes up no sentence from what it read, writes no table and asks no check', async () => {
    const { job, quick, models } = await lane('missing', '강릉 속초 고성 파도 각각', { silent: '고성' })
    const members = await job(['강릉', '속초', '고성'])
    const out = handed(members)
    expect(out.slice(0, 2).map(m => m.result)).toEqual([own('강릉'), own('속초')])
    expect(out[2]).toEqual({ who: members[2]!.topic, state: 'ended:no-result' })
    expect(models.sort()).toEqual(['강릉', '고성', '고성', '속초'])
    expect(quick).toEqual([])
    expect(out).toHaveLength(3)
  })
})

describe('stack-16: one clock, steer, stop and call counts on the anonymous split', () => {
  it('a 3-part split with slow searches and slow helpers hands over before 35 s with three model calls, one search of its own each and no host round', async () => {
    const { job, assign, quick, models, searches, since } = await lane('clock', SPLIT, { searchMs: 400, modelMs: 900 })
    const text = card(await job(['강릉', '속초', '양양']))
    expect(Date.now() - since).toBeLessThan(35_000)
    for (const town of ['강릉', '속초', '양양']) { expect(text).toContain(own(town).slice(0, 12)); expect(text).toContain(PAGE[town]) }
    expect(assign.closes).toBeUndefined()
    expect(modelSearches(searches)).toHaveLength(3)
    expect(searches).toHaveLength(3)
    expect(models).toHaveLength(3)
    expect(quick).toEqual([])
  }, 45_000)

  it('a part added mid-work is handed over with the first three, each in its own words, in the same job', async () => {
    const { job, steer, stored } = await lane('steer', SPLIT, { modelMs: 80 })
    const done = job(['강릉', '속초', '양양'])
    await vi.waitFor(async () => expect((await stored()).map(m => [m.state, m.result])).toEqual([['working', undefined], ['working', undefined], ['working', undefined]]))
    expect(JSON.parse(await steer({ ask: `${SPLIT}, 고성도`, add: parts(['고성']) })).started).toHaveLength(1)
    await done
    await vi.waitFor(async () => expect((await stored()).map(m => m.result)).toEqual(['강릉', '속초', '양양', '고성'].map(own)))
  })

  it.each([['a helper\'s search', { searchMs: 5000 }, 50], ['a helper\'s writing', { modelMs: 5000 }, 300]] as const)('"멈춰" during %s halts within 3 s and nothing is written after', async (_what, timing, stopAt) => {
    const { job, team, stored, quick, models } = await lane('stop', SPLIT, timing)
    let reported = false
    void job(['강릉', '속초', '양양']).then(() => { reported = true })
    await tick(stopAt)
    const began = Date.now()
    await team.stop('bot-b1')
    expect(Date.now() - began).toBeLessThan(3000)
    for (const m of await stored()) { expect(m.state).toBe('released'); expect(m.result).toBeUndefined() }
    const calls = models.length
    await tick(300)
    expect(models.length).toBe(calls)
    expect(reported).toBe(false)
    expect(quick).toEqual([])
  }, 15_000)

  it('the team\'s week answer is the lead model\'s one step: a stop ends it at once, and what it had not finished is never posted', async () => {
    const paths = await vault('summary')
    for (const name of ['엔그램', '하람']) await createBot(paths, { name })
    const bots = await loadBots(paths), haram = bots.find(bot => bot.name === '하람')!
    await employeeWriteBack(paths, { botId: haram.id, brief: '양양 서핑 강습 요금 조사', result: '양양 서핑 강습은 5만 원부터예요.' })
    const ask = '요번 주 팀원들이 한 일 들려줘'
    expect(await teamTool(paths, () => undefined).run({ done: ['2000-01-01', '2999-12-31'] }, { task: '' })).toContain('양양 서핑 강습 요금 조사 → 양양 서핑 강습은 5만 원부터예요.')
    let asked = 0
    class Hung extends MockEngine { runTools(job: ToolSessionJob): Promise<ToolSessionResult> { asked++; return new Promise((_resolve, reject) => job.signal?.addEventListener('abort', () => reject(new Error('stopped')))) } }
    class Typed extends MockEngine { constructor(private draft: string) { super() } runTools(): Promise<ToolSessionResult> { return Promise.resolve({ answer: this.draft }) } }
    const ctl = new AbortController()
    setTimeout(() => ctl.abort(), 100)
    const began = Date.now()
    const out = await runToolSession({ engine: new Hung(), workdir: 'C:/tmp' as EngineCwd, tools: [] }, ask, { signal: ctl.signal }).catch(() => undefined)
    expect(Date.now() - began).toBeLessThan(1000)
    expect(asked).toBe(1)
    expect(out?.answer ?? '').not.toContain('하람')
    const whole = '하람이 양양 서핑 강습 요금을 알아봤어요.\n\n강습은 5만 원부터라고 해요.'
    expect((await runToolSession({ engine: new Typed(whole), workdir: 'C:/tmp' as EngineCwd, tools: [] }, ask)).answer).toBe(whole)
  })

  it('"멈춰" during a desk build the lead handed to its own part ends the part at once as stopped: no result is kept for a file that was not made', async () => {
    let built: Promise<string> | undefined, writing: Promise<string> | undefined
    const build: AgentTool = { name: 'word_write', effect: 'act', description: '', argsSchema: { type: 'object', properties: {}, required: [] }, acts: true, run: (_args, context) => writing = new Promise<string>((_resolve, reject) => context.signal!.addEventListener('abort', () => reject(new Error('stopped')))) }
    const engine = new class extends MockEngine { async runTools(job: ToolSessionJob): Promise<ToolSessionResult> {
      const handOff = job.tools.find(tool => tool.name === 'build')
      if (handOff) { await Promise.resolve(handOff.run({ what: '회고 메모 워드' }, { task: '' })).catch(() => undefined); return { answer: '' } }
      built = job.tools.find(tool => tool.name === 'word_write')!.run({ title: '회고 메모' }) as Promise<string>
      await built
      return { answer: '원인이랑 대책으로 나눠 워드로 만들었어요.' }
    } }()
    await mkdir(temporary, { recursive: true })
    const world = await openWorld(await mkdtemp(join(temporary, 'engram-s16-stop-')), engine), ask = '회고 메모 워드로 정리해줘', work = await ownWork(world, ask, [build])
    await answerTurn(world, ask, { tools: [build, work.build] })
    await vi.waitFor(() => expect(writing).toBeDefined())
    const began = Date.now()
    await world.team!.stop(placeOfWorld(world).channel)
    await expect(writing).rejects.toThrow('stopped')
    await expect(built).rejects.toThrow()
    expect(Date.now() - began).toBeLessThan(3000)
    expect((await work.parts()).map(m => ({ state: m.state, ended: m.ended, result: m.result }))).toEqual([{ state: 'released', ended: 'stopped', result: undefined }])
    expect(existsSync(new URL('../src/main/desk-lane.ts', import.meta.url))).toBe(false)
  })
})

describe('stack-16: the person reads only a helper\'s own words', () => {
  it('a helper stopped at its limit before it hands back is unfinished: neither its unsent words nor what it read become a sentence, and the lead\'s draft is posted as written', async () => {
    const m: TeamMember = { id: 'h1', parentId: null, depth: 1, role: '여수 조사', topic: '여수', brief: '여수 밤바다 유람선 요금', lookup: true, background: true, state: 'working', sessionKey: 's', hiredAt: new Date().toISOString() }
    settleMember(m, { answer: '여수 밤바다 유람선은 성인 2만 원이에요. [여수관광](https://yeosu.example/cruise) 주말엔 저녁 7시와 9시에 출항하고, 예약은 전화로' }, new Date().toISOString())
    expect(m).toMatchObject({ state: 'done', unfinished: true })
    expect(m.result).toBeUndefined()
    expect(handed([m])).toEqual([{ who: '여수 조사', part: '여수', state: 'ended:no-result' }])
    const draft = '여수 유람선은 아직 확인 중이에요.'
    const shown = (await runToolSession({ engine: { id: 'mock', runTools: async () => ({ answer: draft }) } as never, workdir: '/x', tools: [] }, '여수 유람선 요금', {})).answer
    expect(shown).toBe(draft)
  })
})

describe('stack-16: a listing page taken apart keeps the person\'s language', () => {
  it('no items round is left; the reply rule itself asks for the person\'s language whatever the page\'s (an English conference page, a Korean thread)', () => {
    const work = promptFor({ task: '', flags: { engineId: 'claude', desktop: false } }).system
    expect(work).toContain(SPEAK_RULE)
    expect(judged(SPEAK_RULE, openRuleLines().join('\n'))).toEqual(JUDGED)
    expect(openRuleLines().join('\n').split(SPEAK_RULE)).toHaveLength(2)
    expect(work.split(SPEAK_RULE)).toHaveLength(2)
  })
})
