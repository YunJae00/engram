import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CALLED_IN_MS, CALLED_IN_STEPS, createTask, listTasks, loadBots, teamTool, updateTask, type AgentTool, type Engine, type ToolSessionJob } from 'core'
import { answer, callIn, openWorld } from '../src/main/answer.js'
import { fakeClock } from './helpers/fake-clock.js'

beforeEach(() => { fakeClock() })

const scratch: string[] = []
const temp = async () => { const dir = await mkdtemp(join(tmpdir(), 'called-in-')); scratch.push(dir); return dir }
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(scratch.splice(0).map(dir => rm(dir, { recursive: true, force: true }))) })

const wait = (ms: number) => new Promise(done => setTimeout(done, ms))
const fake = (lead: (job: ToolSessionJob) => Promise<string>): Engine => ({
  id: 'mock', desktopToolIsolation: true,
  detect: async () => ({ installed: true, loggedIn: true }),
  run: async function* () { yield { type: 'result', text: '' } },
  runTools: async (job: ToolSessionJob) => ({ answer: await lead(job) }),
}) as unknown as Engine
const tool = (name: string): AgentTool => ({ name, description: name, argsSchema: { type: 'object' }, ...(name === 'ask_teammate' ? {} : { acts: name === 'desktop_click' }), run: async () => '' })
const MENU = ['search_web', 'open_page', 'file_read', 'ask_person', 'assign', 'steer', 'stop', 'team', 'schedule', 'ask_teammate', 'keep_in_mind', 'file_move', 'press', 'desktop_click'].map(tool)

async function florist(engine: Engine) {
  const world = await openWorld(await temp(), engine)
  await teamTool(world.paths, () => {}).run({ add: [{ name: '다온', role: '꽃 시세 담당' }, { name: '한결', role: '배송 기사' }, { name: '보람', role: '회계' }, { name: '새솔', role: '디자인' }] }, { task: '' })
  const ids = Object.fromEntries((await loadBots(world.paths)).map(bot => [bot.name, bot.id]))
  return { world, ids }
}

describe('a bot the person calls in with @ answers in the room as itself', () => {
  it('two called-in bots answer side by side on their own lanes; the room\'s bot runs no step', async () => {
    const jobs: ToolSessionJob[] = [], live = new Set<string>()
    let overlap = false
    const engine = fake(async job => { jobs.push(job); live.add(job.sessionKey!); if (live.size > 1) overlap = true; await wait(60); live.delete(job.sessionKey!); return job.system.includes('다온') ? '장미는 한 단에 9천 원이에요.' : '내일 오전에 배송돼요.' })
    const { world, ids } = await florist(engine)
    const called = await callIn(world, '@다온 장미 시세랑 @한결 배송 언제인지 알려줘', { each: () => ({ tools: MENU }) })
    const done = await Promise.all(called!.answers)
    expect(called!.called.map(bot => bot.name)).toEqual(['다온', '한결'])
    expect(overlap).toBe(true)
    expect(jobs.map(job => job.sessionKey).sort()).toEqual([`${world.botId}@${ids['다온']}`, `${world.botId}@${ids['한결']}`].sort())
    for (const job of jobs) {
      expect(job.maxCalls).toBeLessThanOrEqual(CALLED_IN_STEPS)
      expect(job.tools.map(one => one.name)).toEqual(expect.arrayContaining(['file_read', 'open_page', 'search_web']))
      expect(job.tools.map(one => one.name).filter(name => MENU.some(one => one.name === name))).toHaveLength(3)
      expect(job.system).toContain('called you by name')
    }
    expect(done.map(one => one.trace.final.text)).toEqual(['장미는 한 단에 9천 원이에요.', '내일 오전에 배송돼요.'])
    expect(world.history[0]).toEqual({ role: 'user', text: '@다온 장미 시세랑 @한결 배송 언제인지 알려줘', mentions: [ids['다온'], ids['한결']] })
    expect(world.history.slice(1).map(row => row.by?.name).sort()).toEqual(['다온', '한결'])
  })

  it('a called-in bot speaks by the room\'s own rules, links included, and is told to take only its part', async () => {
    const systems: Record<string, string> = {}
    const engine = fake(async job => { systems[job.sessionKey!] = job.system; return '확인했어요.' })
    const { world, ids } = await florist(engine)
    await answer(world, '꽃집 주말 영업시간 정리해줘', { tools: MENU.slice(0, 3) })
    await Promise.all((await callIn(world, '@새솔 포장지 색 고르는 거 도와주고 @보람 지난주 매출 알려줘', { each: () => ({ tools: MENU.slice(0, 3) }) }))!.answers)
    const rules = (system: string) => system.split('\n').slice(1)
    const room = systems[world.botId]!
    for (const id of [ids['새솔'], ids['보람']]) {
      const own = systems[`${world.botId}@${id}`]!
      expect(rules(own)).toEqual(rules(room))
      expect(own.split('\n')[0]).toMatch(/only your part/)
      expect(own.split('\n')[0]).not.toMatch(/in a few words/)
    }
    expect(room).toMatch(/Link every web fact to its page/)
  })

  it('a called-in teammate answers on the teammate tier, and the others called in with it read as busy until they finish', async () => {
    const jobs: ToolSessionJob[] = []
    const engine = fake(async job => { jobs.push(job); await wait(30); return '알아봤어요.' })
    const { world } = await florist(engine)
    await Promise.all((await callIn(world, '@보람 이번 주 카드 매출 알려주고 @새솔 리본 시안 하나 골라줘', { each: () => ({ tools: MENU.slice(0, 3) }) }))!.answers)
    const of = (name: string) => jobs.find(job => job.system.startsWith(`You are ${name}`))!
    for (const name of ['보람', '새솔']) {
      expect(of(name).tier).toBe('small')
      expect(of(name).tools.map(one => one.name)).not.toContain('build')
    }
    expect(of('보람').prompt).toMatch(/- 새솔 \(디자인\)\. Now: answering the person\./)
    expect(of('새솔').prompt).toMatch(/- 보람 \(회계\)\. Now: answering the person\./)
    expect(of('보람').prompt).toMatch(/- 한결 \(배송 기사\)\. Now: no work in hand\./)
    await answer(world, '오늘 남은 꽃 정리해줘', { tools: MENU.slice(0, 3) })
    expect(jobs.at(-1)!.prompt).not.toMatch(/answering the person/)
    expect(jobs.at(-1)!.modelHint).toBeUndefined()
  })

  it('routes and filters the same way on Claude and on ChatGPT', async () => {
    const seen: Record<string, string[]> = {}
    for (const id of ['claude', 'codex']) {
      const engine = { ...fake(async job => { seen[id] = job.tools.map(one => one.name).filter(name => MENU.some(one => one.name === name)).sort(); return '확인했어요.' }), id } as Engine
      const { world } = await florist(engine)
      await Promise.all((await callIn(world, '@보람 이번 달 꽃값 합계 알려줘', { each: () => ({ tools: MENU }) }))!.answers)
    }
    expect(seen['claude']).toEqual(['file_read', 'open_page', 'search_web'])
    expect(seen['codex']).toEqual(seen['claude'])
  })

  it('calls in the first three of four, and a message with no mention calls in nobody', async () => {
    const engine = fake(async () => '네, 확인했어요.')
    const { world } = await florist(engine)
    const called = await callIn(world, '@새솔 @보람 @한결 @다온 오늘 마감 확인해줘', { each: () => ({ tools: [] }) })
    await Promise.all(called!.answers)
    expect(called!.called.map(bot => bot.name)).toEqual(['새솔', '보람', '한결'])
    expect(await callIn(world, '다온한테 내일 꽃 들어오는지 물어봐', {})).toBeUndefined()
  })

  it('an @name in a bot\'s own words or an internal prompt routes nothing', async () => {
    const keys: string[] = []
    const engine = fake(async job => { keys.push(job.sessionKey!); return '@다온 에게 물어보면 돼요.' })
    const { world } = await florist(engine)
    await answer(world, '꽃 시세 누가 알아?')
    await answer(world, '@다온 매주 시세 정리', { internal: true })
    expect(keys).toEqual([world.botId, world.botId])
  })

  it('a running job is untouched by a mention in its room', async () => {
    const engine = fake(async () => '수국은 다음 주에 들어와요.')
    const { world } = await florist(engine)
    const job = await createTask(world.paths, '이번 주 꽃 주문 정리', world.botId)
    await updateTask(world.paths, job.id, task => { task.state = 'running' })
    const before = JSON.stringify(await listTasks(world.paths))
    await Promise.all((await callIn(world, '@다온 수국 언제 들어와?', { each: () => ({ tools: [] }) }))!.answers)
    expect(JSON.stringify(await listTasks(world.paths))).toBe(before)
  })

  it('stopping the room ends a called-in answer at once and keeps what streamed', async () => {
    const stop = new AbortController()
    const engine = fake(job => new Promise((_, fail) => { job.onToken?.('지금 장미 시세는'); job.signal?.addEventListener('abort', () => fail(new Error('aborted'))) }))
    const { world } = await florist(engine)
    const called = await callIn(world, '@다온 장미 시세 알려줘', { signal: stop.signal, each: () => ({ tools: [] }) })
    const started = performance.now()
    setTimeout(() => stop.abort(), 30)
    const [one] = await Promise.all(called!.answers)
    expect(performance.now() - started).toBeLessThan(1_000)
    expect(one!.trace.end).toBe('stop')
    expect(one!.trace.final.text).toBe('지금 장미 시세는')
    expect(one!.rows).toEqual([])
    expect(world.history.filter(row => row.role === 'assistant')).toEqual([])
  })

  it('a stop after the first line showed leaves no row of that answer, while the other speaker\'s finished reply stays', async () => {
    const stop = new AbortController()
    const engine = fake(job => job.system.includes('새솔')
      ? Promise.resolve('포장은 크라프트지로 할게요.')
      : new Promise((_, fail) => { job.onToken?.('영수증을 맞춰 보니\n'); job.onToken?.('지난주보다'); job.signal?.addEventListener('abort', () => fail(new Error('aborted'))) }))
    const { world } = await florist(engine)
    const called = await callIn(world, '@새솔 포장지 골라 주고 @보람 지난주 지출 비교해줘', { signal: stop.signal, each: () => ({ tools: [] }) })
    const [design] = await Promise.all([called!.answers[0]!, wait(30)])
    stop.abort()
    const [, books] = await Promise.all(called!.answers)
    expect(design!.rows.map(row => row.text)).toEqual(['포장은 크라프트지로 할게요.'])
    expect(books!.rows).toEqual([])
    expect(world.history.filter(row => row.role === 'assistant').map(row => row.by?.name)).toEqual(['새솔'])
  })

  it('a teammate called in a second time hands back only the new reply, not its earlier ones', async () => {
    const replies = ['작약은 다음 주에 들어와요.', '수국은 이번 주 금요일이에요.']
    const engine = fake(async () => replies.shift()!)
    const { world } = await florist(engine)
    const first = await Promise.all((await callIn(world, '@다온 작약 언제 들어와?', { each: () => ({ tools: [] }) }))!.answers)
    const second = await Promise.all((await callIn(world, '@다온 수국은?', { each: () => ({ tools: [] }) }))!.answers)
    expect(first[0]!.rows.map(row => row.text)).toEqual(['작약은 다음 주에 들어와요.'])
    expect(second[0]!.rows.map(row => row.text)).toEqual(['수국은 이번 주 금요일이에요.'])
  })

  it('the time cap aborts an answer that ignores the step cap', async () => {
    const cap = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(cap.signal)
    const engine = fake(job => new Promise((_, fail) => { job.onToken?.('배송 기록을 보면'); job.signal?.addEventListener('abort', () => fail(new Error('aborted'))) }))
    const { world } = await florist(engine)
    const called = await callIn(world, '@한결 오늘 배송 몇 건이야?', { each: () => ({ tools: [] }) })
    expect(timeout).toHaveBeenCalledWith(CALLED_IN_MS)
    await wait(30)
    cap.abort()
    const [one] = await Promise.all(called!.answers)
    expect(one!.trace.final.text).toBe('배송 기록을 보면')
    expect(one!.trace.error).toBeUndefined()
    expect(one!.rows.map(row => row.text)).toEqual(['배송 기록을 보면'])
  })

  it('the room\'s bot reads the called-in exchange with the speaker\'s name on its next turn', async () => {
    let told = ''
    const engine = fake(async job => { told = job.system + job.opening + job.prompt; return job.sessionKey!.includes('@') ? '장미는 한 단에 9천 원이에요.' : '그럼 열 단 주문할게요.' })
    const { world } = await florist(engine)
    await Promise.all((await callIn(world, '@다온 장미 얼마야?', { each: () => ({ tools: [] }) }))!.answers)
    await answer(world, '그 가격이면 열 단 주문해줘', { tools: [] })
    expect(told).toContain('다온 (teammate): 장미는 한 단에 9천 원이에요.')
  })
})
