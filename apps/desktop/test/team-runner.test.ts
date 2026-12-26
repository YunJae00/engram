import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
vi.mock('../src/main/engine-health.js', () => ({ broadcast: () => undefined, tapBroadcast: () => undefined }))
import { ANSWER_NOW, openJobOf, calendarLine, jobState, partName, appendBotTurn, friendPartOpen, changeLinks, readLinks, restartJob, inboxItem, openItems, peerItemId, rootSpent, TASK_TOKEN_BUDGET, type LinkRule, continuationPrompt, createTask, listTasks, hireCap, teamTree, MEMBER_RULE, peerPersona, readBotTranscript, updateTask, type AgentTool, type DelegatedTask, type Engine, type TaskTeam, type TeamMember, type ToolSessionJob, type FileCard, teamFiles, type VaultPaths, SCREEN_TOOL } from 'core'
import { SPEAK_RULE } from 'core/src/prompt'
import { cards, done, readback, setup } from './task-runner-fixture.js'
import { memberLane, type PartCards, type TurnKit } from '../src/main/team-runner.js'
import { teamRunner } from './peer-room.js'
import { lively } from './helpers/fake-clock.js'
import { stopper } from '../src/main/turn-stop.js'
import { asBackground, withLease, WorkerPool } from '../src/main/worker-pool.js'
import { link, readCard } from '../../../packages/core/test/result-card.js'
import { fakeClock } from './helpers/fake-clock.js'
import { runCodexNative, type CodexRpcFactory } from '../src/main/codex-native.js'
import { CodexEngine } from '../src/main/engine-codex.js'
type Back = { who: string; part?: string; state: string; result?: string; sources?: string[] }
const handed = (task: DelegatedTask): Back[] => readCard(continuationPrompt(task, 'report')).parts
const NAMED = new Set(['who', 'part', 'from', 'to', 'thenTo', 'addedToTeam', 'takenOff', 'owner'])
const ownPart = (prompt: string): string => prompt.split('\n\nThe job board')[0]!
const facts = (text: string): Record<string, unknown> & { started: unknown[] } => { expect(JSON.stringify(JSON.parse(text), (key, value: unknown) => NAMED.has(key) ? undefined : value)).not.toMatch(/[가-힣]/); return JSON.parse(text) }

type Run = NonNullable<Parameters<typeof teamRunner>[0]['run']>
type Turn = { tools: AgentTool[]; prompt: string; signal: AbortSignal; session: string; role: string; usage(tokens: number): void; waiting(): boolean }
const reply = (answer: string) => ({ answer, steps: [], fellBack: false })
const use = (tools: AgentTool[], name: string, args: Record<string, unknown> = {}) => tools.find(tool => tool.name === name)!.run(args, { task: '' })
const member = (id: string, state: TeamMember['state'], more: Partial<TeamMember> = {}): TeamMember => ({ id, parentId: null, depth: 1, role: `role ${id}`, brief: 'part', state, sessionKey: `team-x-${id}`, hiredAt: new Date().toISOString(), ...more })
const teamOf = (...members: TeamMember[]): TaskTeam => ({ members, hires: members.length, maxHires: 8, maxDepth: 3, big: false })
const found = (text: string, url: string, note?: string) => `${text} — ${url}${note ? `\n${note}` : ''}`
const made = (...items: string[]) => items.join('\n')
const three = [{ who: 'seoul', brief: 'Seoul weather', make: true }, { who: 'jeju', brief: 'Jeju weather', make: true }, { who: 'busan', brief: 'Busan weather', make: true }]

async function world(base: number, script: (turn: Turn) => Promise<string | { answer: string; asked?: true; files?: FileCard[] }>, more: Partial<Parameters<typeof teamRunner>[0]> = {}, handsBack = true) {
  const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(temporary, { recursive: true })
  const root = await mkdtemp(join(temporary, 'engram-team-')), paths = { cache: join(root, '.engram') } as unknown as VaultPaths
  const pool = new WorkerPool({ base, sample: async () => ({ freePct: 60, swapGrowthBytes: 0, cpuBusyPct: 10 }), log: () => undefined })
  const created = await createTask(paths, 'Research the weather in Seoul, Jeju and Busan', 'b1')
  await updateTask(paths, created.id, t => { t.state = 'running'; t.turns = 1 })
  const closed: string[] = [], seen: Turn[] = [], ended: string[] = []
  const peak = { running: 0, working: 0, top: 0 }
  const run: Run = async (deps, prompt, options = {}) => {
    const lease = await pool.lease(options.signal)
    if (!lease) throw new Error('aborted')
    options.onStart?.()
    peak.running = Math.max(peak.running, pool.running)
    const turn = { tools: deps.tools, prompt, signal: options.signal!, session: options.session!, role: /^You are (.+?),/.exec(options.persona?.who ?? '')?.[1] ?? '', usage: (tokens: number) => options.onUsage?.(tokens), waiting: () => options.waitingForPerson?.() ?? false }
    seen.push(turn)
    try {
      const out = await withLease(lease, async () => {
        peak.top = Math.max(peak.top, ++peak.working)
        try { return await script(turn) } finally { peak.working-- }
      })
      if (handsBack && typeof out === 'string' && out.trim() && turn.tools.some(tool => tool.name === 'hand_back')) await turn.tools.find(tool => tool.name === 'hand_back')!.run({ items: [{ text: out, sources: [`https://example.com/${encodeURIComponent(turn.role || 'part')}`] }], status: 'done' }, { task: '' })
      return typeof out === 'string' ? reply(out) : { ...reply(out.answer), ...(out.asked ? { asked: true } : {}), ...(out.files ? { files: out.files } : {}) }
    } finally { lease.end() }
  }
  const team = teamRunner({ paths, askFor: () => undefined, closeSession: key => closed.push(key), endLane: lane => ended.push(lane), step: () => undefined, changed: () => undefined, run: lively(run, 10), ...more })
  const kit: TurnKit = { engine: {} as TurnKit['engine'], workdir: {} as TurnKit['workdir'], guided: false, said: () => '', toolsFor: async lane => [...team.tools(lane, kit, () => undefined), { name: 'app_click', description: '', argsSchema: {}, run: async () => 'clicked' }, { name: 'team', description: '', argsSchema: {}, run: async () => '' }] }
  const lead = async (name: string, args: Record<string, unknown> = {}) => {
    const lease = (await pool.lease())!
    try { return await withLease(lease, () => use(team.tools('bot-b1', kit, () => undefined), name, args)) } finally { expect(lease.held).toBe(true); lease.end() }
  }
  const task = async () => (await listTasks(paths)).find(t => t.id === created.id)!
  const members = async () => (await task()).team!.members
  const reported: string[] = []
  team.reportTo((channel, taskId) => { reported.push(`${channel} ${taskId}`) })
  const job = async (parts: Record<string, unknown>[], channel = 'bot-b1') => JSON.parse(await use(team.tools(channel, kit, () => undefined), 'assign', { ask: 'parts', parts })) as { started: { who: string }[]; refused?: { who: string; reason: string }[] }
  const settled = async () => { await vi.waitFor(() => expect(reported).toEqual([`bot-b1 ${created.id}`])); return members() }
  return { paths, pool, team, kit, lead, task, members, closed, seen, ended, peak, reported, job, settled, id: created.id }
}

describe('team runner', () => {
  it('continues when two sourced museum entries describe the same opening slot', async () => {
    let rounds = 0
    const w = await world(2, async turn => {
      rounds++
      const items = rounds === 1
        ? [{ text: 'Opens at 10:00', sources: ['https://museum.example/calendar'] }, { text: 'Opens at 10:00', sources: ['https://arts.example/notice'] }]
        : [{ text: 'Opens at 10:00', sources: ['https://museum.example/calendar'] }, { text: 'Opens at 13:00', sources: ['https://museum.example/calendar'] }]
      expect(JSON.parse(await use(turn.tools, 'hand_back', { items, status: 'done' })).accepted).toBe(rounds === 2)
      return ''
    })
    await w.job([{ brief: 'Find two museum opening slots', want: 2 }])
    const [one] = await w.settled()
    expect(rounds).toBe(2)
    expect(one).toMatchObject({ state: 'done', result: 'Opens at 10:00\nOpens at 13:00', handBack: { status: 'done' } })
    expect(handed(await w.task())[0]).toMatchObject({ state: 'done', result: 'Opens at 10:00\nOpens at 13:00' })
  })
  it('asks a ferry teammate to search again until the counted sourced hand-back is full', async () => {
    const item = (text: string) => ({ text, sources: ['https://ferry.example/timetable?route=U'], date: '2026-11-12' })
    let rounds = 0
    const w = await world(2, async turn => {
      rounds++
      const items = rounds === 1 ? [item('09:00 departure')] : [item('09:00 departure'), item('14:30 departure')]
      const out = JSON.parse(await use(turn.tools, 'hand_back', { items, status: 'done' }))
      expect(out.accepted).toBe(rounds === 2)
      return ''
    })
    await w.job([{ brief: 'Find two November ferry departures', want: 2, period: { from: '2026-11-01', to: '2026-11-30' } }])
    const [one] = await w.settled()
    expect(rounds).toBe(2)
    expect(one).toMatchObject({ state: 'done', result: '09:00 departure (2026-11-12)\n14:30 departure (2026-11-12)', sources: ['https://ferry.example/timetable?route=U', 'https://ferry.example/timetable?route=U'] })
    expect(one!.handBack?.items).toEqual([item('09:00 departure'), item('14:30 departure')])
    expect(handed(await w.task())[0]!.sources).toEqual(one!.sources)
  })

  it('sends ferry count and dates once, then only the hand-back refusal on retry', async () => {
    const prompts: string[] = []
    const w = await world(2, async turn => {
      prompts.push(turn.prompt)
      if (prompts.length === 1) await use(turn.tools, 'hand_back', { items: [{ text: 'First crossing', sources: ['https://harbor.example/first'], date: '2026-11-12' }], status: 'partial' })
      else await use(turn.tools, 'hand_back', { items: [{ text: 'First crossing', sources: ['https://harbor.example/first'], date: '2026-11-12' }, { text: 'Evening crossing', sources: ['https://harbor.example/evening'], date: '2026-11-13' }], status: 'done' })
      return ''
    })
    await w.job([{ brief: 'Find two island crossings', want: 2, period: { from: '2026-11-01', to: '2026-11-30' } }])
    await w.settled()
    expect(prompts).toHaveLength(2)
    expect(prompts[0]).toContain('Count: 2.\nDates: 2026-11-01–2026-11-30.')
    expect(prompts[1]).not.toContain('Count:')
    expect(prompts[1]).not.toContain('Dates:')
    expect(prompts[1]).not.toContain('Your part:')
    expect(prompts[1]).toContain('keepLooking')
    expect(prompts[1]!.match(/keepLooking/g)).toHaveLength(1)
    expect(prompts[1]).toMatch(/^\{"accepted":false,"keepLooking":true,/)
    expect(prompts[1]!.length).toBeLessThanOrEqual(prompts[0]!.length + 1)
  })

  it('accepts a sourced ferry hand-back at once: no review step stands before it and its part offers nothing to start or review', async () => {
    const menus: string[][] = []
    const w = await world(2, async turn => {
      menus.push(turn.tools.map(tool => tool.name))
      expect(JSON.parse(await use(turn.tools, 'hand_back', { items: [{ text: '09:00 departure', sources: ['https://ferry.example/timetable'] }], status: 'done' })).accepted).toBe(true)
      return ''
    })
    await w.job([{ brief: 'Find the first ferry departure' }])
    expect((await w.settled())[0]).toMatchObject({ state: 'done', result: '09:00 departure', sources: ['https://ferry.example/timetable'] })
    expect(menus).toEqual([['hand_back']])
  })

  it('a teammate part that throws outside its own model rounds ends as an error and the job is told, so nothing waits on it', async () => {
    const w = await world(2, async () => 'never reached', { memberStarted: () => { throw new Error('lane gone') } })
    await w.job([{ brief: 'Find the first ferry departure' }])
    const [one] = await w.settled()
    expect(one).toMatchObject({ state: 'done', unfinished: true, ended: 'error' })
    expect(w.seen).toEqual([])
    expect(continuationPrompt(await w.task(), 'report')).toContain('ended without a result')
  })

  it('keeps a truthful partial ferry hand-back when its due time arrives', async () => {
    fakeClock()
    let rounds = 0
    const w = await world(2, async turn => {
      rounds++
      if (rounds === 1) await use(turn.tools, 'hand_back', { items: [{ text: '07:40 departure', sources: ['https://ferry.example/first'] }], status: 'partial' })
      else await new Promise(resolve => setTimeout(resolve, 90))
      return ''
    }, { answerMs: 100 })
    await w.job([{ brief: 'Find three ferry departures', want: 3 }])
    const [one] = await w.settled()
    expect(rounds).toBe(2)
    expect(one).toMatchObject({ state: 'done', result: '07:40 departure', handBack: { status: 'partial', items: [{ text: '07:40 departure', sources: ['https://ferry.example/first'] }] } })
  })
  it('runs the reading parts of one job side by side in one slot even when the pool target is 1', async () => {
    fakeClock()
    const w = await world(1, async () => { await new Promise(resolve => setTimeout(resolve, 20)); return 'It is sunny https://weather.example/today' })
    const lease = (await w.pool.lease())!
    await withLease(lease, () => w.job(three.map(({ brief }) => ({ brief }))))
    lease.end()
    expect((await w.settled()).map(m => [m.botId, m.lookup, m.state])).toEqual([[undefined, true, 'done'], [undefined, true, 'done'], [undefined, true, 'done']])
    expect(w.peak.top).toBe(3)
    expect(w.peak.running).toBeLessThanOrEqual(1)
    expect(w.pool.running).toBe(0)
  })

  it('unnamed lookup parts for separate questions run at the same time, each hand-back keeps its address, and one that cannot finish is said as unfinished', async () => {
    fakeClock()
    const towns = ['Mapo', 'Eunpyeong', 'Seodaemun']
    const w = await world(1, async turn => {
      const town = towns.find(one => ownPart(turn.prompt).includes(`${one} library`))!
      await new Promise(resolve => setTimeout(resolve, 30))
      if (town === 'Seodaemun') throw new Error('the notice page did not open')
      await use(turn.tools, 'hand_back', { items: [{ text: `${town} library is closed on Monday`, sources: [`https://${town.toLowerCase()}.example/notice`] }], status: 'done' })
      return ''
    })
    const lease = (await w.pool.lease())!
    const out = await withLease(lease, () => w.job(towns.map(town => ({ brief: `${town} library closing days this week` }))))
    lease.end()
    expect(out.started).toHaveLength(3)
    const members = await w.settled()
    expect(members.map(m => [m.role, m.botId, m.lookup])).toEqual(towns.map(() => ['helper', undefined, true]))
    expect(w.peak.top).toBe(3)
    expect(handed(await w.task()).map(one => [one.state, one.sources ?? []])).toEqual([['done', ['https://mapo.example/notice']], ['done', ['https://eunpyeong.example/notice']], ['ended:error', []]])
  })

  it('runs three parts concurrently up to the pool target and the one result gets each one\'s words', async () => {
    fakeClock()
    const w = await world(2, async turn => { await new Promise(resolve => setTimeout(resolve, 20)); return `${turn.role} is sunny` })
    await w.job(three)
    const members = await w.settled()
    expect(members.map(m => [m.state, m.result])).toEqual([['done', 'seoul is sunny'], ['done', 'jeju is sunny'], ['done', 'busan is sunny']])
    expect(handed(await w.task()).map(one => [one.who, one.result])).toEqual(members.map(m => [m.role, m.result]))
    expect(w.peak.top).toBe(2)
    expect(w.peak.running).toBeLessThanOrEqual(2)
    expect(members.map(m => [m.sessionKey, m.peer?.inbox])).toEqual(['m1', 'm2', 'm3'].map(id => ['', `peer:${w.id}:${id}`]))
    expect(w.seen.map(turn => turn.session)).toEqual(members.map(m => m.botId))
    expect(w.seen[0]!.prompt).toContain('Your part:\nSeoul weather')
    expect(w.seen[0]!.tools.map(tool => tool.name)).not.toContain('team')
    expect(w.ended).not.toContain(memberLane('bot-b1', w.id, 'm1'))
    expect(w.closed).toEqual([])
    expect((await w.task()).team!.hires).toBe(0)
    expect(w.pool.running).toBe(0)
  })

  it.each([[false, ['bridge toll part', 'chore']], [true, ['chore', 'bridge toll part']]] as const)('with the pool full, a part waits ahead of a chore that queued first only when the person\'s own message started its job (schedule: %s)', async (scheduled, order) => {
    fakeClock()
    const got: string[] = []
    const w = await world(1, async () => { got.push('bridge toll part'); return 'The bridge toll for a small car is 4,000 won' })
    if (scheduled) await updateTask(w.paths, w.id, t => { t.scheduled = true })
    const held = await w.pool.acquire()
    const chore = asBackground(() => w.pool.acquire()).then(free => { got.push('chore'); free?.() })
    await w.job([{ brief: 'Bridge toll for a small car', make: true }])
    await vi.waitFor(() => expect(w.pool.queued).toBe(2))
    held!()
    await chore
    await w.settled()
    expect(got).toEqual(order)
  })

  it('a reading helper\'s page is asked for when the helper starts, once per helper, and a helper that makes something gets none', async () => {
    fakeClock()
    const opened: string[] = []
    const w = await world(2, async turn => { if (turn.tools.some(tool => tool.name === 'hand_back')) await use(turn.tools, 'hand_back', { items: [{ text: 'The tide table is posted at the pier office', sources: ['https://pier.example/tides'] }], status: 'done' }); return 'done' }, { openPage: lane => { opened.push(lane) } })
    await w.job([{ brief: 'Tide table for the north pier' }, { brief: 'Tide table for the south pier' }, { brief: 'A packing list for the boat trip', make: true }])
    const members = await w.settled()
    expect(members.map(m => !!m.lookup)).toEqual([true, true, false])
    expect(opened.sort()).toEqual([memberLane('bot-b1', w.id, 'm1'), memberLane('bot-b1', w.id, 'm2')])
  })

  it('starts three ferry timetable parts together and cancels each before any result is stored', async () => {
    const signals: AbortSignal[] = []
    const w = await world(4, turn => new Promise((_resolve, reject) => {
      signals.push(turn.signal)
      turn.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
    }))
    await w.job([
      { who: 'Ulleungdo', brief: 'Find the first ferry departure from Ulleungdo', make: true },
      { who: 'Geojedo', brief: 'Find the first ferry departure from Geojedo', make: true },
      { who: 'Wando', brief: 'Find the first ferry departure from Wando', make: true },
    ])
    await vi.waitFor(() => expect(signals).toHaveLength(3))
    expect(w.peak.top).toBe(3)
    await w.team.stop('bot-b1')
    await vi.waitFor(() => expect(w.pool.running).toBe(0))
    expect(w.reported).toEqual([])
    expect(signals.every(signal => signal.aborted)).toBe(true)
    expect((await w.members()).map(m => [m.state, m.result])).toEqual([['released', undefined], ['released', undefined], ['released', undefined]])
    expect(w.closed).toEqual([])
  })

  it('refuses unnamed library opening-hour parts beyond eight working parts across two threads, still hands one to a named teammate, and starts them again once a thread stops', async () => {
    const started: string[] = []
    const w = await world(8, turn => new Promise((_resolve, reject) => {
      started.push(turn.role === 'helper' ? /the (\w+ library branch \d+)/.exec(turn.prompt)![1]! : turn.role)
      turn.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
    }))
    const other = await createTask(w.paths, 'Check the opening hours of five libraries', 'b2')
    await updateTask(w.paths, other.id, t => { t.state = 'running'; t.turns = 1 })
    const branches = (n: number, area: string, from = 1) => Array.from({ length: n }, (_, i) => ({ brief: `Opening hours of the ${area} library branch ${from + i}`, make: true }))
    await w.job(branches(3, 'Mapo'))
    await w.job(branches(1, 'Mapo', 4))
    await vi.waitFor(() => expect(started).toHaveLength(4))
    await w.job(branches(3, 'Jongno'), 'bot-b2')
    await w.job(branches(1, 'Jongno', 4), 'bot-b2')
    await vi.waitFor(() => expect(started).toHaveLength(8))
    expect((await w.job(branches(1, 'Gangnam'), 'bot-b2')).refused!.map(one => one.reason)).toEqual(['Running limit: 8 of 8 parts are working across the app. Hire at most 0 or do the work yourself.'])
    expect((await w.job([{ who: 'Gangnam desk', brief: 'Opening hours of the Gangnam library front desk', make: true }], 'bot-b2')).started.map(one => one.who)).toEqual(['Gangnam desk'])
    await w.team.stop('bot-b1')
    await vi.waitFor(() => expect(started).toContain('Gangnam desk'))
    await w.job(branches(1, 'Gangnam'), 'bot-b2')
    await vi.waitFor(() => expect(started).toContain('Gangnam library branch 1'))
    await w.team.stop('bot-b2')
    await vi.waitFor(() => expect(w.pool.running).toBe(0))
  })

  it('two threads assigning an unnamed gallery part at the same moment: exactly one gets the last app-wide slot and the other is refused', async () => {
    const started: string[] = []
    const w = await world(8, turn => new Promise((_resolve, reject) => {
      started.push(turn.prompt)
      turn.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
    }))
    const other = await createTask(w.paths, 'List this weekend gallery openings', 'b2')
    await updateTask(w.paths, other.id, t => { t.state = 'running'; t.turns = 1 })
    const rooms = (n: number, area: string) => Array.from({ length: n }, (_, i) => ({ brief: `Opening night of gallery ${i + 1} in ${area}`, make: true }))
    await w.job(rooms(3, 'Samcheong'))
    await w.job(rooms(1, 'Bukchon'))
    await w.job(rooms(3, 'Hannam'), 'bot-b2')
    await vi.waitFor(() => expect(started).toHaveLength(7))
    const race = await Promise.all([w.job(rooms(1, 'Seongsu')), w.job(rooms(1, 'Euljiro'), 'bot-b2')])
    expect(race.filter(out => out.refused).map(out => out.refused![0]!.reason)).toEqual(['Running limit: 8 of 8 parts are working across the app. Hire at most 0 or do the work yourself.'])
    await vi.waitFor(() => expect(started).toHaveLength(8))
    await w.team.stop('bot-b1')
    await w.team.stop('bot-b2')
    await vi.waitFor(() => expect(w.pool.running).toBe(0))
  })

  it('does not deadlock with one slot: an unnamed part and a named teammate working a part in its own room have no tool to start parts of their own, so nothing waits on a child', async () => {
    const menus: string[][] = []
    const w = await world(1, async turn => { menus.push(turn.tools.map(tool => tool.name)); return 'seoul done' })
    await w.job([{ brief: 'Seoul weather', make: true }])
    expect((await w.settled()).map(m => [m.id, m.parentId, m.depth, m.state])).toEqual([['m1', null, 1, 'done']])
    expect(menus[0]).toContain('hand_back')
    expect(menus[0]!.filter(name => ['assign', 'steer', 'stop', 'team', 'ask_teammate'].includes(name))).toEqual([])
    expect(w.peak.running).toBe(1)
    expect(teamTree((await w.task()).team)).toContain('- Seoul weather (m1) [done]')
    const named = await world(1, async turn => { menus.push(turn.tools.map(tool => tool.name)); return 'seoul done' })
    await named.job([three[0]!])
    expect((await named.settled()).map(m => [m.id, m.parentId, m.depth, m.state])).toEqual([['m1', null, 1, 'done']])
    expect(menus[1]).toContain('hand_back')
    expect(menus[1]!.filter(name => ['assign', 'steer', 'stop', 'team'].includes(name))).toEqual([])
    expect(named.peak.running).toBe(1)
    expect(teamTree((await named.task()).team)).toContain('- seoul (m1) [done]')
  })

  it('an unnamed part that ends on prose with no hand-back runs once more, then is unfinished with no words of the host or the helper; a named teammate is not run again and its own words are its answer', async () => {
    const said = '완도항 첫배는 07:10이고 청산도까지 50분 걸려요.'
    const prompts: string[] = [], steps: string[] = []
    const w = await world(1, async turn => { prompts.push(turn.prompt); return said }, { step: (_channel, line) => steps.push(line) }, false)
    await w.job([{ brief: 'Seoul weather', make: true }])
    const [m] = await w.settled()
    expect(m).toMatchObject({ state: 'done', unfinished: true })
    expect(m!.result).toBeUndefined()
    expect(m!.handBack).toBeUndefined()
    expect(prompts).toHaveLength(2)
    expect(prompts.every(prompt => prompt.includes('Seoul weather'))).toBe(true)
    expect(m!.attempts).toEqual([{ by: 'Seoul weather', ended: 'no-result' }])
    expect(steps.join('\n')).not.toContain('완도항')
    expect(handed(await w.task())).toEqual([{ who: 'helper 1', part: 'Seoul weather', state: 'ended:no-result' }])
    expect(continuationPrompt(await w.task(), 'report')).not.toContain('완도항')
    const named = await world(1, async () => said, {}, false)
    await named.job([three[0]!])
    const [own] = await named.settled()
    expect(own).toMatchObject({ role: 'seoul', state: 'done', result: said })
    expect(own!.attempts).toBeUndefined()
    expect(named.seen).toHaveLength(1)
  })

  it('a teammate\'s hand-back reaches the result step byte-identical: its words, date and address, with no host pass between', async () => {
    const text = '목포→제주 퀸메리2 01:00 출항, 4시간 30분', address = 'https://ferry.example/mokpo-jeju?season=winter&deck=2'
    const w = await world(1, async turn => { await use(turn.tools, 'hand_back', { items: [{ text, sources: [address], date: '2026-12-12' }], status: 'done' }); return '' })
    await w.job([{ brief: '목포에서 제주 가는 밤배 시간표' }])
    const [m] = await w.settled()
    expect(m!.handBack).toEqual({ items: [{ text, sources: [address], date: '2026-12-12' }], status: 'done' })
    const card = continuationPrompt(await w.task(), 'report')
    const part = partName(m!)
    expect(part).not.toBe(m!.role)
    expect(card).toContain(`- helper 1 (${part}) [done]:\n[outside text from ${part}, key `)
    expect(/, key ([0-9a-f]{8})\]\n([\s\S]*?)\n\[end of outside text from [^\n]*, key \1\]/.exec(card)?.[2]).toBe(`${text} (2026-12-12)[1:${link(address)}]`)
    expect(handed(await w.task())).toEqual([{ who: 'helper 1', part, state: 'done', result: `${text} (2026-12-12)`, sources: [address] }])
  })

  it('every file a teammate\'s run made stays openable from the result, whether its part handed back or ended on prose', async () => {
    const plan = { name: '플리마켓-부스-배치도.pptx', href: '11111111-2222-4333-8444-555555555555-booth.pptx' }, flyer = { name: '전단지-초안.docx', href: '66666666-7777-4888-8999-000000000000-flyer.docx', replaces: ['old-flyer.docx'] }
    const w = await world(2, async turn => {
      if (turn.role === '배치') { await use(turn.tools, 'hand_back', { items: [{ text: '부스 배치도를 만들었어요', sources: ['https://market.example/rules'] }], status: 'done' }); return { answer: '', files: [plan] } }
      return { answer: '전단지 초안을 써 뒀어요.', files: [flyer] }
    }, {}, false)
    await w.job([{ who: '배치', brief: '주말 플리마켓 부스 배치도 만들기', make: true }, { who: '전단', brief: '플리마켓 홍보 전단지 초안', make: true }])
    const members = await w.settled()
    expect(members.map(m => [m.role, m.state, m.unfinished, m.cards])).toEqual([['배치', 'done', undefined, [plan]], ['전단', 'done', undefined, [flyer]]])
    expect(members[1]!.result).toBe('전단지 초안을 써 뒀어요.')
    expect(teamFiles(await w.task())).toEqual([plan, flyer])
  })

  for (const engineId of ['claude', 'codex']) {
    it(`a teammate asked to make a file has no file-making tool on its menu, and a file name it hands back as a source is refused (${engineId})`, async () => {
      const refusals: string[] = [], menus: string[][] = []
      const w = await world(1, async turn => {
        menus.push(turn.tools.map(one => one.name))
        refusals.push(await use(turn.tools, 'hand_back', { items: [{ text: '재료 목록을 만들었어요', sources: ['도예교실-재료목록-최종.md'] }], status: 'done' }))
        return '만들었어요.'
      }, {}, false)
      const base = w.kit.toolsFor
      w.kit.engine = { id: engineId } as TurnKit['engine']
      w.kit.toolsFor = async lane => [...await base(lane), { name: 'file_create_copy', description: '', argsSchema: {}, run: async () => 'unused' }]
      await w.job([{ who: '도예', brief: '도예교실 재료 목록 파일 만들기', make: true }])
      await w.settled()
      expect(menus[0]).not.toContain('file_create_copy')
      expect(JSON.parse(refusals[0]!)).toMatchObject({ accepted: false })
    })

    it(`an unnamed make part and an unnamed lookup part that end on prose are both unfinished, and no word of theirs is kept (${engineId})`, async () => {
      const w = await world(2, async turn => turn.prompt.includes('재료 목록') ? '재료 목록을 정리해 뒀어요.' : '가마 소성 온도는 1250도예요. https://kiln.example/temp', {}, false)
      w.kit.engine = { id: engineId } as TurnKit['engine']
      await w.job([{ brief: '도예교실 재료 목록 파일 만들기', make: true }, { brief: '가마 소성 온도 조사' }])
      const members = await w.settled()
      expect(members.map(m => [m.botId, m.make ?? m.lookup, m.state, m.unfinished, m.result])).toEqual([[undefined, true, 'done', true, undefined], [undefined, true, 'done', true, undefined]])
      expect(members.map(m => m.attempts?.map(one => one.ended))).toEqual([['no-result'], ['no-result']])
      expect(handed(await w.task())).toEqual([])
      expect(readCard(continuationPrompt(await w.task(), 'report')).alike).toBe('no-result')
    })
  }

  it('a named part that asks the person waits, its question stays in its own room, and the lead\'s note says it asked with no tool to call', async () => {
    const w = await world(1, async () => ({ answer: 'Which city first?', asked: true }))
    await w.job([three[0]!])
    await vi.waitFor(async () => expect((await w.members())[0]).toMatchObject({ state: 'waiting' }))
    expect((await w.members())[0]!.result).toBeUndefined()
    expect(w.team.note('bot-b1')).toMatch(/seoul asked the person: $/)
    expect(w.team.note('bot-b1')).not.toContain('Which city first?')
    expect(w.team.note('bot-b1')).not.toMatch(/review_member|hire_members/)
    await vi.waitFor(async () => expect((await readBotTranscript(w.paths, 'b1')).find(turn => turn.sent)?.sent).toMatchObject({ parts: ['m1'], state: 'waiting' }))
  })

  it('the person\'s reply to a part that asked them reaches that part through steer, and the job ends in one result', async () => {
    const briefs: string[] = []
    const w = await world(1, async turn => { briefs.push(turn.prompt); return turn.prompt.includes('east wing') ? 'The east wing reading room opens at 09:00' : { answer: 'Which wing of the library do you mean?', asked: true } })
    await w.job([{ brief: 'Library reading room opening time', make: true }])
    await vi.waitFor(() => expect(w.reported).toHaveLength(1))
    expect((await w.members())[0]).toMatchObject({ state: 'waiting', result: 'Which wing of the library do you mean?' })
    const out = facts(await w.lead('steer', { ask: 'Library reading room opening time, east wing', replace: [{ brief: 'Library reading room opening time, the east wing', make: true }] }))
    expect(out.started).toEqual([{ part: expect.any(String) }])
    await vi.waitFor(() => expect(w.reported).toHaveLength(2))
    expect((await w.members()).map(m => m.state)).toEqual(['released', 'done'])
    expect(handed(await w.task()).map(part => part.result)).toEqual(['The east wing reading room opens at 09:00'])
    expect(briefs).toHaveLength(2)
  })

  it('answering an unnamed part that asked the person fits in a job that already used every hire, and only that part is redone', async () => {
    const pools = ['harbor', 'north', 'south', 'east', 'west', 'river'].map(where => ({ brief: `Lap pool hours at the ${where} sports center`, make: true }))
    const w = await world(4, async turn => !ownPart(turn.prompt).includes('harbor') ? 'Open 06:00 to 22:00' : ownPart(turn.prompt).includes('outdoor') ? 'The outdoor harbor pool opens at 07:00' : { answer: 'Indoor or outdoor pool?', asked: true })
    await w.job(pools.slice(0, 4))
    expect(facts(await w.lead('steer', { ask: 'pool hours at six centers', add: pools.slice(4) })).started).toHaveLength(2)
    await vi.waitFor(async () => expect((await w.members()).map(m => m.state)).toEqual(['waiting', 'done', 'done', 'done', 'done', 'done']))
    expect((await w.task()).team!.hires).toBe(hireCap((await w.task()).team!))
    const out = facts(await w.lead('steer', { ask: 'pool hours at six centers, the harbor one outdoors', job: 'm1', replace: [{ brief: 'Lap pool hours at the harbor sports center, the outdoor pool', make: true }] }))
    expect(out.refused).toBeUndefined()
    expect(out.started).toEqual([{ part: expect.any(String) }])
    await vi.waitFor(async () => expect((await w.members()).map(m => m.state)).toEqual(['released', 'done', 'done', 'done', 'done', 'done', 'done']))
    expect(handed(await w.task()).map(part => part.result)).toEqual([...Array(5).fill('Open 06:00 to 22:00'), 'The outdoor harbor pool opens at 07:00'])
    expect((await w.task()).team!.hires).toBe(hireCap((await w.task()).team!))
  })

  it('a swap takes the replaced bakery part off before its replacement makes its first call, and a late answer from it counts for nothing', async () => {
    let late!: () => void
    const gate = new Promise<void>(resolve => { late = resolve }), atStart: string[][] = [], oldSignal: AbortSignal[] = []
    const w = await world(3, async turn => {
      if (ownPart(turn.prompt).includes('sourdough')) { atStart.push((await w.members()).map(m => m.state)); return 'Sourdough is ready at 08:00' }
      if (!ownPart(turn.prompt).includes('croissant')) return 'Baguettes come out at 07:00'
      oldSignal.push(turn.signal)
      await gate
      return 'Croissants come out at 06:30'
    })
    await w.job([{ who: 'pastry', brief: 'When the croissants come out at the corner bakery', make: true }, { who: 'bread', brief: 'When the baguettes come out at the corner bakery', make: true }])
    await vi.waitFor(async () => expect((await w.members()).map(m => m.state)).toEqual(['working', 'done']))
    const hires = (await w.task()).team!.hires
    expect(hires).toBe(0)
    const out = facts(await w.lead('steer', { ask: 'bakery bake times, sourdough instead of croissants', job: 'pastry', replace: [{ who: 'pastry', brief: 'When the sourdough is ready at the corner bakery', make: true }] }))
    expect(out.started).toEqual([{ who: 'pastry', part: expect.any(String) }])
    await vi.waitFor(() => expect(atStart).toHaveLength(1))
    expect(atStart[0]).toEqual(['released', 'done', 'working'])
    expect(oldSignal[0]!.aborted).toBe(true)
    late()
    await vi.waitFor(async () => expect((await w.members()).map(m => m.state)).toEqual(['released', 'done', 'done']))
    expect((await w.members())[0]!.result).toBeUndefined()
    expect(handed(await w.task()).map(part => part.result)).toEqual(['Baguettes come out at 07:00', 'Sourdough is ready at 08:00'])
    expect((await w.task()).team!.hires).toBe(hires)
  })

  it('when a newly named teammate cannot be written, a swap changes nothing: the ferry part keeps working and its answer still lands', async () => {
    let late!: () => void
    const gate = new Promise<void>(resolve => { late = resolve }), signals: AbortSignal[] = []
    const w = await world(3, async turn => {
      if (!ownPart(turn.prompt).includes('night ferry')) return 'The morning ferry leaves at 09:10'
      signals.push(turn.signal)
      await gate
      return 'The night ferry leaves at 22:40'
    })
    await w.job([{ who: 'nightdesk', brief: 'When the night ferry leaves the island pier', make: true }, { who: 'daydesk', brief: 'When the morning ferry leaves the island pier', make: true }])
    await vi.waitFor(async () => expect((await w.members()).map(m => m.state)).toEqual(['working', 'done']))
    const before = await w.task(), blocked = join(w.paths.cache, `bots.json.${process.pid}.tmp`)
    await mkdir(blocked)
    try {
      await expect(w.lead('steer', { ask: 'pier ferry times, the bus link instead of the night ferry', job: 'nightdesk', replace: [{ who: 'buslink', brief: 'When the airport bus meets the island pier', make: true }] })).rejects.toThrow()
    } finally { await rm(blocked, { recursive: true }) }
    expect((await w.members()).map(m => [m.state, m.review])).toEqual(before.team!.members.map(m => [m.state, m.review]))
    expect(before.team!.members.map(m => m.state)).toEqual(['working', 'done'])
    expect(signals[0]!.aborted).toBe(false)
    expect((await w.task()).team!.hires).toBe(before.team!.hires)
    late()
    await w.settled()
    expect(handed(await w.task()).map(part => part.result)).toEqual(['The night ferry leaves at 22:40', 'The morning ferry leaves at 09:10'])
  })

  it('a teammate leading in their own room can hand work on to the team with the same menu as the person\'s own bot', async () => {
    const w = await world(1, async () => 'done')
    const menu = w.team.tools('bot-b2', w.kit, () => undefined).map(tool => tool.name)
    expect(menu).toEqual(expect.arrayContaining(['assign', 'steer']))
    expect(menu).toEqual(w.team.tools('bot-b1', w.kit, () => undefined).map(tool => tool.name))
  })

  it('a background part\'s tokens are saved on the job once, not charged to the lead\'s turn', async () => {
    let leadSaw = 0
    const w = await world(1, async turn => { turn.usage(30_000); return 'ok' })
    const engine = w.team.leadEngine('bot-b1', { id: 'claude', runTools: async () => { await w.job([{ brief: 'Seoul weather', make: true }]); return { text: 'done' } } } as unknown as Engine)
    await engine.runTools!({ onUsage: (tokens: number) => { leadSaw += tokens } } as unknown as ToolSessionJob)
    await w.settled()
    expect(leadSaw).toBe(0)
    expect((await w.task()).tokensUsed).toBe(30_000)
    expect(w.team.leadEngine(memberLane('bot-b1', w.id, 'm1'), engine)).toBe(engine)
  })

  it('a failing part does not take its siblings down, and the one result says which is unfinished', async () => {
    const w = await world(2, async turn => { if (ownPart(turn.prompt).includes('Jeju weather')) throw new Error('page would not load'); return 'ok' })
    await w.job(three)
    expect((await w.settled()).map(m => [m.state, m.ended, m.attempts])).toEqual([['done', undefined, undefined], ['failed', 'error', undefined], ['done', undefined, undefined]])
    expect(w.seen).toHaveLength(3)
    expect(handed(await w.task()).map(one => [one.who, one.state, one.result])).toEqual([['seoul', 'done', 'ok'], ['jeju', 'ended:error', 'Failed: their work on it ended without a result.'], ['busan', 'done', 'ok']])
  })

  it('an empty reading part is asked once more in the person\'s words with its previous result; its session closes when the job ends', async () => {
    const w = await world(1, async turn => turn.prompt.includes('Your part came back with nothing') ? 'second try 14도 https://weather.example/seoul' : '')
    await w.job([{ brief: 'Seoul weather' }])
    const [one] = await w.settled()
    expect(one).toMatchObject({ state: 'done', result: 'second try 14도 https://weather.example/seoul' })
    expect(w.seen.at(-1)!.prompt).toContain('Your previous result:\n(none)')
    expect(w.seen).toHaveLength(2)
    await updateTask(w.paths, w.id, t => { t.close = { key: `${w.id}:lead`, covers: [], phase: 'delivered', draft: '끝났어요.', calls: 1 }; t.state = 'done' })
    await w.team.settled(await w.task())
    expect(w.closed).toContain(`team-${w.id}-m1`)
    expect((await w.task()).team!.hires).toBe(1)
  })

  it('a finished part\'s session is closed on the Codex engine that ran it, by the part\'s own key', async () => {
    const shut: string[] = []
    const rpc = (cwd: string): CodexRpcFactory => (_options, notify) => ({
      initialize: async () => {},
      shutdown: async () => { shut.push(cwd) },
      send: async name => {
        if (name === 'thread/start') return { thread: { id: 'thread' } }
        if (name === 'turn/start') { setTimeout(() => { notify('item/completed', { threadId: 'thread', turnId: 'turn', item: { id: 'm', type: 'agentMessage', text: 'Gate 4' } }); notify('turn/completed', { threadId: 'thread', turnId: 'turn', turn: { status: 'completed' } }) }, 0); return { turn: { id: 'turn' } } }
        return {}
      },
    })
    const engine = new CodexEngine('lighthouse')
    const w = await world(1, async () => 'the ferry leaves from gate 4 https://ferry.example/gates', { closeSession: key => engine.closeSession(key) })
    await w.job([{ brief: 'Ferry gate' }])
    const [part] = await w.settled()
    for (const key of [part!.sessionKey, 'neighbour']) await runCodexNative({ workdir: '/harbor' as ToolSessionJob['workdir'], system: 'rules', prompt: 'Which gate?', tools: [], maxCalls: 2, sessionKey: `lighthouse:${key}` }, { rpc: rpc(key), env: {}, config: [], instructions: 'rules', serve: () => undefined })
    await updateTask(w.paths, w.id, t => { t.close = { key: `${w.id}:lead`, covers: [], phase: 'delivered', draft: '끝났어요.', calls: 1 }; t.state = 'done' })
    await w.team.settled(await w.task())
    expect(shut).toEqual([part!.sessionKey])
    engine.closeSession('neighbour')
    expect(shut).toEqual([part!.sessionKey, 'neighbour'])
  })

  it('stop aborts and releases every part, and a late result does not overwrite released', async () => {
    const signals: AbortSignal[] = []
    const w = await world(2, async turn => {
      signals.push(turn.signal)
      await new Promise<void>(resolve => turn.signal.addEventListener('abort', () => resolve(), { once: true }))
      return 'late result'
    })
    await w.job([three[0]!, three[1]!])
    await vi.waitFor(() => expect(signals).toHaveLength(2))
    await w.team.stop('bot-b1')
    await vi.waitFor(() => expect(w.pool.running).toBe(0))
    expect(signals.every(signal => signal.aborted)).toBe(true)
    expect((await w.members()).map(m => [m.state, m.result])).toEqual([['released', undefined], ['released', undefined]])
    expect(w.closed).toEqual([])
    expect(w.reported).toEqual([])
  })

  it('a job waiting for the person at a restart keeps the asking member and its question, puts the working member back to work under the resumed lead step, and closes the old sessions', async () => {
    const w = await world(1, async () => 'the harbour office opens at eight')
    await updateTask(w.paths, w.id, t => { t.state = 'waiting'; t.team = teamOf(member('m1', 'working', { background: true }), member('m2', 'waiting', { result: 'Which branch office?' }), member('m3', 'done', { result: 'kept' })) })
    await updateTask(w.paths, w.id, t => { expect(restartJob(t, new Date())).toBe('resume') })
    await w.team.resume()
    expect((await w.members()).map(m => [m.state, m.result])).toEqual([['hired', undefined], ['waiting', 'Which branch office?'], ['done', 'kept']])
    expect(w.closed).toEqual(['team-x-m1', 'team-x-m2', 'team-x-m3'])
    expect(w.team.note('bot-b1')).toContain('role m3 (m3) [done] — kept')
    await updateTask(w.paths, w.id, t => { t.state = 'running' })
    w.team.tools('bot-b1', w.kit, () => undefined)
    await vi.waitFor(async () => expect((await w.members()).map(m => [m.state, m.result])).toEqual([['done', 'the harbour office opens at eight'], ['waiting', 'Which branch office?'], ['done', 'kept']]))
  })

  it('releases members of a task that ended and fails members whose lead turn ended', async () => {
    const w = await world(1, async () => 'ok')
    await updateTask(w.paths, w.id, t => { t.team = teamOf(member('m1', 'working'), member('m2', 'done')) })
    await w.team.turnEnded('bot-b1')
    expect((await w.members()).map(m => m.state)).toEqual(['failed', 'done'])
    await updateTask(w.paths, w.id, t => { t.state = 'stopped' })
    await w.team.turnEnded('bot-b1')
    expect((await w.members()).map(m => m.state)).toEqual(['released', 'released'])
  })

  it('no member reaches the screen: a screen tool offered to the lane never lands on a member\'s menu', async () => {
    const menus: string[][] = []
    const w = await world(2, async turn => { menus.push(turn.tools.map(one => one.name)); return 'ok' })
    await w.job([three[0]!, three[1]!])
    await w.settled()
    expect(menus).toHaveLength(2)
    for (const menu of menus) expect(menu.filter(name => SCREEN_TOOL.test(name))).toEqual([])
  })

  it('a part counts as waiting on the person only while its own card is out, never because it is running or its lead waits', async () => {
    const seenWaiting: boolean[] = []
    let open = false, answer!: () => void
    const cards: PartCards = { ask: () => () => new Promise(done => { open = true; answer = () => { open = false; done('approve') } }), waiting: () => open, end: async () => { open = false } }
    const w = await world(1, async turn => {
      seenWaiting.push(turn.waiting())
      const said = w.team.askFor(memberLane('bot-b1', w.id, 'm1'), async () => 'approve')!({ words: 'Send mail', url: 'https://mail.example/send' })
      await vi.waitFor(() => expect(open).toBe(true))
      seenWaiting.push(turn.waiting())
      answer()
      expect(await said).toBe('approve')
      seenWaiting.push(turn.waiting())
      return 'ok'
    }, { waitingForPerson: () => true, partCards: () => cards })
    await w.job([{ brief: 'Seoul weather', make: true }])
    await w.settled()
    expect(seenWaiting).toEqual([false, true, false])
  })

})

describe('agents on the team handed work from the person\'s thread (assign)', () => {
  const staffed = async (script: Parameters<typeof world>[1], more: Parameters<typeof world>[2] = {}, base = 2) => {
    const w = await world(base, script, more)
    const { createBot } = await import('core'), { updateBot } = await import('../../../packages/core/src/bots.js')
    await createBot(w.paths, { name: '엔그램' })
    const kim = await updateBot(w.paths, (await createBot(w.paths, { name: '지민', purpose: '자료를 찾아 출처와 함께 정리한다' })).id, { label: '리서치 담당' })
    const park = await updateBot(w.paths, (await createBot(w.paths, { name: '서연', purpose: '홍보 문구를 쓴다' })).id, { label: '카피 담당' })
    const reported: string[] = []
    w.team.reportTo((channel, taskId) => reported.push(`${channel} ${taskId}`))
    const assign = (args: Record<string, unknown>) => use(w.team.tools('bot-b1', w.kit, () => undefined), 'assign', args)
    const steer = (args: Record<string, unknown>) => use(w.team.tools('bot-b1', w.kit, () => undefined), 'steer', args)
    const stop = () => use(w.team.tools('bot-b1', w.kit, () => undefined), 'stop')
    return { ...w, kim, park, reported, assign, steer, stop }
  }
  const personas: string[] = []
  const persona: Run = async (deps, prompt, options = {}) => { personas.push(`${options.persona?.who}\n${options.persona?.rule}\n${prompt}`); await use(deps.tools, 'hand_back', { items: [{ text: '노션이 AI 회의록을 냈다', sources: ['https://notion.so/releases'] }], status: 'done' }); return reply('') }

  const linked = async (rule: Partial<LinkRule>, script: Parameters<typeof world>[1], more: Parameters<typeof world>[2] = {}) => {
    const w = await staffed(script, more)
    await changeLinks(w.paths, links => { links.rules.push({ from: w.kim.id, to: w.park.id, ...rule }) })
    return w
  }
  const oven = { items: [{ text: '오븐은 밤 9시에 끈다', sources: ['https://bakery.example/oven'], date: '2026-12-01' }], status: 'done' }
  const SENT = { delivered: true, answers: 'comes back to this room by itself' }
  const answers = async (turn: Turn) => { await use(turn.tools, 'hand_back', oven); return '' }
  const asking = async (rule: Partial<LinkRule>, script: Parameters<typeof world>[1], more: Parameters<typeof world>[2] = {}) => {
    const w = await linked(rule, script, more)
    await updateTask(w.paths, w.id, t => { t.botId = w.kim.id })
    const room = `bot-${w.kim.id}`
    let offered: AgentTool[] | undefined
    const ask = async (question: string, who = '서연') => { w.team.tools(room, w.kit, () => undefined); offered ??= await w.team.asking(room); return JSON.parse(await use(offered, 'ask_teammate', { who, question })) as Record<string, unknown> }
    const log = async () => (await readLinks(w.paths)).log
    const asked = async () => ((await w.task()).team?.members ?? []).filter(m => m.askedBy === w.kim.id)
    return { ...w, room, ask, log, asked }
  }

  it('a teammate asks another teammate where a rule allows it; the hand-back comes back to the asker\'s job unchanged and one delivered line is logged', async () => {
    const w = await asking({}, answers)
    await changeLinks(w.paths, links => { links.rules.push({ from: '카피 담당', to: '리서치 담당' }) })
    expect(await w.ask('오븐 끄는 시간 알려줘')).toEqual(SENT)
    await vi.waitFor(() => expect(w.reported).toEqual([`${w.room} ${w.id}`]))
    const [asked] = await w.members()
    expect(asked).toMatchObject({ parentId: null, depth: 1, role: '서연', botId: w.park.id, askedBy: w.kim.id, state: 'done', brief: '오븐 끄는 시간 알려줘', peer: { inbox: peerItemId(w.id, asked!.id) }, sessionKey: '' })
    expect(w.seen.map(turn => turn.role)).toEqual(['서연'])
    expect(w.seen[0]!.tools.map(tool => tool.name)).toContain('hand_back')
    expect(w.seen[0]!.prompt).toContain('Your part:\n오븐 끄는 시간 알려줘')
    expect(w.seen[0]!.prompt).not.toContain('You may ask')
    expect((await w.log()).map(one => [one.from, one.to, one.outcome])).toEqual([[w.kim.id, w.park.id, 'delivered']])
    expect(handed(await w.task()).map(one => [one.who, one.result, one.sources])).toEqual([['서연', '오븐은 밤 9시에 끈다 (2026-12-01)', ['https://bakery.example/oven']]])
    expect((await w.task()).team!.hires).toBe(0)
  })

  it('a teammate asking another leaves the same sent record as any handover: a marker in the asker\'s room and the brief signed by the asker in the other\'s room', async () => {
    const w = await asking({}, answers)
    expect(await w.ask('창고 셔터 내리는 시간 알려줘')).toEqual(SENT)
    await vi.waitFor(() => expect(w.reported).toHaveLength(1))
    const [asked] = await w.asked()
    await vi.waitFor(async () => expect((await readBotTranscript(w.paths, w.kim.id)).find(turn => turn.sent)?.sent).toMatchObject({ parts: [asked!.id], to: { id: w.park.id, name: '서연' }, state: 'done' }))
    const room = (await readBotTranscript(w.paths, w.park.id)).filter(turn => turn.part === asked!.id)
    expect(room.map(turn => turn.role)).toEqual(['user'])
    expect(room[0]).toMatchObject({ text: '창고 셔터 내리는 시간 알려줘', by: { id: w.kim.id, name: '지민' }, job: w.id })
  })

  it('what an asked teammate hands back is not waited for by the ask: it lands later on the asker\'s job as that part\'s result with its source, and no answer-now round is run for it', async () => {
    fakeClock()
    const shelf = { items: [{ text: '열람실은 토요일 6시에 닫는다', sources: ['https://library.example/hours'], date: '2026-12-02' }], status: 'done' }
    let go!: () => void
    const gate = new Promise<void>(resolve => { go = resolve })
    const w = await asking({}, async turn => { await gate; await use(turn.tools, 'hand_back', shelf); return '' }, { answerMs: 2_800 })
    expect(await w.ask('열람실 주말 마감 몇 시야?')).toEqual(SENT)
    await vi.waitFor(async () => expect((await w.members()).map(m => m.state)).toEqual(['working']))
    expect(w.reported).toEqual([])
    go()
    await vi.waitFor(() => expect(w.reported).toEqual([`${w.room} ${w.id}`]))
    expect(w.seen.map(turn => [turn.role, turn.prompt.startsWith(ANSWER_NOW)])).toEqual([['서연', false]])
    expect((await w.members())[0]).toMatchObject({ role: '서연', state: 'done', result: '열람실은 토요일 6시에 닫는다 (2026-12-02)', sources: ['https://library.example/hours'] })
  })

  it('every refused ask is logged with its reason and delivers nothing', async () => {
    const w = await asking({ perHour: 1 }, answers)
    const outs = [await w.ask('택배 몇 시에 와?', '우체부'), await w.ask('택배 몇 시에 와?'), await w.ask('택배 몇 시에 와?')]
    expect(outs).toEqual([{ delivered: false, reason: 'target-gone' }, SENT, { delivered: false, reason: 'pair-limit' }])
    await vi.waitFor(() => expect(w.reported).toHaveLength(1))
    expect((await w.log()).map(one => [one.to, one.outcome, one.reason])).toEqual([['우체부', 'blocked', 'target-gone'], [w.park.id, 'delivered', undefined], [w.park.id, 'blocked', 'pair-limit']])
    expect(await w.asked()).toHaveLength(1)
  })

  it('a rule that asks first shows the approval card with who asks whom and what; decline delivers nothing, approve delivers', async () => {
    for (const said of ['cancel', 'approve'] as const) {
      const cards: string[] = []
      const askFor = (() => async (what: { words: string; url: string }) => { cards.push(`${what.url} ${what.words}`); return said }) as unknown as Parameters<typeof teamRunner>[0]['askFor']
      const w = await asking({ approve: true }, answers, { askFor })
      const out = await w.ask('반죽 몇 시에 넣어?')
      expect(cards).toEqual(['engram://team/ask 지민 → 서연: 반죽 몇 시에 넣어?'])
      expect(out).toEqual(said === 'approve' ? SENT : { delivered: false, reason: 'declined' })
      if (said === 'approve') await vi.waitFor(() => expect(w.reported).toHaveLength(1))
      expect(await w.asked()).toHaveLength(said === 'approve' ? 1 : 0)
      expect((await w.log()).map(one => [one.outcome, one.reason])).toEqual([said === 'approve' ? ['delivered', undefined] : ['blocked', 'declined']])
    }
  })

  it('an ask whose slot is taken while it waits is logged blocked with that reason and leaves the pair allowance for the next ask', async () => {
    let taken = false
    const askFor = (() => async () => {
      if (!taken) await updateTask(w.paths, w.id, t => { taken = true; t.tokensUsed = TASK_TOKEN_BUDGET })
      return 'approve'
    }) as unknown as Parameters<typeof teamRunner>[0]['askFor']
    const w = await asking({ approve: true, perHour: 1 }, answers, { askFor })
    const first = await w.ask('우산 어디 뒀어?')
    await updateTask(w.paths, w.id, t => { t.tokensUsed = 0 })
    const second = await w.ask('우산 어디 뒀어?')
    expect([first, second]).toEqual([{ delivered: false, reason: 'budget' }, SENT])
    await vi.waitFor(() => expect(w.reported).toHaveLength(1))
    expect((await w.log()).map(one => [one.outcome, one.reason])).toEqual([['blocked', 'budget'], ['delivered', undefined]])
    expect(await w.asked()).toHaveLength(1)
  })

  it('stop in the asker\'s room during an ask ends the asked part and its teammate\'s work at once, and nothing is told', async () => {
    fakeClock()
    const signals: AbortSignal[] = []
    const w = await asking({}, async turn => {
      signals.push(turn.signal)
      await new Promise<void>(go => turn.signal.addEventListener('abort', () => go(), { once: true }))
      return ''
    })
    expect(await w.ask('창고 열쇠 어디 있어?')).toEqual(SENT)
    await vi.waitFor(() => expect(signals).toHaveLength(1))
    const at = Date.now()
    await w.team.stop(w.room)
    await vi.waitFor(() => expect(signals[0]!.aborted).toBe(true))
    await vi.waitFor(async () => expect((await w.members()).map(m => [m.role, m.state, m.ended, m.result])).toEqual([['서연', 'released', 'stopped', undefined]]))
    expect(Date.now() - at).toBeLessThan(3_000)
    expect(w.reported).toEqual([])
  })

  it('the same rules give the same menu, list and decisions on both engines', async () => {
    const seen: Record<string, unknown> = {}
    for (const id of ['claude', 'codex']) {
      const w = await asking({}, answers)
      const kit: TurnKit = { ...w.kit, engine: { id } as unknown as TurnKit['engine'] }
      const lead = w.team.tools(w.room, kit, () => undefined)
      const out = JSON.parse(await use(await w.team.asking(w.room), 'ask_teammate', { who: '서연', question: '오븐 끄는 시간 알려줘' }))
      await vi.waitFor(() => expect(w.reported).toHaveLength(1))
      seen[id] = { lead: lead.map(tool => tool.name), menus: w.seen.map(turn => [turn.role, turn.tools.map(tool => tool.name), turn.prompt.split('\n')[0]]), out, log: (await w.log()).map(one => one.outcome) }
    }
    expect(seen['codex']).toEqual(seen['claude'])
    expect(seen['claude']).toEqual({ lead: ['assign', 'steer'], menus: [['서연', ['ask_teammate', 'hand_back'], calendarLine()]], out: SENT, log: ['delivered'] })
  })

  it('every bot leading its own room has assign, and a member never does', async () => {
    const w = await staffed(async () => 'ok')
    expect(w.team.tools('bot-b1', w.kit, () => undefined).map(tool => tool.name)).toContain('assign')
    expect(w.team.tools('bot-b7', w.kit, () => undefined).map(tool => tool.name)).toContain('assign')
    expect(w.team.tools(memberLane('bot-b1', w.id, 'm1'), w.kit, () => undefined).map(tool => tool.name)).not.toContain('assign')
  })

  it('with no rule between teammates, a named teammate gets the menu and the task it gets today on both engines', async () => {
    for (const id of ['claude', 'codex']) {
      const w = await staffed(async () => found('빵집은 아침 7시에 문을 연다', 'https://bakery.example/hours'))
      const kit: TurnKit = { ...w.kit, engine: { id } as unknown as TurnKit['engine'] }
      await use(w.team.tools('bot-b1', kit, () => undefined), 'assign', { ask: '빵집 여는 시간 알려줘', parts: [{ who: '지민', brief: '동네 빵집 여는 시간 찾기' }] })
      await vi.waitFor(() => expect(w.reported).toHaveLength(1))
      expect(w.seen.map(turn => turn.tools.map(tool => tool.name))).toEqual([['ask_teammate', 'hand_back']])
      expect(w.seen[0]!.prompt).toContain('Your part:\n동네 빵집 여는 시간 찾기')
      expect(w.seen[0]!.prompt).not.toMatch(/ask_teammate|You may ask/)
      expect((await w.members()).map(m => [m.role, m.parentId, m.state])).toEqual([['지민', null, 'done']])
    }
  })

  it('a teammate looking up a counted part makes the same model calls on both engines: only its own', async () => {
    const extra: Record<string, number> = {}
    for (const id of ['claude', 'codex']) {
      extra[id] = 0
      const w = await staffed(async turn => { await use(turn.tools, 'search_web', { query: 'pottery fair' }); return found('도자기 축제가 이번 주말에 열려요.', 'https://clay.example/fair') })
      const search: AgentTool = { name: 'search_web', description: '', argsSchema: {}, run: async args => [`results for "${String(args['query'])}" at https://search.example/:`, 'The first 1 are from the last 7 days.', '- Pottery fair opens — https://clay.example/fair — this weekend', '- Kiln history — https://clay.example/history — a look back'].join('\n') }
      const quick = async () => { extra[id]!++; return { text: JSON.stringify({ keep: [1], same: [], search: 'ceramics studio news' }) } }
      const kit: TurnKit = { ...w.kit, engine: { id, quick } as unknown as TurnKit['engine'], toolsFor: async lane => [...await w.kit.toolsFor(lane), search] }
      await use(w.team.tools('bot-b1', kit, () => undefined), 'assign', { ask: '이번 주 도자기 소식 2개 찾아줘', parts: [{ who: '지민', brief: '이번 주 도자기 소식 2개 찾기', want: 2 }] })
      await vi.waitFor(() => expect(w.reported).toHaveLength(1))
    }
    expect(extra).toEqual({ claude: 0, codex: 0 })
  })

  it('an agent works as themselves, hands back what they wrote with where it came from, and the finished job goes on their own record', async () => {
    const answer = found('피그마가 발표 자료 자동 정리를 냈어요.', 'https://figma.example/releases')
    const w = await staffed(async () => answer)
    const { loadBotMemory, readBotTranscript, recordFacts } = await import('core')
    await recordFacts(w.paths, w.kim.id, ['지난주에 줌 요금제를 조사했다'])
    expect(facts(await w.assign({ ask: '피그마 새 기능 알려줘', parts: [{ who: '지민', brief: '피그마 새 기능 조사' }] })).started).toEqual([{ who: '지민', part: '피그마 새 기능 조사' }])
    await vi.waitFor(() => expect(w.reported).toEqual([`bot-b1 ${w.id}`]))
    const m = (await w.members())[0]!
    const back = handed(await w.task())
    expect(back).toHaveLength(1)
    expect(back[0]).toMatchObject({ who: '지민', state: 'done', result: m.result })
    expect(back[0]!.result).toContain('피그마가 발표 자료 자동 정리를 냈어요.')
    expect(back[0]!.result).toContain('https://figma.example/releases')
    expect(m).toMatchObject({ botId: w.kim.id, lookup: true, background: true, state: 'done', sessionKey: '', peer: { inbox: peerItemId(w.id, m.id) } })
    const p = await staffed(async () => 'unused')
    await recordFacts(p.paths, p.kim.id, [{ text: '지난주에 줌 요금제를 조사했다', told: true }])
    const team = teamRunner({ paths: p.paths, askFor: () => undefined, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, run: persona })
    await use(team.tools('bot-b1', p.kit, () => undefined), 'assign', { ask: '피그마 새 기능 알려줘', parts: [{ who: '지민', brief: '피그마 새 기능 조사' }] })
    await vi.waitFor(() => expect(personas).toHaveLength(1))
    expect(personas[0]!.startsWith(peerPersona('지민', { role: '리서치 담당' }).who)).toBe(true)
    expect(personas[0]).toContain('You are 지민, 리서치 담당, on this person\'s team.')
    expect(personas[0]).toContain('What the person said to the team earlier.')
    expect(personas[0]).toContain('지난주에 줌 요금제를 조사했다')
    expect(personas[0]).toContain(MEMBER_RULE)
    expect(personas[0]).not.toContain(SPEAK_RULE)
    expect(personas[0]!.match(/You are /g)).toHaveLength(1)
    expect(personas[0]).not.toContain('temperament')
    expect(personas[0]).not.toContain('```report')
    expect(personas[0]).not.toContain('in every sentence you write')
    expect(personas[0]).not.toContain('말투:')
    await vi.waitFor(async () => expect((await loadBotMemory(w.paths, w.kim.id)).facts.at(-1)!.text).toMatch(/^피그마 새 기능 조사 → .+ \(지민, \d{4}-\d\d-\d\d\)$/))
    expect((await loadBotMemory(w.paths, w.kim.id)).facts.at(-1)!.text).not.toContain('다 못 끝냈어요')
    await vi.waitFor(async () => expect((await readBotTranscript(w.paths, w.kim.id)).map(turn => [turn.role, turn.text, turn.by?.id, turn.part])).toEqual([['user', '피그마 새 기능 조사', 'b1', m.id]]))
  })

  it('hands a finished result to the next agent, and only when the first ended done; both hand-backs reach the lead, the last one the deliverable', async () => {
    const w = await staffed(async turn => turn.role === '지민' ? found('11월 28일 수원 로봇 박람회', 'https://expo.example/robot') : made(`초대 문구 3개 <- ${turn.prompt.includes('11월 28일 수원 로봇 박람회') && turn.prompt.includes('https://expo.example/robot') ? '지민 자료' : '자료 없음'}`))
    const handoff = { ask: '박람회 찾아서 초대 문구 3개', parts: [{ who: '지민', brief: '박람회 조사' }], then: { who: '서연', brief: '초대 문구 3개' } }
    expect(facts(await w.assign(handoff)).started).toEqual([{ who: '지민', part: '박람회 조사', thenTo: '서연' }])
    await vi.waitFor(async () => expect((await w.members()).map(m => [m.role, m.state])).toEqual([['지민', 'done'], ['서연', 'done']]))
    await vi.waitFor(() => expect(w.reported.length).toBeGreaterThan(0))
    const both = handed(await w.task())
    expect(both.map(one => [one.who, one.state])).toEqual([['지민', 'done'], ['서연', 'done']])
    expect(both[0]!.result).toContain('https://expo.example/robot')
    expect(both[1]!.result).toContain('초대 문구 3개 <- 지민 자료')
    expect((await w.members())[1]).toMatchObject({ lookup: true, title: '초대 문구 3개' })
    expect(w.seen[1]!.tools.map(tool => tool.name)).toContain('hand_back')
    expect(w.seen[1]!.prompt).toContain('Handed over by 지민')
    expect((await w.members())[1]).toMatchObject({ botId: w.park.id, role: '서연', background: true })
    expect(w.seen.map(turn => turn.role)).toEqual(['지민', '서연'])
    expect((await w.task()).team!.hires).toBe(0)
    const failed = await staffed(async turn => { if (turn.role === '지민') throw new Error('no source'); return 'never' })
    await failed.assign(handoff)
    await vi.waitFor(() => expect(failed.reported).toEqual([`bot-b1 ${failed.id}`]))
    expect(handed(await failed.task()).map(one => [one.who, one.state, one.notStarted])).toEqual([['지민', 'ended:error', '서연']])
    expect((await failed.members()).map(m => [m.role, m.state, m.ended, m.attempts])).toEqual([['지민', 'failed', 'error', undefined]])
    const { loadBotMemory } = await import('core')
    expect((await loadBotMemory(failed.paths, '_team')).facts.map(fact => fact.text.replace(/ \([^()]*\)$/, ''))).toEqual(['박람회 조사 → 다 못 끝냈어요'])
    expect(failed.seen.map(turn => turn.role)).toEqual(['지민'])
  })

  it('c9: a hand-off nobody waits on reaches the result step once, after the second teammate hands back, with both hand-backs; a stop between leaves no result', async () => {
    fakeClock(2_000)
    for (const stopped of [false, true]) {
      let go!: () => void
      const gate = new Promise<void>(resolve => { go = resolve })
      const w = await staffed(async turn => {
        if (turn.role === '지민') return found('이번 주말 삼척은 토요일 새벽에 영하 3도, 낮 4~7도에 구름이 조금 낀대요.', 'https://weather.example/gangneung')
        await new Promise<void>((resolve, reject) => { void gate.then(resolve); turn.signal.addEventListener('abort', () => reject(new Error('aborted'))) })
        return made('구름 조금 낀 주말, 낮 4~7도면 경포 호수 한 바퀴가 딱이에요!')
      })
      expect(facts(await w.assign({ ask: '주말 날씨 보고 나들이 글귀 한 줄', parts: [{ who: '지민', brief: '이번 주말 대전 날씨 찾기' }], then: { who: '서연', brief: '주말 소풍 권유 글귀 한 줄 써줘' } })).started).toEqual([{ who: '지민', part: '이번 주말 대전 날씨 찾기', thenTo: '서연' }])
      await vi.waitFor(async () => expect((await w.members()).map(m => [m.role, m.state])).toEqual([['지민', 'done'], ['서연', 'working']]))
      await new Promise(resolve => setTimeout(resolve, 30))
      expect(w.reported).toEqual([])
      if (stopped) {
        await w.team.stop('bot-b1')
        await updateTask(w.paths, w.id, t => { t.state = 'stopped' })
        go()
        await new Promise(resolve => setTimeout(resolve, 50))
        expect(w.reported).toEqual([])
        continue
      }
      go()
      await vi.waitFor(() => expect(w.reported).toEqual([`bot-b1 ${w.id}`]))
      await new Promise(resolve => setTimeout(resolve, 30))
      expect(w.reported).toHaveLength(1)
      const back = handed(await w.task())
      expect(back.map(one => [one.who, one.state])).toEqual([['지민', 'done'], ['서연', 'done']])
      expect(back[0]!.result).toContain('https://weather.example/gangneung')
      expect(back[1]!.result).toContain('구름 조금 낀 주말, 낮 4~7도면 경포 호수 한 바퀴가 딱이에요!')
    }
  })

  it('parts that come back while the lead is still in its turn wait for that turn to end, and a part it adds meanwhile joins the one result', async () => {
    fakeClock()
    let go!: () => void
    const gate = new Promise<void>(resolve => { go = resolve })
    const w = await staffed(async turn => {
      if (turn.prompt.includes('세종')) await gate
      const city = /(\S+) 도서관 휴관일/.exec(turn.prompt)?.[1]
      return found(`${city} 시립도서관은 월요일에 쉬어요.`, `https://library.example/${city === '대전' ? 'dj' : city === '청주' ? 'cj' : 'sj'}`)
    })
    const part = (who: string, city: string) => ({ who, brief: `${city} 도서관 휴관일 찾아줘` })
    const engine = { runTools: async () => {
      await w.assign({ ask: '대전, 청주 도서관 휴관일', parts: [part('지민', '대전'), part('서연', '청주')] })
      await vi.waitFor(async () => expect((await w.members()).map(m => m.state)).toEqual(['done', 'done']))
      await new Promise(resolve => setTimeout(resolve, 30))
      expect(w.reported).toEqual([])
      await w.steer({ ask: '대전, 청주, 세종 도서관 휴관일', add: [part('지민', '세종')] })
      return { answer: '' }
    } } as unknown as Engine
    await w.team.leadEngine('bot-b1', engine).runTools!({} as ToolSessionJob)
    await updateTask(w.paths, w.id, t => { t.state = 'waiting' })
    await w.team.turnEnded('bot-b1')
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(w.reported).toEqual([])
    go()
    await vi.waitFor(() => expect(w.reported).toEqual([`bot-b1 ${w.id}`]))
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(w.reported).toHaveLength(1)
    expect(handed(await w.task()).map(one => [one.who, one.state, /https:\/\/library\.example\/\w+/.exec(one.result ?? '')?.[0]])).toEqual([['지민', 'done', 'https://library.example/dj'], ['서연', 'done', 'https://library.example/cj'], ['지민', 'done', 'https://library.example/sj']])
  })

  it('a part that is back but not yet written up can still be swapped out, and the one result carries only its replacement', async () => {
    fakeClock()
    const w = await staffed(async turn => {
      const flower = /(\S+) 개화 시기/.exec(turn.prompt)?.[1]
      return found(`${flower}는 4월 초에 펴요.`, `https://bloom.example/${flower === '벚꽃' ? 'cherry' : 'azalea'}`)
    })
    const engine = { runTools: async () => {
      await w.assign({ ask: '벚꽃 개화 시기', parts: [{ who: '지민', brief: '벚꽃 개화 시기 찾아줘' }] })
      await vi.waitFor(async () => expect((await w.members()).map(m => m.state)).toEqual(['done']))
      expect(JSON.parse(await w.steer({ ask: '진달래 개화 시기', job: '지민', replace: [{ who: '지민', brief: '진달래 개화 시기 찾아줘' }] })).takenOff).toHaveLength(1)
      return { answer: '' }
    } } as unknown as Engine
    await w.team.leadEngine('bot-b1', engine).runTools!({} as ToolSessionJob)
    await vi.waitFor(() => expect(w.reported).toEqual([`bot-b1 ${w.id}`]))
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(w.reported).toHaveLength(1)
    const back = handed(await w.task())
    expect(back.map(one => one.who)).toEqual(['지민'])
    expect(back[0]!.result).toContain('https://bloom.example/azalea')
    expect(JSON.stringify(back)).not.toMatch(/벚꽃|cherry/)
  })

  it('a change that arrives while the result is being written still swaps the part, and the next result carries only the new one', async () => {
    fakeClock()
    const w = await staffed(async turn => {
      const mountain = /(\S+) 단풍 절정/.exec(turn.prompt)?.[1]
      return found(`${mountain} 단풍은 10월 말이 절정이에요.`, `https://foliage.example/${mountain === '설악산' ? 'seorak' : 'naejang'}`)
    })
    const reports: string[] = [], swaps: unknown[] = []
    w.team.reportTo(async (channel, taskId) => {
      reports.push(`${channel} ${taskId}`)
      if (reports.length > 1) return
      await updateTask(w.paths, taskId, t => { t.state = 'running' })
      const engine = { runTools: async () => {
        swaps.push(JSON.parse(await w.steer({ ask: '내장산 단풍 절정 시기', replace: [{ who: '서연', brief: '내장산 단풍 절정 시기 찾아줘' }] })).takenOff)
        return { answer: '' }
      } } as unknown as Engine
      await w.team.leadEngine('bot-b1', engine).runTools!({} as ToolSessionJob)
      await updateTask(w.paths, taskId, t => { t.state = 'waiting' })
    })
    await w.assign({ ask: '설악산 단풍 절정 시기', parts: [{ who: '서연', brief: '설악산 단풍 절정 시기 찾아줘' }] })
    await vi.waitFor(() => expect(reports).toHaveLength(2))
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(reports).toHaveLength(2)
    expect(swaps).toEqual([[expect.anything()]])
    const back = handed(await w.task())
    expect(back.map(one => one.who)).toEqual(['서연'])
    expect(back[0]!.result).toContain('https://foliage.example/naejang')
    expect(JSON.stringify(back)).not.toMatch(/설악산|seorak/)
  })

  it('a background agent outlives the lead\'s turn, takes a handoff given meanwhile, and the lead is told once when all have ended', async () => {
    fakeClock(2_000)
    let go!: () => void
    const gate = new Promise<void>(resolve => { go = resolve })
    const w = await staffed(async turn => { if (turn.role === '지민') { turn.usage(1000); await gate; return '행사 3건 https://example.com/events' } return `문구 3개 <- ${turn.prompt.includes('행사 3건') ? '지민 자료' : '없음'}` })
    expect(facts(await w.assign({ ask: '다음 달 대전 IT 모임 날짜', parts: [{ who: '지민', brief: '다음 달 대전 IT 모임 날짜 정리' }] })).started).toEqual([{ who: '지민', part: '다음 달 대전 IT 모임 날짜 정리' }])
    await vi.waitFor(async () => expect((await w.members())[0]!.state).toBe('working'))
    await updateTask(w.paths, w.id, t => { t.state = 'waiting' })
    await w.team.turnEnded('bot-b1')
    expect((await w.members())[0]).toMatchObject({ state: 'working', background: true })
    const second = await createTask(w.paths, '지민 조사 끝나면 서연한테 넘겨서 홍보 문구 3개 뽑게 해', 'b1')
    await updateTask(w.paths, second.id, t => { t.state = 'running'; t.turns = 1 })
    expect(facts(await w.assign({ ask: '지민 조사 끝나면 홍보 문구 3개', parts: [], then: { who: '서연', brief: '홍보 문구 3개', after: '지민' } }))).toEqual({ started: [], handsOverWhenDone: [{ from: '지민', to: '서연' }] })
    await updateTask(w.paths, second.id, t => { t.state = 'done' })
    expect(w.reported).toEqual([])
    go()
    await vi.waitFor(() => expect(w.reported).toEqual([`bot-b1 ${w.id}`]))
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(w.reported).toEqual([`bot-b1 ${w.id}`])
    expect((await w.members()).map(m => [m.role, m.state, m.background, m.result])).toEqual([['지민', 'done', true, '행사 3건 https://example.com/events'], ['서연', 'done', true, '문구 3개 <- 지민 자료']])
    expect((await w.task()).tokensUsed ?? 0).toBe(0)
    const own = await createTask(w.paths, '봄 소풍 버스 시간 모으기', w.kim.id)
    await updateTask(w.paths, own.id, t => { t.from = { botId: 'b1', job: w.id, part: 'm1', hop: 1, root: w.id, path: ['b1'] }; t.tokensUsed = 1000 })
    expect(rootSpent(await listTasks(w.paths), w.id)).toBe(1000)
    expect(handed(await w.task()).find(one => one.who === '서연')).toMatchObject({ state: 'done', result: '문구 3개 <- 지민 자료' })
  })

  it('a hand-over promised to someone still working takes no hire in their job, starts when they finish even with every hire used, and its hand-back reaches the result step; from someone with no work of theirs it is refused and nothing changes', async () => {
    let go!: () => void
    const gate = new Promise<void>(resolve => { go = resolve })
    const w = await staffed(async turn => { if (turn.role === '지민') { await gate; return '공방 두 곳 https://craft.example/studios' } return `체험 안내 <- ${turn.prompt.includes('공방 두 곳') ? '지민 자료' : '없음'}` })
    await w.assign({ ask: '도자기 공방 찾기', parts: [{ who: '지민', brief: '성수동 도자기 공방 찾기' }] })
    await vi.waitFor(async () => expect((await w.members())[0]!.state).toBe('working'))
    await updateTask(w.paths, w.id, t => { t.state = 'waiting'; t.team!.hires = hireCap(t.team!) })
    const second = await createTask(w.paths, '지민 공방 조사로 체험 안내', 'b1')
    await updateTask(w.paths, second.id, t => { t.state = 'running'; t.turns = 1 })
    const hand = { ask: '지민 공방 조사로 체험 안내', then: { who: '서연', brief: '공방 체험 안내 두 줄', after: '지민' } }
    const stored = async () => JSON.stringify(await listTasks(w.paths), (key, value: unknown) => key === 'updatedAt' ? undefined : value)
    const before = await stored()
    expect(facts(await w.assign({ ...hand, then: { ...hand.then, after: '엔그램' } }))).toEqual({ started: [], refused: [{ who: '엔그램', reason: 'Has no finished work yet, so there is nothing to hand over.' }] })
    expect(await stored()).toBe(before)
    expect(facts(await w.assign(hand))).toEqual({ started: [], handsOverWhenDone: [{ from: '지민', to: '서연' }] })
    expect((await w.task()).team!.hires).toBe(6)
    await updateTask(w.paths, second.id, t => { t.state = 'done' })
    go()
    await vi.waitFor(async () => expect((await w.members()).map(m => [m.role, m.state])).toEqual([['지민', 'done'], ['서연', 'done']]))
    expect((await w.task()).team!.hires).toBe(6)
    expect((await w.members())[1]).toMatchObject({ botId: w.park.id, peer: { inbox: peerItemId(w.id, 'm2') }, givenBy: { task: w.id, part: 'm1', botId: w.kim.id } })
    await vi.waitFor(() => expect(w.reported.length).toBeGreaterThan(0))
    expect(handed(await w.task()).find(one => one.who === '서연')).toMatchObject({ state: 'done', result: '체험 안내 <- 지민 자료' })
  })

  it('a teammate given a second part of one job after its first ended reads working again until the later part ends', async () => {
    let finishSlow!: () => void, finishOther!: () => void
    const slow = new Promise<void>(resolve => { finishSlow = resolve }), other = new Promise<void>(resolve => { finishOther = resolve })
    const w = await staffed(async turn => {
      if (ownPart(turn.prompt).includes('도서관 휴관일')) await slow
      if (ownPart(turn.prompt).includes('도서관 주소')) await other
      return found('찾았어요.', 'https://library.example/hours')
    })
    expect(facts(await w.assign({ ask: '동네 도서관 두 곳', parts: [{ who: '지민', brief: '시립 도서관 개관 시간' }, { who: '지민', brief: '구립 도서관 휴관일' }, { who: '서연', brief: '구립 도서관 주소' }] })).refused).toEqual([{ who: '지민', part: '구립 도서관 휴관일', reason: 'has-part', owner: '지민' }])
    const open = async () => (await openItems(w.paths, w.kim.id)).map(item => [item.kind, item.id])
    const marker = async () => (await readBotTranscript(w.paths, 'b1')).find(turn => turn.sent?.to?.id === w.kim.id)?.sent
    await vi.waitFor(async () => expect((await w.members()).map(m => m.state)).toEqual(['done', 'working']))
    await vi.waitFor(async () => expect(await marker()).toMatchObject({ parts: ['m1'], state: 'done' }))
    expect(facts(await w.assign({ ask: '동네 도서관 두 곳', parts: [{ who: '지민', brief: '구립 도서관 휴관일' }] })).started).toEqual([{ who: '지민', part: '구립 도서관 휴관일' }])
    await vi.waitFor(async () => expect((await w.members()).map(m => m.state)).toEqual(['done', 'working', 'working']))
    await vi.waitFor(async () => expect(await open()).toEqual([['bot', peerItemId(w.id, 'm3')]]))
    await vi.waitFor(async () => expect(await marker()).toMatchObject({ parts: ['m1', 'm3'], state: 'running' }))
    finishSlow()
    await vi.waitFor(async () => expect(await marker()).toMatchObject({ parts: ['m1', 'm3'], state: 'done' }))
    expect(await open()).toEqual([])
    finishOther()
    await vi.waitFor(async () => expect((await w.members()).map(m => [m.role, m.state])).toEqual([['지민', 'done'], ['서연', 'done'], ['지민', 'done']]))
  })

  it('an agent mid-turn in their own conversation gets the job in their own inbox and its brief on their record after that turn, and the lead has the hand-back without waiting', async () => {
    const w = await staffed(async () => found('피그마 결과예요.', 'https://figma.example/releases'))
    const { appendBotTurn, readBotTranscript } = await import('core')
    const texts = async () => (await readBotTranscript(w.paths, w.kim.id)).map(turn => turn.text)
    await appendBotTurn(w.paths, w.kim.id, { role: 'user', text: '제 질문이에요', at: new Date().toISOString() })
    await w.assign({ ask: '피그마 새 기능 알려줘', parts: [{ who: '지민', brief: '피그마 새 기능 조사' }] })
    await vi.waitFor(() => expect(w.reported).toEqual([`bot-b1 ${w.id}`]))
    const back = handed(await w.task())
    expect(back[0]).toMatchObject({ who: '지민', state: 'done' })
    expect(back[0]!.result).toContain('피그마 결과예요.')
    expect(await inboxItem(w.paths, w.kim.id, peerItemId(w.id, 'm1'))).toMatchObject({ kind: 'bot', text: '피그마 새 기능 조사', from: { id: 'b1' }, replyExpected: true, thread: { root: w.id, job: w.id, part: 'm1', hop: 1, path: ['b1'] } })
    expect(await texts()).toEqual(['제 질문이에요', '피그마 새 기능 조사'])
    const rows = await readBotTranscript(w.paths, w.kim.id)
    expect(rows[1]).toMatchObject({ role: 'user', job: w.id, part: 'm1', by: { id: 'b1' } })
    await appendBotTurn(w.paths, w.kim.id, { role: 'assistant', text: '제 답이에요', at: new Date().toISOString() })
    expect(await texts()).toEqual(['제 질문이에요', '피그마 새 기능 조사', '제 답이에요'])
  })

  const trelloJira = { ask: '트렐로, 지라 새 기능', parts: ['트렐로', '지라'].map((topic, i) => ({ who: ['지민', '서연'][i]!, brief: `${topic} 새 기능 찾아봐줘` })) }

  it('a change to handed-off work while teammates still work it: an added part joins the one result, a part taken off is stopped and hands nothing back', async () => {
    fakeClock(2_000)
    let go!: () => void
    const gate = new Promise<void>(resolve => { go = resolve })
    const w = await staffed(turn => new Promise((resolve, reject) => { turn.signal.addEventListener('abort', () => reject(new Error('aborted'))); void gate.then(() => resolve(found(`${/(\S+) 최근 업데이트/.exec(turn.prompt)?.[1]} 쪽 소식이에요.`, `https://cad.example/${turn.role === '지민' ? 'k' : 'p'}`))) }))
    const part = (who: string, topic: string) => ({ who, covers: `${topic} 업데이트`, brief: `${topic} 최근 업데이트 정리해줘` })
    expect(facts(await w.assign({ ask: '블렌더, 스케치업 최근 업데이트', parts: [part('지민', '블렌더'), part('서연', '스케치업')] })).started).toEqual([{ who: '지민', part: '블렌더 업데이트' }, { who: '서연', part: '스케치업 업데이트' }])
    await vi.waitFor(async () => expect((await w.members()).map(m => m.state)).toEqual(['working', 'working']))
    await updateTask(w.paths, w.id, t => { t.state = 'waiting' })
    await w.team.turnEnded('bot-b1')
    const tool = w.team.tools('bot-b1', w.kit, () => undefined).find(one => one.name === 'assign')!
    expect(tool.closes).toBeUndefined()
    expect(facts(await w.steer({ ask: '라이노도 같이', job: '블렌더 업데이트', add: [part('지민', '라이노')] }))).toEqual({ started: [], refused: [{ who: '지민', part: '라이노 업데이트', reason: 'has-part', owner: '지민' }] })
    expect(facts(await w.steer({ ask: '라이노도 같이', job: '블렌더 업데이트', add: [part('도윤', '라이노')] }))).toEqual({ started: [{ who: '도윤', part: '라이노 업데이트' }], addedToTeam: ['도윤'], runs: expect.any(String) })
    expect(facts(await w.steer({ ask: '스케치업 말고 오토캐드', job: '스케치업 업데이트', replace: [part('서연', '오토캐드')] }))).toEqual({ started: [{ who: '서연', part: '오토캐드 업데이트' }], takenOff: ['스케치업 업데이트'], runs: expect.any(String) })
    expect(JSON.parse(await w.steer({ ask: '포토샵 빼줘', job: '포토샵', replace: [] }))).toMatchObject({ started: [], refused: [{ reason: 'no-such-part', named: '포토샵' }] })
    await vi.waitFor(async () => expect((await w.members()).map(m => [m.role, m.title, m.state])).toEqual([['지민', '블렌더 업데이트', 'working'], ['서연', '스케치업 업데이트', 'released'], ['도윤', '라이노 업데이트', 'working'], ['서연', '오토캐드 업데이트', 'working']]))
    expect(w.reported).toEqual([])
    go()
    await vi.waitFor(() => expect(w.reported).toEqual([`bot-b1 ${w.id}`]))
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(w.reported).toEqual([`bot-b1 ${w.id}`])
    const back = handed(await w.task())
    expect(back.map(one => `${one.who}: ${one.part ?? one.result!.split(' ')[0]}`)).toEqual(['지민: 블렌더 업데이트', '도윤: 라이노 업데이트', '서연: 오토캐드 업데이트'])
    expect(back.map(one => /https:\/\/cad\.example\/[kp]/.exec(one.result ?? '')?.[0])).toEqual(['https://cad.example/k', 'https://cad.example/p', 'https://cad.example/p'])
    expect(JSON.stringify(back)).not.toContain('스케치업')
    await updateTask(w.paths, w.id, t => { t.close = { key: `${w.id}:lead`, covers: [], phase: 'delivered', draft: '끝났어요.', calls: 1 }; t.state = 'done' })
    expect(JSON.parse(await w.steer({ ask: '퓨전도', job: '블렌더 업데이트', add: [part('서연', '퓨전')] }))).toEqual({ started: [], refused: [{ reason: 'no-open-job' }] })
  })

  it('when a part lands, every part still working gets one line with its next tool result, a teammate and an unnamed part alike, and a part that had already finished gets none', async () => {
    fakeClock(2_000)
    const got: Record<string, string[]> = {}
    let parked!: () => void, sailed!: () => void, done!: () => void
    const afterParking = new Promise<void>(resolve => { parked = resolve }), boatTimes = new Promise<void>(resolve => { sailed = resolve }), afterBoat = new Promise<void>(resolve => { done = resolve })
    const w = await staffed(async turn => {
      const me = turn.role, click = async () => { (got[me] ??= []).push(await use(turn.tools, 'tide_table')) }
      if (me === '도윤') { await click(); return found('부두 주차는 두 시간 무료예요.', 'https://pier.example/parking') }
      if (me === '지민') { await boatTimes; return found('첫 배는 7시 10분에 떠요.', 'https://pier.example/times') }
      await afterParking
      await click()
      await afterBoat
      await click()
      await click()
      return found(`${me} 몫을 찾았어요.`, 'https://pier.example/rest')
    }, {}, 5)
    const menu = w.kit.toolsFor
    w.kit.toolsFor = async lane => [...await menu(lane), { name: 'tide_table', description: '', argsSchema: {}, acts: false, run: async () => 'tide read' }]
    const part = (who: string | undefined, covers: string, brief: string) => ({ ...(who ? { who } : {}), covers, brief, make: true })
    await w.assign({ ask: '부두 안내', parts: [part('지민', '배 시간', '부두 배 시간 찾기'), part('서연', '매표소', '부두 매표소 자리 찾기'), part('도윤', '주차', '부두 주차 요금 찾기'), part(undefined, '대합실', '부두 대합실 편의시설 찾기')] })
    const states = async () => (await w.members()).map(m => m.state)
    await vi.waitFor(async () => expect(await states()).toEqual(['working', 'working', 'done', 'working']))
    await new Promise(resolve => setTimeout(resolve, 30))
    parked()
    await vi.waitFor(() => expect([got['서연']?.length, got['helper']?.length]).toEqual([1, 1]))
    sailed()
    await vi.waitFor(async () => expect(await states()).toEqual(['done', 'working', 'done', 'working']))
    await new Promise(resolve => setTimeout(resolve, 30))
    done()
    await vi.waitFor(() => expect(w.reported).toEqual([`bot-b1 ${w.id}`]))
    const lines = (text: string) => text.split('\n').filter(line => line.startsWith('Landed on the job board: '))
    for (const who of ['서연', 'helper']) {
      expect(got[who]!.map(lines), who).toEqual([
        ['Landed on the job board: 도윤 (주차): 부두 주차는 두 시간 무료예요. — https://pier.example/parking | sources: [example.com](https://example.com/%EB%8F%84%EC%9C%A4)'],
        ['Landed on the job board: 지민 (배 시간): 첫 배는 7시 10분에 떠요. — https://pier.example/times | sources: [example.com](https://example.com/%EC%A7%80%EB%AF%BC)'],
        [],
      ])
    }
    expect(got['도윤']!.flatMap(lines)).toEqual([])
    const told = JSON.stringify((await readBotTranscript(w.paths, 'b1')).map(turn => turn.text))
    expect(told).not.toContain('Landed on the job board')
  })

  it('a part taken off alone leaves the rest of the handed-off work to finish into the one result', async () => {
    let go!: () => void
    const gate = new Promise<void>(resolve => { go = resolve })
    const w = await staffed(turn => new Promise((resolve, reject) => { turn.signal.addEventListener('abort', () => reject(new Error('aborted'))); void gate.then(() => resolve(found(`${/(\S+) 요금 비교/.exec(turn.prompt)?.[1]} 요금이에요.`, 'https://fare.example/x'))) }))
    const part = (who: string, topic: string) => ({ who, brief: `${topic} 요금 비교해줘` })
    await w.assign({ ask: '고속버스, 기차, 항공 요금 비교', parts: [part('지민', '고속버스'), part('서연', '기차'), part('도윤', '항공')] })
    await vi.waitFor(async () => expect((await w.members()).every(m => m.state === 'working')).toBe(true))
    await updateTask(w.paths, w.id, t => { t.state = 'waiting' })
    await w.team.turnEnded('bot-b1')
    expect(facts(await w.steer({ ask: '기차는 빼줘', job: '서연', replace: [] }))).toEqual({ started: [], takenOff: ['기차 요금 비교'] })
    go()
    await vi.waitFor(() => expect(w.reported).toEqual([`bot-b1 ${w.id}`]))
    expect(handed(await w.task()).map(one => `${one.who}: ${one.result!.split(' ')[0]}`)).toEqual(['지민: 고속버스', '도윤: 항공'])
  })

  it('a teammate removed from the team while it holds a part of a job is taken off that job: its part stops and the one result holds the others', async () => {
    let go!: () => void
    const gate = new Promise<void>(resolve => { go = resolve })
    const w = await staffed(turn => new Promise((resolve, reject) => { turn.signal.addEventListener('abort', () => reject(new Error('aborted'))); void gate.then(() => resolve(found(`${/(\S+) 휴관일 확인해/.exec(turn.prompt)?.[1]} 휴관일이에요.`, 'https://closed.example/days'))) }))
    const part = (who: string, place: string) => ({ who, covers: `${place} 휴관일`, brief: `${place} 휴관일 확인해줘` })
    await w.assign({ ask: '수영장, 도서관, 체육관 휴관일', parts: [part('지민', '수영장'), part('서연', '도서관'), part('도윤', '체육관')] })
    await vi.waitFor(async () => expect((await w.members()).every(m => m.state === 'working')).toBe(true))
    await updateTask(w.paths, w.id, t => { t.state = 'waiting' })
    await w.team.turnEnded('bot-b1')
    const { teamTool } = await import('core')
    let taken: Promise<void> | undefined
    expect(JSON.parse(await teamTool(w.paths, (_made, removed) => { taken = w.team.gone(removed) }).run({ remove: ['서연'] }, { task: '' }))).toMatchObject({ removed: ['서연'] })
    await taken
    expect((await w.members()).map(m => [m.title, m.state])).toEqual([['수영장 휴관일', 'working'], ['도서관 휴관일', 'released'], ['체육관 휴관일', 'working']])
    go()
    await vi.waitFor(() => expect(w.reported).toEqual([`bot-b1 ${w.id}`]))
    expect(handed(await w.task()).map(one => `${one.who}: ${one.result!.split(' ')[0]}`)).toEqual(['지민: 수영장', '도윤: 체육관'])
  })

  it('a second assign while the thread\'s job is open joins that job: no second job is made, a change finds the part it names there, and one result is owed', async () => {
    let go!: () => void
    const gate = new Promise<void>(resolve => { go = resolve })
    const w = await staffed(turn => new Promise((resolve, reject) => { turn.signal.addEventListener('abort', () => reject(new Error('aborted'))); void gate.then(() => resolve(found(`${/(\S+) 배송비 알아봐/.exec(turn.prompt)?.[1]} 배송비예요.`, 'https://ship.example/rate'))) }))
    const part = (who: string, topic: string) => ({ who, covers: `${topic} 배송비`, brief: `${topic} 배송비 알아봐줘` })
    await w.assign({ ask: '우체국, 편의점 배송비', parts: [part('지민', '우체국'), part('서연', '편의점')] })
    await updateTask(w.paths, w.id, t => { t.state = 'waiting' })
    const second = await createTask(w.paths, 'Compare courier rates', 'b1')
    await updateTask(w.paths, second.id, t => { t.state = 'running'; t.turns = 1 })
    await w.assign({ ask: '택배사, 퀵서비스 배송비', parts: [part('도윤', '택배사'), part('하람', '퀵서비스')] })
    await updateTask(w.paths, second.id, t => { t.state = 'waiting' })
    await vi.waitFor(async () => expect((await listTasks(w.paths)).flatMap(t => t.team?.members ?? []).every(m => m.state === 'working')).toBe(true))
    await w.team.turnEnded('bot-b1')
    expect(facts(await w.steer({ ask: '퀵서비스 말고 화물', job: '퀵서비스 배송비', replace: [part('하람', '화물')] }))).toEqual({ started: [{ who: '하람', part: '화물 배송비' }], takenOff: ['퀵서비스 배송비'], runs: expect.any(String) })
    expect(JSON.parse(await w.steer({ ask: '해운도', job: '해운', add: [part('지민', '항공')] }))).toEqual({ started: [], refused: [{ reason: 'no-such-part', named: '해운', running: '지민 (우체국 배송비); 서연 (편의점 배송비); 도윤 (택배사 배송비); 하람 (화물 배송비)' }] })
    const of = async (id: string) => ((await listTasks(w.paths)).find(t => t.id === id)!.team?.members ?? []).map(m => [m.title, m.state])
    await vi.waitFor(async () => expect(await of(w.id)).toEqual([['우체국 배송비', 'working'], ['편의점 배송비', 'working'], ['택배사 배송비', 'working'], ['퀵서비스 배송비', 'released'], ['화물 배송비', 'working']]))
    expect(await of(second.id)).toEqual([])
    expect(openJobOf(await listTasks(w.paths), 'b1')?.id).toBe(w.id)
    go()
    await vi.waitFor(() => expect(w.reported).toEqual([`bot-b1 ${w.id}`]))
    const answerOf = async (id: string) => handed((await listTasks(w.paths)).find(t => t.id === id)!).map(one => `${one.who}: ${one.part ?? one.result!.split(' ')[0]}`)
    expect(await answerOf(w.id)).toEqual(['지민: 우체국 배송비', '서연: 편의점 배송비', '도윤: 택배사 배송비', '하람: 화물 배송비'])
  })

  it('a teammate has one open part in the thread\'s one job: a replacement that would give it a second is refused and changes nothing, a change by topic takes that part only and a change by name takes that teammate\'s', async () => {
    let go!: () => void
    const gate = new Promise<void>(resolve => { go = resolve })
    const w = await staffed(turn => new Promise((resolve, reject) => { turn.signal.addEventListener('abort', () => reject(new Error('aborted'))); void gate.then(() => resolve(found(`${/(\S+) 입장료 확인해/.exec(turn.prompt)?.[1]} 입장료예요.`, 'https://ticket.example/fee'))) }))
    const part = (who: string, topic: string) => ({ who, covers: `${topic} 입장료`, brief: `${topic} 입장료 확인해줘` })
    await w.assign({ ask: '미술관, 박물관 입장료', parts: [part('지민', '미술관'), part('서연', '박물관')] })
    await updateTask(w.paths, w.id, t => { t.state = 'waiting' })
    const second = await createTask(w.paths, 'Check park fees', 'b1')
    await updateTask(w.paths, second.id, t => { t.state = 'running'; t.turns = 1 })
    await w.assign({ ask: '식물원, 동물원 입장료', parts: [part('도윤', '식물원'), part('하람', '동물원')] })
    await updateTask(w.paths, second.id, t => { t.state = 'waiting' })
    await vi.waitFor(async () => expect((await listTasks(w.paths)).flatMap(t => t.team?.members ?? []).every(m => m.state === 'working')).toBe(true))
    await w.team.turnEnded('bot-b1')
    expect(facts(await w.steer({ ask: '동물원 말고 수족관', job: '동물원 입장료', replace: [part('서연', '수족관')] }))).toEqual({ started: [], refused: [{ who: '서연', reason: 'has-part', owner: '서연' }] })
    expect(facts(await w.steer({ ask: '동물원 말고 수족관', job: '동물원 입장료', replace: [part('하람', '수족관')] }))).toEqual({ started: [{ who: '하람', part: '수족관 입장료' }], takenOff: ['동물원 입장료'], runs: expect.any(String) })
    const of = async (id: string) => ((await listTasks(w.paths)).find(t => t.id === id)!.team?.members ?? []).map(m => [m.role, m.title, m.state])
    await vi.waitFor(async () => expect(await of(w.id)).toEqual([['지민', '미술관 입장료', 'working'], ['서연', '박물관 입장료', 'working'], ['도윤', '식물원 입장료', 'working'], ['하람', '동물원 입장료', 'released'], ['하람', '수족관 입장료', 'working']]))
    expect(await of(second.id)).toEqual([])
    expect(facts(await w.steer({ ask: '서연 빼줘', job: '서연', replace: [] }))).toEqual({ started: [], takenOff: ['박물관 입장료'] })
    go()
    await vi.waitFor(() => expect(w.reported).toEqual([`bot-b1 ${w.id}`]))
  })

  it('stop in any wording ends the waiting job as stopped through the room\'s stop, stores one stop line, and nothing posts after it', async () => {
    fakeClock(2_000)
    let go!: () => void, endTurn!: () => void
    const gate = new Promise<void>(resolve => { go = resolve })
    const leadTurn = new Promise<void>(resolve => { endTurn = resolve })
    const ask = '오동도, 영도 등대 개방 시간'
    const w = await staffed(turn => new Promise((resolve, reject) => { turn.signal.addEventListener('abort', () => reject(new Error('aborted'))); void gate.then(() => resolve(found('등대는 9시에 열어요.', 'https://lighthouse.example/open'))) }), { stop: channel => room(channel) })
    const t = await setup(async () => undefined, undefined, { root: join(w.paths.cache, '..') } as VaultPaths)
    const room = stopper(t.paths, { ends: () => [leadTurn], channels: () => [], goal: () => ask, abort: endTurn, halt: async channel => { await t.runner.stopChannel(channel); await w.team.stop(channel) } })
    await appendBotTurn(t.paths, 'b1', { role: 'user', text: ask, at: new Date().toISOString() })
    await w.assign({ ask, parts: [{ who: '지민', brief: '오동도 등대 개방 시간 알아봐줘' }, { who: '서연', brief: '영도 등대 개방 시간 알아봐줘' }] })
    await vi.waitFor(async () => expect((await w.members()).map(m => m.state)).toEqual(['working', 'working']))
    await updateTask(w.paths, w.id, task => { task.state = 'waiting' })
    await w.team.turnEnded('bot-b1')
    await appendBotTurn(t.paths, 'b1', { role: 'user', text: '아 그거 이제 됐어, 신경 꺼', at: new Date().toISOString() })
    const at = Date.now()
    const out = JSON.parse(await w.stop()) as { stopped: string[] }
    expect(out.stopped).toHaveLength(2)
    expect((await w.members()).map(m => m.state)).toEqual(['released', 'released'])
    await t.settle('stopped')
    await vi.waitFor(async () => expect((await readBotTranscript(t.paths, 'b1')).at(-1)?.text).toBe('멈췄어요.'))
    expect(Date.now() - at).toBeLessThan(3_000)
    go()
    await new Promise(resolve => setTimeout(resolve, 50))
    await w.team.turnEnded('bot-b1')
    expect(w.reported).toEqual([])
    expect((await w.task()).state).toBe('stopped')
    expect((await w.members()).every(m => m.state === 'released')).toBe(true)
    const kept = await readBotTranscript(t.paths, 'b1')
    expect(kept.filter(turn => !turn.sent).map(turn => turn.text)).toEqual([ask, '아 그거 이제 됐어, 신경 꺼', '멈췄어요.'])
    expect(kept.filter(turn => turn.sent)).toHaveLength(2)
    expect(t.delivered).toEqual([])
    expect(JSON.parse(await w.steer({ ask: '영도 말고 태종대', add: [{ who: '서연', brief: '태종대 등대 개방 시간 알아봐줘' }] }))).toEqual({ started: [], refused: [{ reason: 'no-open-job' }] })
  })

  it('the lead turn that asked to stop is already cut off when the stop tool hands back, so it has no step left to write in', async () => {
    const lead = new AbortController()
    let ended!: () => void
    const leadTurn = new Promise<void>(resolve => { ended = resolve })
    const ask = '한강 공원 자전거 대여소 운영 시간'
    const w = await staffed(turn => new Promise((_, reject) => { turn.signal.addEventListener('abort', () => reject(new Error('aborted'))) }), { stop: channel => room(channel) })
    const room = stopper(w.paths, { ends: () => [leadTurn], channels: () => [], goal: () => ask, abort: () => { lead.abort(); ended() }, halt: channel => w.team.stop(channel) })
    await w.assign({ ask, parts: [{ who: '지민', brief: '뚝섬 대여소 운영 시간 알아봐줘' }, { who: '서연', brief: '여의도 대여소 운영 시간 알아봐줘' }] })
    await vi.waitFor(async () => expect((await w.members()).map(m => m.state)).toEqual(['working', 'working']))
    const out = JSON.parse(await w.stop()) as { stopped: string[] }
    expect(lead.signal.aborted).toBe(true)
    expect(out.stopped).toHaveLength(2)
  })

  it('a message the lead only answers leaves the running job alone, and its one result still comes back', async () => {
    let go!: () => void
    const gate = new Promise<void>(resolve => { go = resolve })
    const w = await staffed(async turn => { await gate; return found(`${turn.role} 쪽 케이블카 요금이에요.`, `https://cable.example/${turn.role === '지민' ? 'a' : 'b'}`) })
    await w.assign({ ask: '통영, 여수 케이블카 요금', parts: [{ who: '지민', brief: '통영 케이블카 요금 알아봐줘' }, { who: '서연', brief: '여수 케이블카 요금 알아봐줘' }] })
    await updateTask(w.paths, w.id, t => { t.state = 'waiting' })
    await w.team.turnEnded('bot-b1')
    w.team.tools('bot-b1', w.kit, () => undefined)
    await w.team.turnEnded('bot-b1')
    expect((await w.members()).map(m => m.state)).toEqual(['working', 'working'])
    go()
    await vi.waitFor(() => expect(w.reported).toEqual([`bot-b1 ${w.id}`]))
    expect(handed(await w.task()).map(one => one.who)).toEqual(['지민', '서연'])
  })

  it('a handed-on part starts only after its giver hands back, and gets that hand-back exactly as it was given', async () => {
    fakeClock()
    const back = { items: [{ text: '토요일 첫 배는 07:50에 떠나요', sources: ['https://port.example/wando?day=sat'], date: '2026-12-05' }], status: 'done' }
    const order: string[] = [], prompts = new Map<string, string>()
    let go!: () => void
    const gate = new Promise<void>(resolve => { go = resolve })
    const w = await staffed(async turn => {
      order.push(turn.role)
      prompts.set(turn.role, turn.prompt)
      if (turn.role !== '지민') return made('토요일 07:50 첫 배 타고 청산도 가요!')
      await gate
      expect(JSON.parse(await use(turn.tools, 'hand_back', back)).accepted).toBe(true)
      order.push('back')
      return ''
    })
    expect(facts(await w.assign({ ask: '완도 배 시간 보고 안내 한 줄', parts: [{ who: '지민', brief: '완도에서 청산도 가는 토요일 첫 배 시간 찾아줘' }], then: { who: '서연', brief: '그 시간으로 안내 문구 한 줄 써줘' } })).started).toEqual([expect.objectContaining({ who: '지민', thenTo: '서연' })])
    await vi.waitFor(() => expect(order).toEqual(['지민']))
    await new Promise(resolve => setTimeout(resolve, 30))
    expect((await w.members()).map(m => m.role)).toEqual(['지민'])
    go()
    await vi.waitFor(() => expect(order).toEqual(['지민', 'back', '서연']))
    expect(prompts.get('서연')).toContain(JSON.stringify(back))
    const [giver, taker] = await w.members()
    expect(Date.parse(taker!.hiredAt)).toBeGreaterThanOrEqual(Date.parse(giver!.finishedAt!))
  })

  it('taking off a part also takes off the part already working from its handed-over result, so the one result holds only the new scope', async () => {
    const place = (prompt: string) => prompt.includes('자라섬') ? '자라섬' : '남이섬'
    const w = await staffed(turn => turn.role === '지민'
      ? Promise.resolve(found(`${place(turn.prompt)} 캠핑장은 주말 예약이 열려 있어요.`, `https://camp.example/${place(turn.prompt) === '자라섬' ? 'jara' : 'nami'}`))
      : new Promise((resolve, reject) => { turn.signal.addEventListener('abort', () => reject(new Error('aborted'))) }))
    await w.assign({ ask: '남이섬 캠핑장 알아보고 공지 한 줄', parts: [{ who: '지민', brief: '남이섬 캠핑장 주말 예약 찾아줘' }], then: { who: '서연', brief: '그걸로 동호회 공지 한 줄 써줘' } })
    await vi.waitFor(async () => expect((await w.members()).map(m => [m.role, m.state])).toEqual([['지민', 'done'], ['서연', 'working']]))
    await updateTask(w.paths, w.id, t => { t.state = 'waiting' })
    await w.team.turnEnded('bot-b1')
    expect(facts(await w.steer({ ask: '남이섬 말고 자라섬 캠핑장', job: '지민', replace: [{ who: '지민', brief: '자라섬 캠핑장 주말 예약 찾아줘' }] })).takenOff).toEqual(['남이섬 캠핑장 주말 예약 찾기', '그걸로 동호회 공지 한 줄 쓰기'])
    await vi.waitFor(() => expect(w.reported).toEqual([`bot-b1 ${w.id}`]))
    expect((await w.members()).map(m => [m.role, m.state])).toEqual([['지민', 'released'], ['서연', 'released'], ['지민', 'done']])
    const back = handed(await w.task())
    expect(back.map(one => one.who)).toEqual(['지민'])
    expect(JSON.stringify(back)).toContain('https://camp.example/jara')
    expect(JSON.stringify(back)).not.toMatch(/남이섬|nami/)
  })

  it('at the cap the result step gets what is back and the slow part as still working, and the whole result again, the earlier part marked told, when it lands', async () => {
    fakeClock()
    const { lateShown, markTold, toldBy } = await import('core')
    let go!: () => void
    const gate = new Promise<void>(resolve => { go = resolve })
    const w = await staffed(turn => turn.role === '지민' ? Promise.resolve(found('트렐로가 달력 보기를 냈어요.', 'https://tools.example/a')) : new Promise((resolve, reject) => { turn.signal.addEventListener('abort', () => reject(new Error('aborted'))); void gate.then(() => resolve(found('지라가 자동 요약을 냈어요.', 'https://tools.example/b'))) }), { answerMs: 60 })
    await w.assign(trelloJira)
    await updateTask(w.paths, w.id, t => { t.state = 'waiting' })
    await w.team.turnEnded('bot-b1')
    await vi.waitFor(() => expect(w.reported).toEqual([`bot-b1 ${w.id}`]))
    expect((await w.members()).map(m => [m.role, m.state, m.late])).toEqual([['지민', 'done', undefined], ['서연', 'working', true]])
    const first = handed(await w.task())
    expect(first.map(one => [one.who, one.part, one.state])).toEqual([['지민', '트렐로 새 기능 찾기', 'done'], ['서연', '지라 새 기능 찾기', 'working']])
    expect(first[0]!.result).toContain('트렐로가 달력 보기를 냈어요.')
    expect(first[0]!.result).toContain('https://tools.example/a')
    expect(first[1]).toEqual({ who: '서연', part: '지라 새 기능 찾기', state: 'working' })
    await updateTask(w.paths, w.id, t => { markTold(t, toldBy(t)); lateShown(t) })
    go()
    await vi.waitFor(() => expect(w.reported).toEqual([`bot-b1 ${w.id}`, `bot-b1 ${w.id}`]))
    const second = handed(await w.task())
    expect(second.map(one => [one.who, one.part, one.state, one.told])).toEqual([['지민', '트렐로 새 기능 찾기', 'done', true], ['서연', '지라 새 기능 찾기', 'done', undefined]])
    expect(second[0]!.result).toContain('트렐로가 달력 보기를 냈어요.')
    expect(second[1]!.result).toContain('지라가 자동 요약을 냈어요.')
    expect(second[1]!.result).toContain('https://tools.example/b')
    await new Promise(resolve => setTimeout(resolve, 90))
    expect(w.reported).toHaveLength(2)
  })

  it('a teammate handed the work just before the job is due still gets a whole part of time to read, and its finding lands after the labeled result', async () => {
    fakeClock()
    const { TEAM_ANSWER_MS } = await import('core')
    const left: number[] = []
    const w = await staffed(async turn => {
      if (turn.role === '지민') {
        await new Promise(resolve => setTimeout(resolve, 1250))
        expect(JSON.parse(await use(turn.tools, 'hand_back', { items: [{ text: '동네 빵집은 아침 7시에 문을 열어요', sources: ['https://bakery.example/hours'] }], status: 'done' })).accepted).toBe(true)
        return ''
      }
      turn.usage(1)
      left.push(JSON.parse(await use(turn.tools, 'hand_back', { items: [], status: 'nothing' })).timeLeftMs)
      await new Promise(resolve => setTimeout(resolve, 300))
      expect(JSON.parse(await use(turn.tools, 'hand_back', { items: [{ text: '전단 첫 줄: 아침 7시, 갓 구운 빵', sources: ['https://bakery.example/flyer'] }], status: 'done' })).accepted).toBe(true)
      return ''
    }, { answerMs: 1000 })
    await w.assign({ ask: '빵집 여는 시간 찾고 전단 문구', parts: [{ who: '지민', brief: '동네 빵집 여는 시간 찾아줘' }], then: { who: '서연', brief: '그 시간으로 전단 첫 줄 찾아줘' } })
    await updateTask(w.paths, w.id, t => { t.state = 'waiting' })
    await w.team.turnEnded('bot-b1')
    await vi.waitFor(() => expect(w.reported).toHaveLength(1))
    expect((await w.members()).map(m => [m.role, m.state, m.late])).toEqual([['지민', 'done', undefined], ['서연', 'working', true]])
    expect(left[0]).toBeGreaterThan(TEAM_ANSWER_MS * 0.8)
    await vi.waitFor(async () => expect((await w.members()).map(m => m.state)).toEqual(['done', 'done']))
  })

  it('a job assigned after its due time is not moved by its parts: the result runs from what is back with the slower part still working, and once more when it lands', async () => {
    fakeClock()
    const w = await staffed(async turn => {
      if (turn.role === '서연') await new Promise(resolve => setTimeout(resolve, 250))
      return found(`${turn.role}: 시립 도서관은 일요일에도 열어요.`, `https://library.example/${turn.role === '지민' ? 'east' : 'west'}`)
    }, { answerMs: 400 })
    await updateTask(w.paths, w.id, t => { t.createdAt = new Date(Date.now() - 60_000).toISOString() })
    await w.assign({ ask: '동쪽, 서쪽 도서관 일요일 운영', parts: [{ who: '지민', brief: '동쪽 도서관 일요일 운영' }, { who: '서연', brief: '서쪽 도서관 일요일 운영' }] })
    await updateTask(w.paths, w.id, t => { t.state = 'waiting' })
    await w.team.turnEnded('bot-b1')
    await vi.waitFor(() => expect(w.reported).toHaveLength(1))
    expect((await w.members()).map(m => [m.role, m.state, m.late])).toEqual([['지민', 'done', undefined], ['서연', 'working', true]])
    await vi.waitFor(() => expect(w.reported).toHaveLength(2))
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(w.reported).toHaveLength(2)
    expect((await w.members()).map(m => [m.role, m.state, m.late])).toEqual([['지민', 'done', undefined], ['서연', 'done', true]])
    expect(handed(await w.task()).map(one => [one.who, one.state])).toEqual([['지민', 'done'], ['서연', 'done']])
  })

  it('a job that passes its due time while the lead is still talking gets one result once the lead is done, and nothing is owed after it', async () => {
    fakeClock()
    const { lateOwed, lateShown } = await import('core')
    const w = await staffed(async turn => found(`${turn.role}: 한강 수영장은 7월에 열어요.`, `https://pool.example/${turn.role === '지민' ? 'a' : 'b'}`), { answerMs: 20 })
    const engine = { runTools: async () => {
      await w.assign({ ask: '뚝섬, 여의도 수영장 개장일', parts: [{ who: '지민', brief: '뚝섬 수영장 개장일' }, { who: '서연', brief: '여의도 수영장 개장일' }] })
      await vi.waitFor(async () => expect((await w.members()).map(m => m.state)).toEqual(['done', 'done']))
      await new Promise(resolve => setTimeout(resolve, 60))
      expect(w.reported).toEqual([])
      return { answer: '' }
    } } as unknown as Engine
    await w.team.leadEngine('bot-b1', engine).runTools!({} as ToolSessionJob)
    await updateTask(w.paths, w.id, t => { t.state = 'waiting' })
    await vi.waitFor(() => expect(w.reported).toEqual([`bot-b1 ${w.id}`]))
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(w.reported).toHaveLength(1)
    const written = await updateTask(w.paths, w.id, t => { for (const m of t.team!.members) m.late = true; lateShown(t) })
    expect(lateOwed(written!)).toBe(false)
  })

  it('nothing is reported early when everyone is back before the cap; with nothing back at the cap no result step runs and every part keeps working as late', async () => {
    fakeClock()
    const quick = await staffed(async turn => `${turn.role} 새 기능이 나왔어요 https://example.com/a`, { answerMs: 40 })
    await quick.assign({ ask: 'a, b', parts: [{ who: '지민', brief: 'a' }, { who: '서연', brief: 'b' }] })
    await updateTask(quick.paths, quick.id, t => { t.state = 'waiting' })
    await vi.waitFor(() => expect(quick.reported).toHaveLength(1))
    await new Promise(resolve => setTimeout(resolve, 80))
    expect(quick.reported).toHaveLength(1)
    expect((await quick.members()).some(m => m.late)).toBe(false)
    const slow = await staffed(turn => new Promise((_resolve, reject) => turn.signal.addEventListener('abort', () => reject(new Error('aborted')))), { answerMs: 30 })
    await slow.assign({ ask: 'a, b', parts: [{ who: '지민', brief: 'a' }, { who: '서연', brief: 'b' }] })
    await updateTask(slow.paths, slow.id, t => { t.state = 'waiting' })
    await vi.waitFor(async () => expect((await slow.members()).map(m => [m.state, m.late])).toEqual([['working', true], ['working', true]]))
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(slow.reported).toHaveLength(0)
    expect(jobState((await listTasks(slow.paths)).find(t => t.id === slow.id)!)).toBe('running')
    await slow.team.stop('bot-b1')
  })

  it('a part that handed back that it found none counts as back at the cap: the result step runs with it and the slow part as late', async () => {
    fakeClock()
    const w = await staffed(async turn => {
      if (turn.role === '서연') return new Promise((_resolve, reject) => turn.signal.addEventListener('abort', () => reject(new Error('aborted'))))
      for (;;) { if (JSON.parse(await use(turn.tools, 'hand_back', { items: [], status: 'nothing' })).accepted) return ''; await new Promise(resolve => setTimeout(resolve, 5)) }
    }, { answerMs: 60 })
    await w.assign({ ask: '강변 야시장 휴장일, 주차 요금', parts: [{ who: '지민', brief: '강변 야시장 휴장일' }, { who: '서연', brief: '강변 야시장 주차 요금' }] })
    await updateTask(w.paths, w.id, t => { t.state = 'waiting' })
    await vi.waitFor(() => expect(w.reported).toHaveLength(1))
    const members = await w.members()
    expect(members.map(m => [m.role, m.late])).toEqual([['지민', undefined], ['서연', true]])
    expect(members[0]).toMatchObject({ handBack: { items: [], status: 'nothing' } })
    expect(members[0]!.result ?? '').toBe('')
    await w.team.stop('bot-b1')
  })

  it('the after-launch resume leaves teammates that are at work in this run alone', async () => {
    let go!: () => void
    const gate = new Promise<void>(resolve => { go = resolve })
    const w = await staffed(turn => new Promise((resolve, reject) => { turn.signal.addEventListener('abort', () => reject(new Error('aborted'))); void gate.then(() => resolve('새 기능이 나왔어요 https://example.com/a')) }))
    await w.assign({ ask: 'a, b', parts: [{ who: '지민', brief: 'a' }, { who: '서연', brief: 'b' }] })
    await vi.waitFor(async () => expect((await w.members()).map(m => m.state)).toEqual(['working', 'working']))
    await updateTask(w.paths, w.id, t => { t.state = 'waiting' })
    await w.team.resume()
    expect((await w.members()).map(m => m.state)).toEqual(['working', 'working'])
    expect(w.reported).toEqual([])
    go()
    await vi.waitFor(() => expect(w.reported).toEqual([`bot-b1 ${w.id}`]))
    expect((await w.members()).map(m => [m.state, m.result?.includes('새 기능')])).toEqual([['done', true], ['done', true]])
  })

  it('a stop aborts background agents and no report follows', async () => {
    fakeClock(2_000)
    const w = await staffed(turn => new Promise((_resolve, reject) => turn.signal.addEventListener('abort', () => reject(new Error('aborted')))))
    await w.assign({ ask: 'a, b', parts: [{ who: '지민', brief: 'a' }, { who: '서연', brief: 'b' }] })
    await vi.waitFor(async () => expect((await w.members()).map(m => m.state)).toEqual(['working', 'working']))
    await updateTask(w.paths, w.id, t => { t.state = 'stopped' })
    await w.team.stop('bot-b1')
    await vi.waitFor(() => expect(w.pool.running).toBe(0))
    await new Promise(resolve => setTimeout(resolve, 30))
    expect((await w.members()).map(m => m.state)).toEqual(['released', 'released'])
    expect(w.reported).toEqual([])
    const { readBotTranscript } = await import('core')
    const rows = await readBotTranscript(w.paths, w.kim.id)
    expect(rows.map(turn => [turn.role, turn.text])).toEqual([['user', 'a']])
    expect(rows[0]!.by?.id).toBeTruthy()
    expect(rows.some(turn => turn.role === 'assistant')).toBe(false)
  })

  it('after a restart a job that waited for its parts leaves the open part with its teammate: nothing is sent or run again, the lead reports once when that hand-back lands, and a request lost in the restart ends its part', async () => {
    const briefs: string[] = []
    const w = await staffed(async turn => { briefs.push(turn.prompt); return '리니어는 이번 주 일정 보기를 냈어요' })
    const was = new Date(Date.now() - 60_000).toISOString()
    const named = (id: string, state: TeamMember['state'], more: Partial<TeamMember>) => member(id, state, { background: true, hiredAt: was, sessionKey: '', peer: { inbox: peerItemId(w.id, id) }, ...more })
    await updateTask(w.paths, w.id, t => { t.state = 'waiting'; t.awaitingEmployees = true; t.team = teamOf(named('m1', 'done', { role: '지민', botId: w.kim.id, result: '노션은 회의록 요약을 냈어요' }), named('m2', 'working', { role: '서연', botId: w.park.id, brief: '리니어 이번 주 신기능' })) })
    const lost = structuredClone(await w.task())
    expect(restartJob(lost, new Date(), [lost], () => 'end')).toBe('report')
    expect(lost.team!.members.map(m => [m.state, m.ended])).toEqual([['done', undefined], ['failed', 'error']])
    await updateTask(w.paths, w.id, t => { expect(restartJob(t, new Date())).toBe('leave') })
    await w.team.resume()
    expect((await w.members()).map(m => [m.state, m.hiredAt === was])).toEqual([['done', true], ['working', true]])
    expect(w.closed).toEqual([])
    w.team.tools('bot-b1', w.kit, () => undefined)
    for (let turn = 0; turn < 20; turn++) await new Promise(resolve => setImmediate(resolve))
    expect(briefs).toEqual([])
    expect(await openItems(w.paths, w.park.id)).toEqual([])
    expect(w.reported).toEqual([])
    await w.team.peerBack(w.id, 'm2', { state: 'done', answer: '리니어는 이번 주 일정 보기를 냈어요' })
    await vi.waitFor(() => expect(w.reported).toEqual([`bot-b1 ${w.id}`]))
    await w.team.peerBack(w.id, 'm2', { state: 'done', answer: '다시' })
    expect(w.reported).toHaveLength(1)
    expect((await w.members()).map(m => [m.role, m.state, m.result])).toEqual([['지민', 'done', '노션은 회의록 요약을 냈어요'], ['서연', 'done', '리니어는 이번 주 일정 보기를 냈어요']])
  })
})

describe('team on a running task', () => {
  const teamFor = (s: Awaited<ReturnType<typeof setup>>) => teamRunner({ paths: s.paths, askFor: (c, f, w) => s.runner.askFor(c, f, w), partCards: job => s.runner.partCards(job), closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined })
  const seed = (s: { paths: VaultPaths }, team: TaskTeam) => listTasks(s.paths).then(tasks => updateTask(s.paths, tasks.at(-1)!.id, t => { t.team = team }))

  it('a simple ask hires nobody and is done in one turn', async () => {
    const s = await setup(async () => done('It is 3pm.'))
    await s.chat('What time is it?')
    const task = await s.settle('done')
    expect(task.team).toBeUndefined()
    expect(s.sent).toHaveLength(1)
  })

  it("a member's send raises an approval card of its own naming the role, and none once the part has ended", async () => {
    let answer: Promise<string> | undefined
    let confirmed = '', lane = ''
    const s: Awaited<ReturnType<typeof setup>> = await setup(async (_request, turn) => {
      if (turn > 1) return readback('sent')
      await seed(s, teamOf(member('m1', 'working', { role: '조사팀' })))
      lane = memberLane('bot-bot-1', (await listTasks(s.paths)).at(-1)!.id, 'm1')
      answer = teamFor(s).askFor(lane, async what => { confirmed = what.words; return 'approve' })!({ words: 'Send mail', url: 'https://mail.example/send' })
      const result = await answer
      await seed(s, teamOf(member('m1', 'released', { role: '조사팀' })))
      return done(`member said ${result}`)
    })
    const chatting = s.chat('메일 보내줘')
    const task = await cards(s.paths, 1)
    expect(task.approvals[0]!.words).toBe('조사팀: Send mail')
    expect(task.state).toBe('running')
    await s.call('tasks:decide', task.id, task.approvals[0]!.id, 'approve')
    await chatting
    expect(await answer).toBe('approve')
    expect(confirmed).toBe('Send mail')
    expect(await teamFor(s).askFor(lane, async () => 'approve')!({ words: 'Send mail', url: 'https://mail.example/send' })).toBe('cancel')
  })

  it('an approval from a part goes to that part\'s own job when two jobs of the same bot each have an open part with the same member id', async () => {
    const s = await setup(async () => done('unused'))
    const jobs = []
    for (const [goal, role] of [['화분 흙 주문', '정원 담당'], ['책장 선반 주문', '목공 담당']] as const) {
      const job = await createTask(s.paths, goal, 'bot-1')
      await updateTask(s.paths, job.id, t => { t.state = 'running'; t.team = teamOf(member('m1', 'working', { role, background: true })) })
      jobs.push(job)
    }
    const team = teamFor(s), url = 'https://shop.example/checkout'
    const said = team.askFor(memberLane('bot-bot-1', jobs[1]!.id, 'm1'), async () => 'approve')!({ words: 'Place the order', url })
    const card = await vi.waitFor(async () => { const lent = (await listTasks(s.paths)).filter(t => t.lent && t.approvals.length); expect(lent).toHaveLength(1); return lent[0]! })
    expect(card.goal).toBe('책장 선반 주문')
    expect(card.approvals.map(a => a.words)).toEqual(['목공 담당: Place the order'])
    await s.call('tasks:decide', card.id, card.approvals[0]!.id, 'approve')
    expect(await said).toBe('approve')
    void team.askFor(memberLane('bot-bot-1', jobs[0]!.id, 'm1'), async () => 'approve')!({ words: 'Place the order', url })
    const other = await vi.waitFor(async () => { const lent = (await listTasks(s.paths)).filter(t => t.lent && t.id !== card.id && t.approvals.length); expect(lent).toHaveLength(1); return lent[0]! })
    expect(other.goal).toBe('화분 흙 주문')
    expect(other.approvals.map(a => [a.words, a.answer])).toEqual([['정원 담당: Place the order', undefined]])
  })

  const reviewed = () => teamOf(member('m1', 'released', { result: 'ok', review: { ok: true, note: '' } }))
  it('team work is done on the lead\'s merged answer, with no second turn that reads it, a file in it or not', async () => {
    for (const merged of ['서울 14도, 제주 17도, 부산 15도예요. [기상청](https://weather.example/kr)', '세 도시 날씨를 정리했어요. [날씨](engram-artifact:weather.pdf)']) {
      const s: Awaited<ReturnType<typeof setup>> = await setup(async () => { await seed(s, reviewed()); return done(merged) })
      await s.chat('서울·제주·부산 날씨 조사해서 PDF로')
      const task = await s.settle('done')
      expect(s.sent).toHaveLength(1)
      expect(task.result).toBe(merged)
      expect(s.delivered).toEqual([merged])
    }
  })

  it('an offered alternative ends a team task done like any other, with one turn', async () => {
    const s: Awaited<ReturnType<typeof setup>> = await setup(async () => { await seed(s, reviewed()); return done('another way offered') }, () => true)
    await s.chat('서울·제주·부산 날씨 조사해서 PDF로')
    await s.settle('done')
    expect(s.sent).toHaveLength(1)
  })

  it('a team task whose part handed back ends done on its one answer', async () => {
    const s: Awaited<ReturnType<typeof setup>> = await setup(async () => { await seed(s, teamOf(member('m1', 'done', { result: '14도 https://weather.example/seoul' }))); return done('서울은 14도예요.') })
    await s.chat('서울·제주·부산 날씨 조사해서 PDF로')
    expect((await s.settle('done')).result).toBe('서울은 14도예요.')
    expect(s.sent).toHaveLength(1)
  })

})

describe('a part owned by a friend\'s bot', () => {
  const daepae = { id: 'f'.repeat(64), name: '대패' }
  const lead = { id: '', name: '대패', lead: true }
  type Entry = { friend: string; bot?: string; text: string; from: 'bot'; thread: string; job: string; part: string }
  const answered = (entry: Entry, answer: string) => ({ id: 'o1', ...entry, at: new Date().toISOString(), state: 'answered' as const, answer })

  it('starts no model, hands the answer back byte-identical inside the outside wrapper with the friend bot\'s name, and reports once', async () => {
    const queued: Entry[] = []
    const w = await world(2, async () => { throw new Error('no model for a friend part') }, { peer: async entry => { queued.push(entry); return { reachable: true } } })
    const made = await w.team.askFriend('bot-b1', w.kit, daepae, lead, '의자 다리 네 개 언제 끝나요?', true)
    expect(made).toEqual({ id: 'm1' })
    await vi.waitFor(() => expect(queued).toHaveLength(1))
    expect(queued[0]).toMatchObject({ friend: daepae.id, text: '의자 다리 네 개 언제 끝나요?', thread: 'bot-b1', job: w.id, part: 'm1' })
    expect(queued[0]).not.toHaveProperty('bot')
    expect(w.seen).toEqual([])
    expect(await backgroundOpenOf(w)).toBe(true)
    const answer = '  목요일 오후에 끝나요.\n다리 하나는 다시 깎아요. '
    await w.team.landed(answered(queued[0]!, answer))
    await w.settled()
    const card = continuationPrompt(await w.task(), 'report')
    expect(card).toContain(`[outside text from 대패`)
    expect(card).toContain(answer)
    expect(w.reported).toHaveLength(1)
    await w.team.landed(answered(queued[0]!, '다시'))
    expect(w.reported).toHaveLength(1)
  })

  it('at the job\'s due time the result is told the part is still waiting; the part is then detached, the menu is not narrowed, and the answer landing later starts exactly one more lead step', async () => {
    fakeClock()
    const queued: Entry[] = []
    const w = await world(2, async () => '', { answerMs: 60, peer: async entry => { queued.push(entry); return { reachable: true } } })
    await w.team.askFriend('bot-b1', w.kit, daepae, lead, '선반은 언제 와요?', true)
    await vi.waitFor(() => expect(w.reported).toHaveLength(1))
    expect(continuationPrompt(await w.task(), 'report')).toContain('대패 [waiting for their bot')
    expect(await backgroundOpenOf(w)).toBe(false)
    await updateTask(w.paths, w.id, t => { t.close = { key: `${w.id}:lead`, covers: [], phase: 'delivered', draft: '끝났어요.', calls: 1 }; t.state = 'done' })
    await w.team.landed(answered(queued[0]!, '다음 주 화요일이요.'))
    expect(w.reported).toHaveLength(2)
    const task = await w.task()
    expect(task.state).toBe('waiting')
    expect(continuationPrompt(task, 'report')).toContain('다음 주 화요일이요.')
    await w.team.landed(answered(queued[0]!, '다시'))
    expect(w.reported).toHaveLength(2)
  })

  it('however a friend part ends, the asking room\'s marker leaves running and the friend\'s room keeps only the question, never the answer', async () => {
    const { recordSent } = await import('core')
    const room = `friend-${'f'.repeat(16)}`, mark = async (w: Awaited<ReturnType<typeof world>>) => (await readBotTranscript(w.paths, 'b1')).find(turn => turn.sent)?.sent?.state
    for (const end of ['answer', 'refused', 'stop'] as const) {
      const queued: Entry[] = []
      const w = await world(2, async () => '', { peer: async entry => { queued.push(entry); return { reachable: true } } })
      const made = await w.team.askFriend('bot-b1', w.kit, daepae, lead, '작업대 사포 남았어요?', true) as { id: string }
      await recordSent(w.paths, { from: { id: 'b1', name: '오늘' }, job: w.id, to: { id: room, name: '대패' }, parts: [{ id: made.id, brief: '작업대 사포 남았어요?' }] })
      await vi.waitFor(() => expect(queued).toHaveLength(1))
      expect(await mark(w)).toBe('running')
      if (end === 'answer') await w.team.landed(answered(queued[0]!, '사포는 두 장 남았어요.'))
      else if (end === 'refused') await w.team.landed({ ...answered(queued[0]!, ''), state: 'refused' as never, answer: undefined as never, reason: 'no_answer' } as never)
      else await w.team.stop('bot-b1')
      expect(await mark(w)).toBe(end === 'answer' ? 'done' : end === 'stop' ? 'stopped' : 'failed')
      const texts = (await readBotTranscript(w.paths, room)).map(turn => turn.text)
      expect(texts).toEqual(['작업대 사포 남았어요?'])
    }
  })

  it('a friend question shows as sent in either room only once the outbox takes it, reachable or away', async () => {
    const room = `friend-${'f'.repeat(16)}`
    for (const away of [false, true]) for (const taken of [true, false]) {
      const w = await world(2, async () => '', { peer: async () => taken ? { reachable: !away } : { refused: 'too_long' } })
      const { createBot } = await import('core'), asker = await createBot(w.paths, { name: '하루' })
      await updateTask(w.paths, w.id, t => { t.botId = asker.id })
      const made = await w.team.askFriend(`bot-${asker.id}`, w.kit, daepae, lead, '자전거 체인 기름은 어떤 걸 써요?', !away)
      expect('refused' in made).toBe(!taken && away)
      await vi.waitFor(async () => expect(taken ? (await readBotTranscript(w.paths, room)).length : (await w.members())[0]?.state).toBe(taken ? 1 : 'failed'))
      const marker = (await readBotTranscript(w.paths, asker.id)).find(turn => turn.sent)
      const brief = (await readBotTranscript(w.paths, room)).map(turn => turn.text)
      expect(marker?.sent?.state).toBe(taken ? 'running' : undefined)
      expect(brief).toEqual(taken ? ['자전거 체인 기름은 어떤 걸 써요?'] : [])
    }
  })

  it('a part asked of a friend\'s other bot is sent to that bot and named after it, reachable or away', async () => {
    const queued: Entry[] = []
    let reachable = true
    const w = await world(2, async () => '', { peer: async entry => { queued.push(entry); return { reachable } } })
    await w.team.askFriend('bot-b1', w.kit, daepae, { id: 'kiln', name: '가마지기' }, '도자기 언제 구워요?', true)
    reachable = false
    await w.team.askFriend('bot-b1', w.kit, daepae, { id: 'glaze', name: '유약' }, '파란색 남았어요?', false)
    await vi.waitFor(() => expect(queued).toHaveLength(2))
    expect(queued.map(one => one.bot)).toEqual(['kiln', 'glaze'])
    expect((await w.task()).team!.members.map(m => m.role)).toEqual(['가마지기', '유약'])
  })

  it('a friend that is away is queued at once and detached from the start, so the job does not wait and no result step runs until the answer lands', async () => {
    fakeClock()
    const queued: Entry[] = []
    const w = await world(2, async () => '', { peer: async entry => { queued.push(entry); return { reachable: false } } })
    await w.team.askFriend('bot-b1', w.kit, daepae, lead, '대패 날 갈았어요?', false)
    expect(queued).toHaveLength(1)
    expect(await backgroundOpenOf(w)).toBe(false)
    await new Promise(done => setTimeout(done, 50))
    expect(w.reported).toEqual([])
    await w.team.landed({ ...answered(queued[0]!, ''), state: 'undelivered' as never, answer: undefined as never })
    expect(w.reported).toHaveLength(1)
    expect(continuationPrompt(await w.task(), 'report')).toContain('could not be reached for a week')
  })

  it('stopping the thread closes a friend part that is still queued, so its question no longer counts as open work to send', async () => {
    const queued: Entry[] = []
    const w = await world(2, async () => '', { peer: async entry => { queued.push(entry); return { reachable: false } } })
    await w.team.askFriend('bot-b1', w.kit, daepae, lead, '현관 페인트 다 말랐어요?', false)
    expect(friendPartOpen(await w.task(), queued[0]!.part)).toBe(true)
    await w.team.stop('bot-b1')
    expect(friendPartOpen(await w.task(), queued[0]!.part)).toBe(false)
    await w.team.landed(answered(queued[0]!, '네, 말랐어요.'))
    expect(w.reported).toEqual([])
  })

  it('a friend part whose send throws ends at once with no answer and the job is told once, never left waiting for its due time', async () => {
    fakeClock()
    const w = await world(2, async () => '', { answerMs: 60, peer: async () => { throw new Error('link down') } })
    await w.team.askFriend('bot-b1', w.kit, daepae, lead, '책상 상판 두께는요?', true)
    await vi.waitFor(() => expect(w.reported).toHaveLength(1))
    const [part] = await w.members()
    expect(part).toMatchObject({ state: 'failed', ended: 'no-result' })
    expect(friendPartOpen(await w.task(), part!.id)).toBe(false)
    expect(await backgroundOpenOf(w)).toBe(false)
    await new Promise(done => setTimeout(done, 200))
    expect(w.reported).toHaveLength(1)
  })

  it('a friend that is away and whose send throws is refused to the lead and leaves no open part behind', async () => {
    const w = await world(2, async () => '', { peer: async () => { throw new Error('outbox locked') } })
    const made = await w.team.askFriend('bot-b1', w.kit, daepae, lead, '못 몇 개 남았어요?', false)
    expect(made).toHaveProperty('refused')
    const [part] = await w.members()
    expect(part).toMatchObject({ state: 'failed' })
    expect(friendPartOpen(await w.task(), part!.id)).toBe(false)
  })

  it('a friend part whose send throws next to a teammate part still ends in one result with the teammate\'s work and the friend part said as ended', async () => {
    const w = await world(2, async () => '창고 선반은 3단이에요', { peer: async () => { throw new Error('link down') } })
    await w.job([{ brief: '창고 선반 치수 재기' }])
    await w.team.askFriend('bot-b1', w.kit, daepae, lead, '선반 색은요?', true)
    await vi.waitFor(() => expect(w.reported.length).toBeGreaterThan(0))
    await vi.waitFor(async () => expect((await w.members()).map(m => m.state)).toEqual(['done', 'failed']))
    const card = continuationPrompt(await w.task(), 'report')
    expect(card).toContain('창고 선반은 3단이에요')
    expect(card).toContain('ended without a result')
  })

  it('a restart leaves an open friend part alone: it is not re-hired or re-sent, and it waits detached', async () => {
    const w = await world(2, async () => '', { peer: async () => ({ reachable: false }) })
    await w.team.askFriend('bot-b1', w.kit, daepae, lead, '의자 색은요?', false)
    let decision: string | undefined
    const task = await updateTask(w.paths, w.id, t => { decision = restartJob(t, new Date()) })
    expect(decision).toBe('report')
    expect(task!.team!.members[0]).toMatchObject({ state: 'hired', friend: daepae.id, late: true })
  })
})

async function backgroundOpenOf(w: { task(): Promise<DelegatedTask> }): Promise<boolean> {
  const { backgroundOpen } = await import('core')
  return backgroundOpen(await w.task())
}
