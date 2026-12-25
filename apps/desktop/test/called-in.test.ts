import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTask, keepFriend, listTasks, loadBots, teamTool, updateTask, type AgentTool, type Engine, type ToolSessionJob } from 'core'
import { answer, openWorld } from '../src/main/answer.js'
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

const told = (job: ToolSessionJob): string => `${job.system}\n${job.opening ?? ''}\n${job.prompt}`
const NAMED = 'Named with @ in this message:'
const LEAD_ONLY = ['ask_person', 'steer', 'stop', 'team', 'schedule', 'keep_in_mind', 'file_move']

describe('a bot the person names with @ in a 1:1 room is handed the work by the room\'s own bot', () => {
  it('two named bots make one lead step on the room\'s own lane, with the lead menu and both names as a fact', async () => {
    const jobs: ToolSessionJob[] = []
    const engine = fake(async job => { jobs.push(job); await wait(20); return '다온이랑 한결한테 나눠 맡길게요.' })
    const { world } = await florist(engine)
    const done = await answer(world, '@다온 튤립 들어오는 날이랑 @한결 오늘 오후 배송 몇 건인지 알아봐', { tools: MENU })
    expect(jobs.map(job => job.sessionKey)).toEqual([world.botId])
    expect(jobs[0]!.tools.map(one => one.name)).toEqual(expect.arrayContaining(['search_web', 'open_page', 'assign', ...LEAD_ONLY]))
    expect(told(jobs[0]!)).toContain(`${NAMED} 다온, 한결.`)
    expect(told(jobs[0]!)).not.toContain('called you in by name')
    expect(done.trace.final.text).toBe('다온이랑 한결한테 나눠 맡길게요.')
    expect(world.history.map(row => [row.role, row.by?.name ?? ''])).toEqual([['user', ''], ['assistant', '']])
  })

  it('a friend\'s bot named with @ is a fact with its owner for the room\'s bot to ask, only when asking a friend\'s bot is on its menu, and is never one of my bots', async () => {
    const jobs: ToolSessionJob[] = []
    const engine = fake(async job => { jobs.push(job); return '물어볼게요.' })
    const { world } = await florist(engine)
    await keepFriend(world.paths, { key: 'friend-key-하람', bot: '단풍', owner: '하람' }, 'active')
    await answer(world, '@단풍 다음 주 화요일 납품 가능한지 알아봐 줘', { tools: [...MENU, tool('ask_peer')] })
    await answer(world, '@단풍 다음 주 화요일 납품 가능한지 알아봐 줘', { tools: MENU })
    expect(told(jobs[0]!)).toContain("Friends' bots named with @ in this message, to ask with ask_peer: 단풍 (하람).")
    expect(told(jobs[0]!)).not.toContain(NAMED)
    expect(told(jobs[1]!)).not.toContain("Friends' bots named")
  })

  it('the room\'s bot speaks as itself under the room\'s rules, never as the named bot, and no named bot is told to answer for its part', async () => {
    const jobs: ToolSessionJob[] = []
    const engine = fake(async job => { jobs.push(job); return '확인해 볼게요.' })
    const { world } = await florist(engine)
    await answer(world, '꽃집 주말 마감 시간 정리해줘', { tools: MENU.slice(0, 3) })
    await answer(world, '@새솔 카드 문구 시안이랑 @보람 지난달 꽃값 정리 부탁해', { tools: MENU.slice(0, 3) })
    const [plain, named] = jobs
    const rules = (system: string) => system.split('\n').slice(2)
    expect(rules(named!.system)).toEqual(rules(plain!.system))
    expect(named!.system.split('\n')[0]).not.toMatch(/^You are (새솔|보람), /)
    expect(named!.prompt).not.toContain('for your own part')
    expect(named!.system).toMatch(/Markdown link/)
  })

  it('the step a mention starts is the room\'s small-tier lead step, and the named bots stay on the roster', async () => {
    const jobs: ToolSessionJob[] = []
    const engine = fake(async job => { jobs.push(job); await wait(20); return '맡겨 둘게요.' })
    const { world } = await florist(engine)
    await answer(world, '@보람 이번 주 현금 결제 합계 짚어 주고 @새솔 포장 끈 색 하나 골라줘', { tools: MENU })
    expect(jobs).toHaveLength(1)
    expect(jobs[0]!.tier).toBe('small')
    expect(jobs[0]!.modelHint).toBeUndefined()
    expect(told(jobs[0]!)).toMatch(/- 한결 \(배송 기사\)\.[^\n]* Now: no work in hand\./)
    expect(told(jobs[0]!)).toContain(`${NAMED} 보람, 새솔.`)
  })

  it('routes the same way on Claude and on ChatGPT: the same menu and the same named fact', async () => {
    const seen: Record<string, { menu: string[]; named: boolean }> = {}
    for (const id of ['claude', 'codex']) {
      const engine = { ...fake(async job => { seen[id] = { menu: job.tools.map(one => one.name).filter(name => MENU.some(one => one.name === name)).sort(), named: told(job).includes(`${NAMED} 보람.`) }; return '알아볼게요.' }), id } as Engine
      const { world } = await florist(engine)
      await answer(world, '@보람 이번 달 리본값 합계 알려줘', { tools: MENU })
    }
    expect(seen['claude']!.named).toBe(true)
    expect(seen['claude']!.menu).toEqual(expect.arrayContaining(LEAD_ONLY))
    expect(seen['codex']).toEqual(seen['claude'])
  })

  it('all four named bots are named in the order written, and a message with no @ names nobody', async () => {
    const jobs: ToolSessionJob[] = []
    const engine = fake(async job => { jobs.push(job); return '네, 나눠 볼게요.' })
    const { world } = await florist(engine)
    await answer(world, '@새솔 @보람 @한결 @다온 내일 개점 준비 확인해줘', { tools: MENU })
    await answer(world, '다온한테 모레 국화 들어오는지 물어봐', { tools: MENU })
    expect(told(jobs[0]!)).toContain(`${NAMED} 새솔, 보람, 한결, 다온.`)
    expect(told(jobs[1]!)).not.toContain(NAMED)
  })

  it('an @name in a bot\'s own words or an internal prompt names nobody and routes nothing', async () => {
    const keys: string[] = [], texts: string[] = []
    const engine = fake(async job => { keys.push(job.sessionKey!); texts.push(told(job)); return '@다온 에게 물어보면 돼요.' })
    const { world } = await florist(engine)
    await answer(world, '꽃 시세 누가 알아?')
    await answer(world, '@다온 매주 시세 정리', { internal: true })
    expect(keys).toEqual([world.botId, world.botId])
    expect(texts.filter(text => text.includes(NAMED))).toEqual([])
  })

  it('a running job is untouched by a mention in its room', async () => {
    const engine = fake(async () => '리시안셔스는 목요일에 들어와요.')
    const { world } = await florist(engine)
    const job = await createTask(world.paths, '이번 주 꽃 주문 정리', world.botId)
    await updateTask(world.paths, job.id, task => { task.state = 'running' })
    const before = JSON.stringify(await listTasks(world.paths))
    await answer(world, '@다온 리시안셔스 언제 들어와?', { tools: MENU.slice(0, 3) })
    expect(JSON.stringify(await listTasks(world.paths))).toBe(before)
  })

  it('stopping the room ends the step a mention started at once and keeps what streamed', async () => {
    const stop = new AbortController()
    const engine = fake(job => new Promise((_, fail) => { job.onToken?.('지금 카네이션 시세는'); job.signal?.addEventListener('abort', () => fail(new Error('aborted'))) }))
    const { world } = await florist(engine)
    const started = performance.now()
    setTimeout(() => stop.abort(), 30)
    const one = await answer(world, '@다온 카네이션 시세 알려줘', { signal: stop.signal, tools: MENU.slice(0, 3) })
    expect(performance.now() - started).toBeLessThan(1_000)
    expect(one.trace.end).toBe('stop')
    expect(one.trace.final.text).toBe('지금 카네이션 시세는')
    expect(one.trace.error).toBeUndefined()
  })

  it('a stop while the mention step streams runs no other bot and leaves no row of any named bot', async () => {
    const stop = new AbortController(), keys: string[] = []
    const engine = fake(job => { keys.push(job.sessionKey!); return new Promise((_, fail) => { job.onToken?.('포장지를 맞춰 보니\n'); job.onToken?.('지난주보다'); job.signal?.addEventListener('abort', () => fail(new Error('aborted'))) }) })
    const { world } = await florist(engine)
    setTimeout(() => stop.abort(), 30)
    await answer(world, '@새솔 포장지 골라 주고 @보람 지난주 지출 비교해줘', { signal: stop.signal, tools: MENU.slice(0, 3) })
    expect(keys).toEqual([world.botId])
    expect(world.history.filter(row => row.by)).toEqual([])
  })

  it('a bot named a second time is named only in the message that names it', async () => {
    const jobs: ToolSessionJob[] = []
    const engine = fake(async job => { jobs.push(job); return '물어볼게요.' })
    const { world } = await florist(engine)
    await answer(world, '@다온 거베라 언제 들어와?', { tools: MENU.slice(0, 3) })
    await answer(world, '@한결 그럼 배송은 언제야?', { tools: MENU.slice(0, 3) })
    expect(told(jobs[0]!)).toContain(`${NAMED} 다온.`)
    expect(told(jobs[1]!)).toContain(`${NAMED} 한결.`)
    expect(told(jobs[1]!)).not.toContain(`${NAMED} 다온`)
  })

  it('the step a mention starts is an ordinary lead step: no cap of its own cuts it short, and its step limit is the room\'s', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const limits: (number | undefined)[] = []
    const engine = fake(async job => { limits.push(job.maxCalls); await wait(30); return '오늘 배송은 아홉 건이에요.' })
    const { world } = await florist(engine)
    await answer(world, '배송 기록 봐줘', { tools: MENU.slice(0, 3) })
    const one = await answer(world, '@한결 오늘 배송 몇 건이야?', { tools: MENU.slice(0, 3) })
    expect(timeout).not.toHaveBeenCalled()
    expect(limits[1]).toBe(limits[0])
    expect(one.trace.error).toBeUndefined()
    expect(one.trace.final.text).toBe('오늘 배송은 아홉 건이에요.')
  })

  it('the room\'s bot reads its own reply to a mention on its next turn, under no other bot\'s name', async () => {
    let seen = ''
    const replies = ['다온한테 물어봤어요. 장미는 한 단에 8천 원이래요.', '그럼 여덟 단 주문할게요.']
    const engine = fake(async job => { seen = told(job); return replies.shift()! })
    const { world } = await florist(engine)
    await answer(world, '@다온 장미 한 단에 얼마야?', { tools: [] })
    await answer(world, '그 가격이면 여덟 단 주문해줘', { tools: [] })
    expect(seen).toContain('다온한테 물어봤어요. 장미는 한 단에 8천 원이래요.')
    expect(seen).not.toContain('다온 (teammate): ')
  })
})
