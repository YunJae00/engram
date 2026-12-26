import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, expect, it, vi } from 'vitest'
import { ANSWER_FROM_THIS, HAND_BACK_MS, createBot, createTask, jobDueMs, listTasks, partWindowMs, runBot, updateTask, type AgentTool, type Engine, type EngineCwd, type ToolSessionJob, type ToolSessionResult, type VaultPaths } from 'core'
import { MIN_PART_MS, peerWork } from '../src/main/part-tools.js'
import { teamRunner, type TurnKit } from '../src/main/team-runner.js'
import { fakeClock } from './helpers/fake-clock.js'

beforeEach(() => { fakeClock() })

interface Turn { job: ToolSessionJob; call(name: string, args: Record<string, unknown>): Promise<string>; cut(): Promise<string> }
function vendor(id: 'claude' | 'codex', model: (turn: Turn) => Promise<string>) {
  const sessions: string[] = [], given: string[] = []
  const runTools = async (job: ToolSessionJob): Promise<ToolSessionResult> => {
    sessions.push(job.sessionKey ?? '')
    given.push(job.prompt)
    job.onStart?.()
    const call = async (name: string, args: Record<string, unknown>): Promise<string> => {
      given.push(JSON.stringify(args))
      const out = await job.tools.find(tool => tool.name === name)!.run(args)
      const text = typeof out === 'string' ? out : out.text
      given.push(text)
      return text
    }
    const cut = async (): Promise<string> => {
      let over = false
      const beat = (): void => { if (over) return; job.onToken?.('읽는 중 '); setTimeout(beat, 5_000) }
      beat()
      const text = await new Promise<string>(take => job.onSteerable?.(async words => { take(words); return true }))
      over = true
      job.onSteerable?.(null)
      given.push(text)
      return text
    }
    return { answer: await model({ job, call, cut }) }
  }
  return { engine: { id, runTools } as unknown as Engine, sessions, given }
}

const address = (n: number): string => `https://harbour.example/berth-${n}`
const tail = (n: number): string => `선석 ${n}번 끝 줄: 접안료 ${n}4,${n}00원`
const body = (n: number, size: number): string => `page "선석 ${n}"\n${'물때와 접안 순서를 적은 줄. '.repeat(Math.ceil(size / 16)).slice(0, size)}\n${tail(n)}`
function pages(size: number, slow = new Set<number>()) {
  const opened: string[] = [], dropped: number[] = []
  const open: AgentTool = { name: 'open_page', effect: 'read', acts: false, parallel: true, description: '', argsSchema: {}, run: (args, context) => {
    const n = Number(String(args['url']).split('-').at(-1))
    opened.push(String(args['url']))
    if (!slow.has(n)) return Promise.resolve(body(n, size))
    return new Promise<string>((_, fail) => context.signal?.addEventListener('abort', () => { dropped.push(Date.now()); fail(new Error('aborted')) }, { once: true }))
  } }
  return { open, opened, dropped }
}
const peerOf = (window: number) => ({ at: 'j1/p1', from: { id: 'b-lead', name: '미르' }, part: { brief: '선석별 접안료 알아봐 줘', lookup: true as const }, goal: '선석별 접안료 알아봐 줘', language: 'Korean', board: '', window, hop: 1 })
const SHAPES: [number, number][] = [[1, 3_000], [3, 2_600], [3, 1_000], [5, 1_500], [5, 300]]

for (const id of ['claude', 'codex'] as const) {
  it.each(SHAPES)(`${id}: a named teammate that read %i pages of %i characters and is cut for time finishes in its own session with every page and address, and its accepted hand-back ends the call`, async (count, size) => {
    const { open, opened } = pages(size)
    const work = peerWork(peerOf(20_000), [open], [])
    let started = 0, line = '', refused = '', accepted = '', after: boolean | undefined
    const urls = Array.from({ length: count }, (_, i) => address(i + 1))
    const { engine, sessions, given } = vendor(id, async turn => {
      for (const url of urls) await turn.call('open_page', { url })
      line = await turn.cut()
      started = Date.now() - started
      refused = await turn.call('open_page', { url: address(9) })
      accepted = await turn.call('hand_back', { items: urls.map((url, i) => ({ text: tail(i + 1), sources: [url] })), status: 'partial' }).catch(() => 'no result: the call was ended')
      after = turn.job.signal?.aborted
      return ''
    })
    const ran = runBot({ engine, workdir: '/w' as EngineCwd, tools: work.tools }, '선석별 접안료 알아봐 줘', { signal: work.handed, session: 'bot-berth', guided: false, role: 'teammate', onStart: () => { started = Date.now(); work.begin() }, ...work.limits }).catch(() => undefined)
    await vi.waitFor(() => expect(after).toBeDefined())
    await ran
    work.end()
    expect(sessions).toEqual(['bot-berth'])
    expect(line).toContain(ANSWER_FROM_THIS)
    expect(started).toBe(20_000 - HAND_BACK_MS)
    expect(refused).toBe(ANSWER_FROM_THIS)
    expect(opened).toEqual(urls)
    const session = given.join('\n')
    for (const [i, url] of urls.entries()) { expect(session).toContain(url); expect(session).toContain(tail(i + 1)) }
    expect(accepted).toBe('no result: the call was ended')
    expect(after).toBe(true)
    expect(work.back()?.items.flatMap(item => item.sources)).toEqual(urls)
    expect(work.cut()).toBe(false)
    expect(work.timedOut()).toBe(false)
  })

  it(`${id}: a read still running at the finish moment that holds nothing is ended, says it was cut with nothing and gives the finish line, in the same session`, async () => {
    const { open, dropped } = pages(900, new Set([2]))
    const work = peerWork(peerOf(20_000), [open], [])
    let late = '', done = false
    const { engine, sessions } = vendor(id, async turn => {
      await turn.call('open_page', { url: address(1) })
      late = await turn.call('open_page', { url: address(2) })
      await turn.call('hand_back', { items: [{ text: tail(1), sources: [address(1)] }], status: 'partial' }).catch(() => undefined)
      done = true
      return ''
    })
    const ran = runBot({ engine, workdir: '/w' as EngineCwd, tools: work.tools }, '선석별 접안료 알아봐 줘', { signal: work.handed, session: 'bot-berth', guided: false, role: 'teammate', onStart: () => work.begin(), ...work.limits }).catch(() => undefined)
    await vi.waitFor(() => expect(done).toBe(true))
    await ran
    work.end()
    expect(late).toBe(`Cut by the clock before anything arrived.\n\n${ANSWER_FROM_THIS}`)
    expect(dropped).toHaveLength(1)
    expect(sessions).toEqual(['bot-berth'])
    expect(work.back()?.items).toHaveLength(1)
  })

  it(`${id}: two reads one model step issues run at the same time`, async () => {
    const running: number[] = []
    let now = 0, release = (): void => {}
    const both = new Promise<void>(go => { release = go })
    const open: AgentTool = { name: 'open_page', effect: 'read', acts: false, parallel: true, description: '', argsSchema: {}, run: async args => { running.push(++now); if (now === 2) release(); await both; now--; return body(Number(String(args['url']).at(-1)), 300) } }
    const work = peerWork(peerOf(20_000), [open], [])
    const { engine } = vendor(id, async turn => { await Promise.all([turn.call('open_page', { url: address(1) }), turn.call('open_page', { url: address(2) })]); return '둘 다 읽었어요.' })
    await runBot({ engine, workdir: '/w' as EngineCwd, tools: work.tools }, '선석별 접안료 알아봐 줘', { signal: work.handed, session: 'bot-berth', guided: false, role: 'teammate', onStart: () => work.begin(), ...work.limits })
    work.end()
    expect(running).toEqual([1, 2])
  })
}

it('a part that read nothing by the finish moment is not told to finish, and its first read is not dropped at the finish moment or the due', async () => {
  const { open, dropped } = pages(900, new Set([1]))
  const work = peerWork(peerOf(20_000), [open], [])
  let started = 0
  const { engine, given } = vendor('claude', async turn => turn.call('open_page', { url: address(1) }))
  await runBot({ engine, workdir: '/w' as EngineCwd, tools: work.tools }, '선석별 접안료 알아봐 줘', { signal: work.handed, session: 'bot-berth', guided: false, role: 'teammate', onStart: () => { started = Date.now(); work.begin() }, ...work.limits }).catch(() => undefined)
  work.end()
  expect(dropped).toHaveLength(1)
  expect(dropped[0]).toBeGreaterThan(started + 20_000)
  expect(given.join('\n')).not.toContain(ANSWER_FROM_THIS)
  expect(work.cut()).toBe(false)
})

it('a part\'s window is the job\'s cap less the result step less what the lead spent before handing it out, and a part added later counts from its own message', () => {
  const at = Date.parse('2026-12-28T01:00:00.000Z'), iso = (ms: number): string => new Date(at + ms).toISOString()
  const member = (hiredAt: string, askedAt?: string) => ({ id: 'm1', parentId: null, depth: 1, role: '도우미', brief: '', state: 'hired' as const, sessionKey: '', background: true as const, lookup: true as const, hiredAt, ...(askedAt ? { askedAt } : {}) })
  const first = member(iso(6_000)), added = member(iso(23_500), iso(20_000))
  const task = { createdAt: iso(0), team: { members: [first, added], hires: 2, maxHires: 6, maxDepth: 2, big: false } }
  expect(jobDueMs(task.team.members)).toBe(35_000 - 7_000)
  expect(partWindowMs(task, first)).toBe(35_000 - 7_000 - 6_000)
  expect(partWindowMs(task, added)).toBe(35_000 - 7_000 - 3_500)
  expect(partWindowMs({ ...task, record: { resumedAt: iso(60_000) } as never }, member(iso(61_000)))).toBe(35_000 - 7_000 - 1_000)
  expect(MIN_PART_MS).toBeLessThan(partWindowMs(task, first))
})

it('the lead spent six seconds before handing out: the part is told to finish one hand-back before the cap less the result step less six, counted from its start', async () => {
  const { open } = pages(400)
  const work = peerWork(peerOf(35_000 - 7_000 - 6_000), [open], [])
  let began = 0, told = 0
  const { engine } = vendor('codex', async turn => { await turn.call('open_page', { url: address(1) }); await turn.cut(); told = Date.now(); await turn.call('hand_back', { items: [{ text: tail(1), sources: [address(1)] }], status: 'partial' }).catch(() => undefined); return '' })
  await runBot({ engine, workdir: '/w' as EngineCwd, tools: work.tools }, '선석별 접안료 알아봐 줘', { signal: work.handed, session: 'bot-berth', guided: false, role: 'teammate', onStart: () => { began = Date.now(); work.begin() }, ...work.limits }).catch(() => undefined)
  work.end()
  expect(told - began).toBe(35_000 - 7_000 - 6_000 - HAND_BACK_MS)
})

async function room(tag: string, engine: Engine, open: AgentTool) {
  const root = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(root, { recursive: true })
  const paths = { cache: join(await mkdtemp(join(root, `engram-finish-${tag}-`)), '.engram') } as unknown as VaultPaths
  await createBot(paths, { name: '미르' })
  const created = await createTask(paths, '선석별 접안료 알아봐 줘', 'b1')
  await updateTask(paths, created.id, t => { t.state = 'running'; t.turns = 1 })
  const reported: number[] = []
  const team = teamRunner({ paths, askFor: () => undefined, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined })
  const kit: TurnKit = { engine, workdir: '/w' as EngineCwd, guided: false, said: () => '', toolsFor: async lane => [...team.tools(lane, kit, () => undefined), open] }
  team.reportTo(() => { reported.push(Date.now()) })
  const members = async () => (await listTasks(paths)).find(t => t.id === created.id)?.team?.members ?? []
  const assign = (briefs: string[]) => team.tools('bot-b1', kit, () => undefined).find(t => t.name === 'assign')!.run({ ask: '선석별 접안료', parts: briefs.map(brief => ({ brief })) }, { task: '' })
  return { members, assign, reported, created: Date.parse(created.createdAt) }
}

it.each(SHAPES)('an unnamed helper that read %i pages of %i characters and is cut for time finishes in its own session with every page and address', async (count, size) => {
  const { open } = pages(size)
  const urls = Array.from({ length: count }, (_, i) => address(i + 1))
  let line = '', after: boolean | undefined
  const { engine, sessions, given } = vendor('claude', async turn => {
    for (const url of urls) await turn.call('open_page', { url })
    line = await turn.cut()
    await turn.call('hand_back', { items: urls.map((url, i) => ({ text: tail(i + 1), sources: [url] })), status: 'partial' }).catch(() => undefined)
    after = turn.job.signal?.aborted
    return ''
  })
  const w = await room(`helper-${count}-${size}`, engine, open)
  await w.assign(['선석별 접안료 알아봐 줘'])
  await vi.waitFor(() => expect(w.reported.length).toBeGreaterThan(0))
  const [one] = await w.members()
  expect(sessions).toEqual([one!.sessionKey])
  expect(line).toContain(ANSWER_FROM_THIS)
  const session = given.join('\n')
  for (const [i, url] of urls.entries()) { expect(session).toContain(url); expect(session).toContain(tail(i + 1)) }
  expect(after).toBe(true)
  expect(one).toMatchObject({ state: 'done', handBack: { status: 'partial' } })
  expect(one!.handBack!.items.flatMap(item => item.sources)).toEqual(urls)
  expect(one).not.toHaveProperty('ended')
})

it('a part added twelve seconds in does not hold the first result: it is written when the first parts are home and once more when the added part lands', async () => {
  const { open } = pages(700)
  let jobs = 0
  const { engine } = vendor('claude', async turn => {
    const mine = ++jobs
    await turn.call('open_page', { url: address(mine) })
    await turn.cut()
    await turn.call('hand_back', { items: [{ text: tail(mine), sources: [address(mine)] }], status: 'done' }).catch(() => undefined)
    return ''
  })
  const w = await room('added', engine, open)
  await w.assign(['첫째 선석 접안료', '둘째 선석 접안료'])
  await new Promise(go => setTimeout(go, 12_000 - (Date.now() - w.created)))
  await w.assign(['셋째 선석 접안료'])
  await vi.waitFor(() => expect(w.reported.length).toBe(2))
  const [first, second, added] = await w.members()
  expect(added).toMatchObject({ askedAt: expect.any(String), state: 'done' })
  expect(first!.askedAt).toBeUndefined()
  expect(w.reported[0]! - w.created).toBeLessThan(jobDueMs([first!, second!]))
  expect(w.reported[1]! - w.created).toBeGreaterThanOrEqual(12_000 + jobDueMs([added!]) - HAND_BACK_MS)
})
