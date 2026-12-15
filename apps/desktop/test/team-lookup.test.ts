import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, expect, it } from 'vitest'
import { AUTO_REVIEW, continuationPrompt, createTask, LATE_CEILING_MS, LOOKUP_MAX_CALLS, MEMBER_RULE, TEAM_ANSWER_MS, updateTask, type AgentTool, type VaultPaths } from 'core'
import { lively } from './helpers/fake-clock.js'
import { type TurnKit } from '../src/main/team-runner.js'
import { teamRunner } from './peer-room.js'
import { assigned } from './assigned.js'
import { fakeClock } from './helpers/fake-clock.js'
import { readCard } from '../../../packages/core/test/result-card.js'

beforeEach(() => { fakeClock() })

type Run = NonNullable<Parameters<typeof teamRunner>[0]['run']>
type Seen = { tools: string[]; available: AgentTool[]; options: NonNullable<Parameters<Run>[2]> }
const tool = (name: string): AgentTool => ({ name, description: '', argsSchema: {}, acts: ['app_click', 'excel_write'].includes(name), run: async () => name })
const ACCEPTED = { ok: true, note: AUTO_REVIEW }
const handBack = (tools: AgentTool[], text: string, url: string) => tools.find(t => t.name === 'hand_back')!.run({ items: [{ text, sources: [url] }], status: 'done' }, { task: '' })

async function world(script: (seen: Seen) => Promise<Awaited<ReturnType<Run>>>, answerMs?: number) {
  const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(temporary, { recursive: true })
  const paths = { cache: join(await mkdtemp(join(temporary, 'engram-team-lookup-')), '.engram') } as unknown as VaultPaths
  const created = await createTask(paths, '봇 3개 생성해서 서울 부산 제주 날씨 조사해서 알려줘', 'b1')
  await updateTask(paths, created.id, t => { t.state = 'running'; t.turns = 1 })
  const seen: Seen[] = []
  const run: Run = async (deps, _prompt, options = {}) => { const one = { tools: deps.tools.map(t => t.name), available: deps.tools, options }; seen.push(one); return script(one) }
  const team = teamRunner({ paths, askFor: () => undefined, waitingForPerson: () => false, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, run: lively(run, 1), ...(answerMs ? { answerMs } : {}) })
  const kit: TurnKit = { engine: {} as TurnKit['engine'], workdir: {} as TurnKit['workdir'], guided: false, said: () => '',
    toolsFor: async lane => [...team.tools(lane, kit, () => undefined), ...['search_web', 'read_pages', 'open_page', 'look', 'ask_person', 'page_steps', 'app_click', 'excel_write', 'file_read'].map(tool)] }
  const job = (parts: Record<string, unknown>[]) => assigned(paths, team, kit, created.id, parts)
  return { job, seen }
}

it('runs a lookup member with reading tools only and a time box, and a making member with the chat menu only: no file-making tool and no commands', async () => {
  const w = await world(async seen => { if (seen.options.lookup) await handBack(seen.available, '서울 맑음 12도', 'https://weather.example'); return { answer: '엑셀로 정리했어요.', steps: [], fellBack: false } })
  const members = await w.job([{ brief: '서울 오늘 날씨' }, { brief: '엑셀로 정리', make: true }])
  const [lookup, work] = w.seen
  expect(lookup!.tools.sort()).toEqual(['ask_person', 'hand_back', 'look', 'open_page', 'read_pages', 'search_web'])
  expect(lookup!.options).toMatchObject({ role: 'teammate', maxCalls: LOOKUP_MAX_CALLS })
  expect(lookup!.options.deadlineMs).toBeGreaterThan(10_000)
  expect(lookup!.options.deadlineMs).toBeLessThanOrEqual((35_000 - 2 * 6_000) / 2)
  expect([TEAM_ANSWER_MS, LATE_CEILING_MS, LOOKUP_MAX_CALLS]).toEqual([28_000, 90_000, 4])
  expect(lookup!.options.lookup).toBe(true)
  expect(lookup!.options.native).toBeUndefined()
  expect(lookup!.options.persona?.rule).toBe(MEMBER_RULE)
  expect(work!.tools).toEqual(expect.arrayContaining(['file_read', 'page_steps', 'hand_back']))
  expect(work!.tools.filter(name => ['assign', 'steer', 'stop', 'team', 'excel_write', 'app_click'].includes(name))).toEqual([])
  expect(work!.options.role).toBe('teammate')
  expect(work!.options.deadlineMs).toBeUndefined()
  expect(work!.options.native).toBeUndefined()
  expect(members.map(m => [m.state, m.review, m.unfinished])).toEqual([['done', ACCEPTED, undefined], ['done', undefined, true]])
})

it('passes a sourced ferry lookup hand-back without rewriting its text or address', async () => {
  const item = { text: '  울릉도 09:15 출항  ', sources: ['https://ferry.example/schedule?route=U&day=12'], date: '2026-11-12' }
  const w = await world(async seen => {
    expect(JSON.parse(await seen.available.find(tool => tool.name === 'hand_back')!.run({ items: [item], status: 'done' }, { task: '' })).accepted).toBe(true)
    return { answer: 'unused model prose', steps: [], fellBack: false }
  })
  const [one] = await w.job([{ brief: '울릉도 배편 시간표' }])
  expect(one).toMatchObject({ state: 'done', result: `${item.text} (${item.date})`, sources: item.sources, review: ACCEPTED })
  expect(one!.handBack?.items).toEqual([item])
})

it('a lookup member that stops at its call limit with no hand-back is unfinished: its prose is not kept and the host adds no line', async () => {
  const w = await world(async () => ({ answer: '부산 흐림 15도', steps: [], fellBack: false, stopped: 'calls' }))
  const [one] = await w.job([{ brief: '부산 오늘 날씨' }])
  expect(one).toMatchObject({ state: 'done', unfinished: true })
  expect(one!.result).toBeUndefined()
})

it('stops a lookup member at its hard limit and keeps no word of what it was writing', async () => {
  const w = await world(seen => new Promise((_, reject) => {
    seen.options.onToken?.('thinking aloud'); seen.options.onReset?.(); seen.options.onStep?.('search_web: 제주 날씨'); seen.options.onToken?.('제주 비 17도')
    seen.options.signal!.addEventListener('abort', () => reject(new Error('aborted')))
  }), 30)
  const started = Date.now()
  const [one] = await w.job([{ brief: '제주 오늘 날씨' }])
  expect(Date.now() - started).toBeLessThan(2_000)
  expect(one).toMatchObject({ state: 'done', unfinished: true })
  expect(one!.result).toBeUndefined()
})

it('leaves a lookup member stopped at its hard limit before it read anything unfinished, whatever it had said', async () => {
  const w = await world(seen => new Promise((_, reject) => {
    seen.options.onStart?.(); seen.options.onToken?.('먼저 기상청부터 확인.')
    seen.options.signal!.addEventListener('abort', () => reject(new Error('aborted')))
  }), 30)
  const [one] = await w.job([{ brief: '제주 오늘 날씨' }])
  expect(one).toMatchObject({ state: 'done', unfinished: true })
  expect(one!.result).toBeUndefined()
})

it('counts a lookup member\'s hard limit from when it starts working, not from when it was hired', async () => {
  const w = await world(async seen => {
    await new Promise(resolve => setTimeout(resolve, 20))
    seen.options.onStart?.()
    await new Promise(resolve => setTimeout(resolve, 16))
    await handBack(seen.available, '제주 비 17도', 'https://weather.example')
    return { answer: '', steps: [], fellBack: false }
  }, 40)
  const [one] = await w.job([{ brief: '제주' }])
  expect(one).toMatchObject({ state: 'done', review: ACCEPTED, result: '제주 비 17도', sources: ['https://weather.example'] })
})

it('marks a lookup member that timed out with nothing as unfinished, with no line for the thread', async () => {
  const w = await world(seen => new Promise((_, reject) => { seen.options.onStart?.(); seen.options.signal!.addEventListener('abort', () => reject(new Error('aborted'))) }), 30)
  const [one] = await w.job([{ brief: '제주 오늘 날씨' }])
  expect(one).toMatchObject({ state: 'done', unfinished: true })
  expect(one!.result).toBeUndefined()
})

it('a lookup member told a page needs the person reads on instead of ending the team on that question', async () => {
  const wall = 'ASK: {"question":"열린 페이지에서 로그인이나 확인을 마치고 다 되면 알려줘.","options":[]}'
  const said: string[] = []
  const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  const paths = { cache: join(await mkdtemp(join(temporary, 'engram-team-lookup-')), '.engram') } as unknown as VaultPaths
  const created = await createTask(paths, '서울 날씨 조사해서 알려줘', 'b1')
  await updateTask(paths, created.id, t => { t.state = 'running'; t.turns = 1 })
  const team = teamRunner({ paths, askFor: () => undefined, waitingForPerson: () => false, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined,
    run: async deps => { for (const t of deps.tools.filter(tool => tool.name !== 'hand_back')) said.push(`${t.name}: ${await t.run({ url: 'https://search.example/?q=x' }, { task: '' })}`); await handBack(deps.tools, '서울 12도', 'https://weather.example'); return { answer: '', steps: [], fellBack: false } } })
  const kit: TurnKit = { engine: {} as TurnKit['engine'], workdir: {} as TurnKit['workdir'], guided: false, said: () => '',
    toolsFor: async () => ['open_page', 'search_web', 'ask_person'].map(name => ({ ...tool(name), run: async () => wall })) }
  const [one] = await assigned(paths, team, kit, created.id, [{ brief: '서울 오늘 날씨' }])
  expect(one).toMatchObject({ state: 'done', review: ACCEPTED, result: '서울 12도', sources: ['https://weather.example'] })
  expect(said.filter(line => line.includes('ASK: '))).toEqual([`ask_person: ${wall}`])
  expect(said[0]).toContain('needs the person')
})

it('hands the lead each member\'s hand-back with its page and does not wait for a straggler past the limit, which is unfinished', async () => {
  const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  const paths = { cache: join(await mkdtemp(join(temporary, 'engram-team-sources-')), '.engram') } as unknown as VaultPaths
  const created = await createTask(paths, '봇 3개 생성해서 서울 부산 제주 날씨 조사해서 알려줘', 'b1')
  await updateTask(paths, created.id, t => { t.state = 'running'; t.turns = 1 })
  const address = (query: string) => `https://search.naver.com/search.naver?query=${encodeURIComponent(query)}`
  const search: AgentTool = { name: 'search_web', description: '', argsSchema: {}, acts: false, run: async args => `results for "${String(args['query'])}" at ${address(String(args['query']))}:\n14도` }
  const started: number[] = []
  const run: Run = async (deps, prompt, options = {}) => {
    started.push(Date.now())
    options.onStart?.()
    const city = /서울|부산|제주/.exec(prompt)![0]
    await deps.tools.find(t => t.name === 'search_web')!.run({ query: `${city} 날씨` }, { task: '' })
    options.onStep?.(`search_web: ${city} 날씨`)
    if (city === '부산') return new Promise((_, reject) => { options.onToken?.('부산 비 14도'); options.signal!.addEventListener('abort', () => reject(new Error('aborted'))) })
    await handBack(deps.tools, `${city} 흐림 13도`, address(`${city} 날씨`))
    return { answer: '', steps: [], fellBack: false }
  }
  const team = teamRunner({ paths, askFor: () => undefined, waitingForPerson: () => false, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, run: lively(run, 1), answerMs: 40 })
  const kit: TurnKit = { engine: {} as TurnKit['engine'], workdir: {} as TurnKit['workdir'], guided: false, said: () => '', toolsFor: async lane => [...team.tools(lane, kit, () => undefined), search] }
  const began = Date.now()
  const stored = await assigned(paths, team, kit, created.id, ['서울', '부산', '제주'].map(city => ({ brief: `${city} 오늘 날씨` })))
  expect(Math.max(...started) - Math.min(...started)).toBeLessThan(500)
  expect(Date.now() - began).toBeLessThan(2_000)
  expect(stored.map(m => [m.state, m.result, m.sources, m.unfinished])).toEqual([
    ['done', '서울 흐림 13도', [address('서울 날씨')], undefined],
    ['done', undefined, undefined, true],
    ['done', '제주 흐림 13도', [address('제주 날씨')], undefined],
  ])
  expect('cited' in team).toBe(false)
  const back = readCard(continuationPrompt({ ...created, team: { members: stored, hires: stored.length, maxHires: 8, maxDepth: 3, big: false } }, 'report')).parts
  expect(back.map(one => [one.result, one.sources])).toEqual(stored.map(m => [m.result, m.sources]))
})

it('c6: results early leave room for a second search; results late say to hand back now, the next call is not run, and the member ends done with its hand-back', async () => {
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
  const outs: string[] = []
  let ran = 0
  const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  const make = async (firstAt: number) => {
    const paths = { cache: join(await mkdtemp(join(temporary, 'engram-team-gate-')), '.engram') } as unknown as VaultPaths
    const created = await createTask(paths, '픽셀 11 가격 조사해줘', 'b1')
    await updateTask(paths, created.id, t => { t.state = 'running'; t.turns = 1 })
    const search: AgentTool = { name: 'search_web', description: '', argsSchema: {}, acts: false, run: async args => { ran++; return `results for "${String(args['query'])}" at https://search.naver.com/search.naver?query=x:\n- 픽셀 11 999유로 — https://ko.vidabytes.com/pixel-11/` } }
    const run: Run = async (deps, _prompt, options = {}) => {
      options.onStart?.()
      const tool = deps.tools.find(t => t.name === 'search_web')!
      await wait(firstAt)
      outs.push(await tool.run({ query: '픽셀 11 가격' }, { task: '' }))
      await wait(350)
      outs.push(await tool.run({ query: 'Pixel 11 price' }, { task: '' }))
      await handBack(deps.tools, '가격: 미발표, 예상 999유로', 'https://ko.vidabytes.com/pixel-11/')
      return { answer: '', steps: [], fellBack: false }
    }
    const team = teamRunner({ paths, askFor: () => undefined, waitingForPerson: () => false, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, run: lively(run, 1), answerMs: 1_650 })
    const kit: TurnKit = { engine: {} as TurnKit['engine'], workdir: {} as TurnKit['workdir'], guided: false, said: () => '', toolsFor: async lane => [...team.tools(lane, kit, () => undefined), search] }
    return assigned(paths, team, kit, created.id, [{ brief: '픽셀 11의 가격' }])
  }
  await make(200)
  expect(outs[0]).not.toContain('No further search or read will run')
  expect(outs[1]).toMatch(/^results for "Pixel 11 price"/)
  expect(ran).toBe(2)
  outs.length = 0; ran = 0
  const late = await make(850)
  expect(outs[0]).toMatch(/^results for "픽셀 11 가격"[^]*No further search or read will run\. Hand back now what you have/)
  expect(outs[1]).toBe('No further search or read will run. Hand back now what you have, in the person\'s language.')
  expect(ran).toBe(1)
  expect(late[0]).toMatchObject({ state: 'done', result: '가격: 미발표, 예상 999유로', sources: ['https://ko.vidabytes.com/pixel-11/'] })
})

