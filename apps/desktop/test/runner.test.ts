import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { continuationPrompt, createTask, HANDED_BACK, handedFrom, handoffBrief, HELPER_PERSONA, listTasks, localDay, LOOKUP_TOOLS, memberPersona, updateTask, type AgentTool, type Engine, type NativeTools, type TeamMember, type ToolSessionJob } from 'core'
import { answer, openWorld, worldTools } from '../src/main/answer.js'
import { inputBeforeReport, loadCases, runtimeInputs, summaryTable, type CaseRun, type EvalCase } from '../src/main/runner.js'
import { runCases } from './helpers/run-cases.js'
import { STOP_WORDS } from '../src/main/locale/stop-words.js'
import { backLine } from '../src/main/locale/back-line.js'
import { teamRunner } from './peer-room.js'
import { voiceFaults } from '../scripts/reply-checks.mts'
import { logCallInputs } from '../src/main/session-diagnostics.js'
import { unwrapped } from '../../../packages/core/test/outside-text.js'
import { fakeClockEach } from './helpers/fake-clock.js'
import { ownWork } from './helpers/own-work.js'

const scratch: string[] = []
const resultRows = (reports: CaseRun['reports']) => reports.map(report => ({ role: 'assistant' as const, text: report.text, result: true }))
const temp = async () => { const root = join(process.cwd(), 'tmp'); await mkdir(root, { recursive: true }); const dir = await mkdtemp(join(root, 'runner-test-')); scratch.push(dir); return dir }
afterEach(async () => { await Promise.all(scratch.splice(0).map(dir => rm(dir, { recursive: true, force: true }))) })

type Script = (job: ToolSessionJob, call: (name: string, args: Record<string, unknown>) => Promise<unknown>) => Promise<string>
const fakeEngine = (script: Script): Engine => ({
  id: 'mock',
  desktopToolIsolation: true,
  detect: async () => ({ installed: true, loggedIn: true }),
  run: async function* () { yield { type: 'result', text: '' } },
  runTools: async (job: ToolSessionJob) => ({ answer: await script(job, (name, args) => job.tools.find(tool => tool.name === name)!.run(args)) }),
}) as unknown as Engine
const handsBack = async (call: Parameters<Script>[1], text: string, source: string): Promise<string> => { await call('hand_back', { items: [{ text, sources: [source] }], status: 'done' }); return '' }

describe('case loading', () => {
  it('reads every case from a case file, or only the ones named, and refuses a name that is not there', async () => {
    const dir = await temp()
    const file = join(dir, 'orchard-cases.mjs')
    await writeFile(file, "export const CASES = [{ id: 'pear-count', ask: () => 'x', grade: () => ({}) }, { id: 'plum-price', ask: () => 'y', grade: () => ({}) }]\n")
    expect((await loadCases(file)).map(one => one.id)).toEqual(['pear-count', 'plum-price'])
    expect((await loadCases(file, ['plum-price'])).map(one => one.id)).toEqual(['plum-price'])
    await expect(loadCases(file, ['fig-harvest'])).rejects.toThrow('fig-harvest')
  })

  it('reads the quick eval case file the app already grades with', async () => {
    const cases = await loadCases(join(__dirname, '../scripts/eval-quick-cases.mts'))
    expect(cases.length).toBeGreaterThan(1)
    for (const one of cases) expect(typeof one.grade).toBe('function')
  })

  it('keeps the earlier cases in the job reach set', async () => {
    const earlier = await loadCases(join(__dirname, '../scripts/step2-cases.mts'))
    const reached = await loadCases(join(__dirname, '../scripts/step3-cases.mts'))
    expect(reached.slice(0, earlier.length).map(one => one.id)).toEqual(earlier.map(one => one.id))
    expect(reached.map(one => one.id)).toContain('mid-replace')
  })
})

describe('a lead step while its teammates are at work', () => {
  it('only a step that waits for working teammates is narrowed to the tools that change the job; a hidden step carrying the lead\'s own approved, answered or unfinished action keeps the whole chat menu with build', async () => {
    const seen: { tools: string[]; native: boolean }[] = []
    const engine = fakeEngine(async job => {
      seen.push({ tools: job.tools.map(tool => tool.name).sort(), native: !!job.native })
      return job.tools.some(tool => tool.name === 'open_page') ? '| 빵집 | 여는 시간 |\n|---|---|\n| 밀밭 | 6:30 |' : '계속 알아보는 중이에요.'
    })
    const world = await openWorld(await temp(), engine)
    const tools = ['open_page', 'search_web', 'search_chats', 'assign', 'steer', 'stop', 'send_message'].map((name): AgentTool => ({ name, description: name, argsSchema: { type: 'object' }, acts: name === 'send_message', run: async () => '' }))
    const native = { cwd: world.paths.workspace } as NativeTools
    const { build } = await ownWork(world, '새벽에 여는 빵집 두 곳 알아보고 그동안 단골집 사장님께 문자 보내줘', tools)
    tools.push(build)
    const task = await createTask(world.paths, '새벽에 여는 빵집 두 곳 알아보고 그동안 단골집 사장님께 문자 보내줘', world.botId)
    const mate = (role: string, state: TeamMember['state']): TeamMember => ({ id: role, parentId: null, depth: 1, role, brief: '새벽 빵집 조사', background: true, state, sessionKey: `team-${role}`, hiredAt: new Date().toISOString() })
    const setTeam = (one: TeamMember['state']) => updateTask(world.paths, task.id, t => { t.state = 'running'; t.team = { members: [mate('지민', one), mate('서연', 'done')], hires: 2, maxHires: 6, maxDepth: 2, big: false } })
    const current = async () => (await listTasks(world.paths)).find(one => one.id === task.id)!
    await setTeam('working')
    await answer(world, continuationPrompt(await current(), 'restart'), { internal: true, waits: true, tools, native })
    for (const reason of ['approved', 'answer', 'limit'] as const) await answer(world, continuationPrompt(await current(), reason), { internal: true, tools, native })
    await answer(world, '빵은 몇 시에 다 구워져?', { tools, native })
    await setTeam('done')
    await answer(world, continuationPrompt(await current(), 'report'), { internal: true, waits: true, tools, native })
    expect(seen).toHaveLength(6)
    expect(seen[0]).toEqual({ tools: ['steer', 'stop'], native: false })
    for (const whole of seen.slice(1)) expect(whole).toEqual({ tools: ['assign', 'build', 'collect_results', 'open_page', 'search_chats', 'search_web', 'steer', 'stop'], native: false })
    expect(world.history.filter(one => one.result)).toEqual([])
  })
})

describe('a step the app starts by itself while its job runs', () => {
  it('cannot change the job until the person says something in it: a change asked before that is refused as a fact, one asked after the person\'s words runs', async () => {
    const replies: string[] = []
    const engine = fakeEngine(async (_job, call) => {
      for (let i = 0; i < 2; i++) replies.push(String(await call('steer', { ask: '금값 흐름', add: [{ who: '하늘', brief: '금값 흐름' }] })))
      return '하늘이 계속 보고 있어요.'
    })
    const world = await openWorld(await temp(), engine)
    const changes: Record<string, unknown>[] = []
    const tools = ['steer', 'stop'].map((name): AgentTool => ({ name, description: name, argsSchema: { type: 'object' }, acts: false, run: async args => { changes.push(args); return JSON.stringify({ started: [{ who: '하늘' }] }) } }))
    const task = await createTask(world.paths, '하늘이 금값 흐름을 살펴보게 맡겨줘', world.botId)
    await updateTask(world.paths, task.id, t => { t.state = 'running'; t.team = { members: [{ id: 'm1', parentId: null, depth: 1, role: '하늘', brief: '금값 흐름', background: true, state: 'working', sessionKey: 'team-m1', hiredAt: new Date().toISOString() }], hires: 1, maxHires: 6, maxDepth: 2, big: false } })
    const said = ['은값도 같이 봐줘']
    await answer(world, continuationPrompt((await listTasks(world.paths))[0]!, 'restart'), { internal: true, waits: true, tools, takeSteer: () => said.splice(0) })
    expect(replies[0]).toContain('"changed":false')
    expect(changes).toHaveLength(1)
    expect(replies[1]).toContain('started')
  })
})

describe('reply checks on every case', () => {
  const FILES = ['eval-quick-cases.mts', 'step2-cases.mts', 'step3-cases.mts', 'voice-fresh-cases.mts']
  const quiet: CaseRun = { answers: ['정리해 뒀어요.'], site: { visits: [], posts: [] }, tasks: [], steps: [], files: [], trace: { message: '정리해줘', steps: [], final: { text: '정리해 뒀어요.', ms: 1_000 }, end: 'done' }, turns: [], thread: [{ role: 'user', text: '정리해줘' }, { role: 'assistant', text: '정리해 뒀어요.' }], members: [], reports: [], roster: [], links: [], inputReady: true, doneMs: 1_000 }

  it('every case of every case file carries voice and no-banner', async () => {
    for (const file of FILES) for (const one of await loadCases(join(__dirname, '../scripts', file))) expect(Object.keys(one.grade(quiet)), `${file} ${one.id}`).toEqual(expect.arrayContaining(['voice', 'no-banner']))
  })

  it('every case of the quick, step2 and step3 files carries input-size, and a session reported over its ceiling fails it', async () => {
    for (const file of FILES.slice(0, 3)) for (const one of await loadCases(join(__dirname, '../scripts', file))) expect(Object.keys(one.grade(quiet)), `${file} ${one.id}`).toContain('input-size')
    const [one] = await loadCases(join(__dirname, '../scripts', 'step3-cases.mts'))
    logCallInputs('codex', { sessionKey: 'over', inputCeiling: 180_000 } as ToolSessionJob, 180_001)
    expect(one!.grade(quiet)['input-size']).toBe(false)
    logCallInputs('claude', { sessionKey: 'at', inputCeiling: 180_000 } as ToolSessionJob, 180_000)
    expect(one!.grade(quiet)['input-size']).toBe(true)
  })

  it('a case that one case file takes from another is graded for voice once, not once per file it passes through', async () => {
    const reads = async (file: string) => {
      const rows: [string, number][] = []
      for (const one of await loadCases(join(__dirname, '../scripts', file))) {
        let count = 0
        const watched = new Proxy({ ...quiet }, { get: (target, key) => { if (key === 'members') count++; return target[key as keyof CaseRun] } })
        one.grade(watched)
        rows.push([one.id, count])
      }
      return rows
    }
    for (const file of ['eval-quick-cases.mts', 'step2-cases.mts', 'voice-fresh-cases.mts']) expect((await reads(file)).filter(([, count]) => count > 1), file).toEqual([])
    const taken = new Set((await loadCases(join(__dirname, '../scripts/step2-cases.mts'))).map(one => one.id))
    expect((await reads('step3-cases.mts')).filter(([id, count]) => taken.has(id) && count > 1)).toEqual([])
  })

  it('the fresh file has eight kinds in three wordings, and none of its words is in any other tracked file or the harness', async () => {
    const fresh = await loadCases(join(__dirname, '../scripts/voice-fresh-cases.mts'))
    expect(fresh).toHaveLength(24)
    expect(new Set(fresh.map(one => one.id.replace(/-\d$/, ''))).size).toBe(8)
    const url = 'http://127.0.0.1:1/'
    const said = fresh.flatMap(one => [one.ask(url), ...(one.before ?? []), ...(one.second ? [one.second.text] : [])]).flatMap(text => text.split(url).map(piece => piece.replace(/^[a-z-]+/, '').trim())).filter(piece => piece.length >= 6)
    expect(said.length).toBeGreaterThanOrEqual(24)
    const repo = resolve(__dirname, '../../..'), outside = resolve(repo, '../../..')
    const harness = existsSync(outside) ? readdirSync(outside).map(name => join(outside, name)).find(dir => existsSync(join(dir, 'harness', 'scenarios.mjs'))) : undefined
    const others = execFileSync('git', ['ls-files'], { cwd: repo, encoding: 'utf8' }).split('\n').filter(path => path && !path.endsWith('voice-fresh-cases.mts') && /\.(?:ts|tsx|mts|mjs|js|json|md|txt|csv)$/.test(path)).map(path => resolve(repo, path))
    if (harness) others.push(...['BAR.md', 'TEAM.md', 'harness/scenarios.mjs', 'harness/scenarios-h.mjs'].map(name => join(harness, name)).filter(path => existsSync(path)))
    const text = others.map(path => readFileSync(path, 'utf8')).join('\n')
    expect(said.filter(piece => text.includes(piece))).toEqual([])
  })
})

describe('one world per case', () => {
  it('keeps what one case schedules out of another case running at the same time', async () => {
    const engine = fakeEngine(async (job, call) => {
      const what = job.prompt.includes('사과') ? '사과 따기' : '배 따기'
      await call('schedule', { action: 'add', what, time: '07:30', days: [1] })
      return `${what} 잡았어요.`
    })
    const graded: string[][] = []
    const crop = (id: string, ask: string): EvalCase => ({ id, ask: () => ask, grade: run => { graded.push(run.tasks.map(task => (task as { goal: string }).goal)); return { one: run.tasks.length === 1 } } })
    const out = await temp()
    const rows = await runCases([crop('apple', '매주 월요일 사과 따기 잡아줘'), crop('pear', '매주 월요일 배 따기 잡아줘')], engine, { out, workers: 2, deadlineMs: 10_000 })
    expect(rows.map(row => [row.id, row.pass])).toEqual([['apple', true], ['pear', true]])
    expect(graded.sort()).toEqual([['배 따기'], ['사과 따기']])
    expect((await readdir(out)).sort()).toEqual(['apple.json', 'pear.json', 'summary.md'])
  })

  it('gives two worlds their own vault and bot', async () => {
    const engine = fakeEngine(async () => '')
    const [a, b] = [await openWorld(await temp(), engine), await openWorld(await temp(), engine)]
    expect(a.paths.root).not.toBe(b.paths.root)
    expect(existsSync(a.paths.workspace)).toBe(true)
    expect(worldTools(a, '안녕').some(tool => tool.name === 'schedule')).toBe(true)
  })

  it('seeds each roster independently and reaches the app team tool menu', async () => {
    const seen: Record<string, string[]> = {}
    const engine = fakeEngine(async (job, call) => {
      const lead = job.tools.some(tool => tool.name === 'assign')
      if (lead && !job.prompt.includes(HANDED_BACK.slice(0, 50))) {
        seen[job.prompt.includes('오렌지') ? 'orange' : 'lime'] = job.tools.map(tool => tool.name)
        if (job.prompt.includes('오렌지')) await call('assign', { ask: '오렌지 봐줘', parts: [{ who: '지민', brief: '오렌지 출하 확인', make: true }] })
      }
      return '봤어요.'
    })
    const caseOf = (id: string, name: string, ask: string): EvalCase => ({ id, team: [{ name, role: '조사 담당' }], ask: () => ask, grade: run => ({ isolated: run.roster.length === 1 && run.roster[0] === name, jobIsolated: run.members.length === (id === 'orange' ? 1 : 0) }) })
    const rows = await runCases([caseOf('orange', '지민', '오렌지 봐줘'), caseOf('lime', '서연', '라임 봐줘')], engine, { out: await temp(), workers: 2, deadlineMs: 10_000, team: teamRunner })
    expect(rows.every(row => row.pass)).toBe(true)
    expect(seen['orange']).toContain('assign')
    expect(seen['lime']).toContain('assign')
  })
})

describe('the trace of one case', () => {
  it('records the first line shown, each step, the final text and how it ended', async () => {
    const engine = fakeEngine(async (job, call) => {
      await new Promise(done => setTimeout(done, 30))
      job.onToken?.('지금 과수원 장부 ')
      job.onToken?.('열어볼게요.\n')
      await call('open_page', { url: 'http://127.0.0.1:9/' }).catch(() => undefined)
      return '배는 40상자예요.'
    })
    const out = await temp()
    const [row] = await runCases([{ id: 'ledger', ask: () => '배 몇 상자야?', grade: run => ({ said: run.answers[0]!.includes('40상자') }) }], engine, { out, workers: 1, deadlineMs: 10_000 })
    const trace = JSON.parse(await readFile(join(out, 'ledger.json'), 'utf8'))
    expect(trace.first.text).toBe('지금 과수원 장부 열어볼게요.')
    expect(trace.first.ms).toBeGreaterThanOrEqual(0)
    expect(trace.steps.map((step: { line: string }) => step.line.split(':')[0])).toContain('open_page')
    expect(trace.final.text).toBe('배는 40상자예요.')
    expect(trace.final.ms).toBeGreaterThanOrEqual(trace.first.ms)
    expect(trace.end).toBe('done')
    expect(row).toMatchObject({ id: 'ledger', pass: true, end: 'done' })
    expect(await readFile(join(out, 'summary.md'), 'utf8')).toContain('| ledger | PASS |')
  })

  it('ends as stop when the case runs past its time', async () => {
    const engine = fakeEngine(job => new Promise((_, reject) => job.signal!.addEventListener('abort', () => reject(new Error('stopped')))))
    const out = await temp()
    const [row] = await runCases([{ id: 'slow-harvest', ask: () => '천천히 세어줘', grade: () => ({}) }], engine, { out, workers: 1, deadlineMs: 50 })
    expect(row).toMatchObject({ end: 'stop', pass: false })
    expect(JSON.parse(await readFile(join(out, 'slow-harvest.json'), 'utf8')).end).toBe('stop')
  })

  it('carries earlier turns of the same world into the next answer', async () => {
    const heard: string[] = []
    const world = await openWorld(await temp(), fakeEngine(async job => { heard.push(job.opening ?? ''); return heard.length === 1 ? '복숭아는 12개예요.' : '자두는 5개예요.' }))
    await answer(world, '복숭아 몇 개 남았어?')
    await answer(world, '자두는?')
    expect(heard[1]).toContain('복숭아는 12개예요.')
    expect(world.history.map(turn => turn.text)).toEqual(['복숭아 몇 개 남았어?', '복숭아는 12개예요.', '자두는?', '자두는 5개예요.'])
  })

  it('records a first line shown apart from its reply without putting it in what the next step reads', async () => {
    const heard: string[] = []
    const engine = fakeEngine(async job => { heard.push(job.opening ?? ''); job.onToken?.('심는 때 찾아볼게요.'); job.onReset?.(); return heard.length === 1 ? '감자는 3월에 심어요.' : '고구마는 5월이에요.' })
    const world = await openWorld(await temp(), engine)
    await answer(world, '감자 언제 심어?')
    await answer(world, '고구마는?')
    expect(world.history.map(turn => turn.text)).toEqual(['감자 언제 심어?', '심는 때 찾아볼게요.', '감자는 3월에 심어요.', '고구마는?', '심는 때 찾아볼게요.', '고구마는 5월이에요.'])
    expect(heard[1]).toContain('감자는 3월에 심어요.')
    expect(heard[1]).not.toContain('심는 때 찾아볼게요.')
  })
})

describe('jobs reached through the answer path', () => {
  fakeClockEach()
  it('orders two replies by visible text even when the report was notified first', () => {
    const reportNotifiedAt = 300
    const reportVisibleAt = 500
    expect(reportNotifiedAt).toBeLessThan(340)
    expect(inputBeforeReport(340, reportVisibleAt, true)).toBe(true)
    expect(inputBeforeReport(520, reportVisibleAt, true)).toBe(false)
    expect(inputBeforeReport(340, reportVisibleAt, false)).toBe(false)
  })
  it('measures first text and a later message on a controlled clock', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-12-05T09:00:00Z'))
      const engine = fakeEngine(async job => { job.onToken?.('바로 확인할게요.\n'); return job.prompt.includes('몇 달') ? '12개월이에요.' : '찾는 중이에요.' })
      const [row] = await runCases([{ id: 'month-followup', ask: () => '배꽃 피는 달 알아봐줘', second: { afterMs: 120, text: '1년은 몇 달이야?' }, grade: run => ({ second: /12개월/.test(run.answers[1] ?? '') }) }], engine, { out: await temp(), workers: 1, deadlineMs: 10_000 })
      expect(row.pass).toBe(true)
      expect(row.firstMs).toBeLessThan(120)
      expect(row.finalMs).toBeGreaterThanOrEqual(120)
    } finally { vi.useRealTimers() }
  })

  it('records a timed second message and keeps its reply in the same room', async () => {
    let heard = ''
    const engine = fakeEngine(async job => {
      if (job.prompt.includes('몇 주')) { heard = job.opening ?? ''; return '52주예요.' }
      await new Promise(resolve => setTimeout(resolve, 40))
      return '배 수확은 다음 달이에요.'
    })
    const out = await temp()
    const [row] = await runCases([{ id: 'pear-followup', ask: () => '배 수확일 찾아줘', second: { afterMs: 20, text: '1년은 몇 주야?' }, grade: run => ({ second: run.turns[0]?.message === '1년은 몇 주야?' && /52주/.test(run.answers[1] ?? ''), sameRoom: run.trace.message === '배 수확일 찾아줘' }) }], engine, { out, workers: 1, deadlineMs: 10_000 })
    const saved = JSON.parse(await readFile(join(out, 'pear-followup.json'), 'utf8'))
    expect(row.pass).toBe(true)
    expect(saved.turns[0].final.text).toBe('52주예요.')
    expect(heard).toContain('배 수확일 찾아줘')
  })

  it('a second message sent after the hand-off ended or after a command started in the own part is a turn of its own, answered while the part works, and the part\'s result still comes back', async () => {
    const engine = { ...fakeEngine(async job => {
      if (job.prompt.includes('앵두')) { job.onToken?.('앵두는 유월에 익어요.'); return '앵두는 유월에 익어요.' }
      if (job.prompt.includes(HANDED_BACK)) return '감은 시월 둘째 주에 따요.'
      const build = job.tools.find(tool => tool.name === 'build')
      if (build) { job.onToken?.('감 따는 날 계산할게요.'); await build.run({ what: '감 따는 날 계산' }).catch(() => undefined); return '' }
      job.native?.onCall?.('Bash', { command: 'sh family.sh' })
      await new Promise(resolve => setTimeout(resolve, 300))
      return '감은 시월 둘째 주에 따요.'
    }), id: 'claude' } as Engine
    const out = await temp()
    const plum = '앵두 익는 달도 알려줘'
    const timed = (id: string, from: 'end' | 'command'): EvalCase => ({ id, ask: () => '감 따는 날 찾아줘', second: { afterMs: 50, text: plum, from }, grade: run => ({ ownTurn: run.turns.some(turn => turn.message === plum && /유월/.test(turn.final.text)), result: run.reports.some(report => /시월/.test(report.text)) }) })
    const rows = await runCases([timed('end-timed', 'end'), timed('command-timed', 'command')], engine, { out, workers: 1, deadlineMs: 8_000, team: teamRunner })
    expect(rows.map(row => row.checks)).toEqual([{ ownTurn: true, result: true }, { ownTurn: true, result: true }])
  })

  it('counts the lead\'s own line back to a message sent mid-answer as that turn\'s first visible text and as one of its bubbles', async () => {
    const extra = '돌계단 수도 같이 세어줘'
    const engine = fakeEngine(async job => {
      let cut = (): void => {}
      const taken = new Promise<void>(go => { cut = go })
      job.onSteerable?.(async () => { cut(); return true })
      job.onResponseStart?.()
      job.onToken?.('우물부터 볼게요. 깊이는 ')
      await taken
      job.onResponseStart?.()
      job.onToken?.('돌계단도 셀게요.')
      job.onReset?.('open_page')
      await new Promise(resolve => setTimeout(resolve, 400))
      job.onToken?.('우물은 12미터, 돌계단은 30개예요.')
      return '우물은 12미터, 돌계단은 30개예요.'
    })
    const [row] = await runCases([{ id: 'well-steps', ask: () => '마을 우물 깊이 알아봐줘', second: { afterMs: 20, text: extra, from: 'token' }, grade: run => ({ ack: run.turns[0]?.message === extra && run.turns[0].first?.text === '돌계단도 셀게요.' && run.turns[0].first.ms < 300, bubbles: run.bubbles === 2 }) }], engine, { out: await temp(), workers: 1, deadlineMs: 8_000 })
    expect(row!.checks).toEqual({ ack: true, bubbles: true })
  })

  it('counts a mid-answer bubble only when a tool step follows text the person sees, as the thread does', async () => {
    const extra = '물탱크 용량도 같이 봐줘'
    const engine = fakeEngine(async job => {
      let cut = (): void => {}
      const taken = new Promise<void>(go => { cut = go })
      job.onSteerable?.(async () => { cut(); return true })
      job.onResponseStart?.()
      job.onToken?.('옥상부터 볼게요. 높이는 ')
      await taken
      await new Promise(resolve => setTimeout(resolve, 400))
      job.onResponseStart?.()
      job.onToken?.('물탱크도 확인할게요.')
      job.onReset?.('open_page')
      job.onReset?.('open_page')
      job.onReset?.('read_pages')
      job.onToken?.('옥상은 15미터, 물탱크는 2톤이에요.')
      return '옥상은 15미터, 물탱크는 2톤이에요.'
    })
    const [row] = await runCases([{ id: 'roof-tank', ask: () => '옥상 높이 알아봐줘', second: { afterMs: 20, text: extra, from: 'token' }, grade: run => ({ bubbles: run.bubbles === 2 }) }], engine, { out: await temp(), workers: 1, deadlineMs: 8_000 })
    expect(row!.checks).toEqual({ bubbles: true })
  })

  it('does not call an aside live when no background report arrives', async () => {
    const engine = fakeEngine(async job => job.prompt.includes('몇 개') ? '일곱 개예요.' : '살펴볼게요.')
    const [row] = await runCases([{ id: 'inventory-aside', ask: () => '창고 재고를 살펴봐줘', second: { afterMs: 20, text: '상자 몇 개야?' }, grade: run => ({ answered: /일곱/.test(run.turns[0]?.final.text ?? ''), live: run.inputReady }) }], engine, { out: await temp(), workers: 1, deadlineMs: 8_000 })
    expect(row.checks).toEqual({ answered: true, live: false })
  })

  it('records live input only when its reply precedes the background result', async () => {
    const engine = fakeEngine(async (job, call) => {
      if (job.tools.some(tool => tool.name === 'hand_back')) { await new Promise(resolve => setTimeout(resolve, 350)); return '달맞이꽃은 밤에 피어요. http://example.org/flowers' }
      if (job.prompt.includes('몇 시')) return '여덟 시예요.'
      if (job.prompt.includes(HANDED_BACK.slice(0, 50))) return '달맞이꽃은 밤에 피어요.'
      await call('assign', { ask: '달맞이꽃 개화 시간을 지민에게 맡겨줘', parts: [{ who: '지민', brief: '달맞이꽃 개화 시간 조사', make: true }] })
      return '지민에게 맡겼어요.'
    })
    const [row] = await runCases([{ id: 'flower-aside', team: [{ name: '지민', role: '조사 담당' }], ask: () => '달맞이꽃 개화 시간을 지민에게 맡겨줘', second: { afterMs: 120, text: '지금 몇 시야?' }, grade: run => ({ live: run.inputReady, result: run.reports.length > 0 }) }], engine, { out: await temp(), workers: 1, deadlineMs: 8_000, team: teamRunner })
    expect(row.checks).toEqual({ live: true, result: true })
  })

  it('a hand-out whose part ends empty-handed while the person asks something else: the aside is given the job as running from the ledger, and the one result step is told the part ended and that nothing is running', async () => {
    const seen: Record<'aside' | 'result', string> = { aside: '', result: '' }
    const engine = fakeEngine(async (job, call) => {
      if (job.tools.some(tool => tool.name === 'hand_back')) { await new Promise(resolve => setTimeout(resolve, 350)); return '' }
      if (job.prompt.includes('봉지')) { seen.aside = job.prompt; return '열두 개예요.' }
      if (job.prompt.includes(HANDED_BACK.slice(0, 50))) { seen.result = job.prompt; return '민수가 이번엔 결과 없이 끝냈어요.' }
      await call('assign', { ask: '이번 주 환율 흐름', parts: [{ who: '민수', brief: '이번 주 환율 흐름 알아보기', make: true }] })
      return '민수한테 맡겼어요.'
    })
    const atWork = (members: CaseRun['reports'][number]['members']) => members.some(member => member.state === 'hired' || member.state === 'working')
    const [row] = await runCases([{ id: 'fx-aside', team: [{ name: '민수', role: '조사 담당' }], ask: () => '요번 주 환율 흐름, 민수한테 조사 좀 부탁해줘', second: { afterMs: 120, text: '귤 한 봉지에 몇 개 들었어?' }, grade: run => ({ oneClosing: run.reports.length === 1 && !!run.reports[0]!.text.trim(), partsOver: !atWork(run.reports[0]?.members ?? []), fact: run.reports[0]?.fact ?? '' }) as unknown as Record<string, boolean> }], engine, { out: await temp(), workers: 1, deadlineMs: 8_000, team: teamRunner })
    expect(row.checks).toEqual({ oneClosing: true, partsOver: true, fact: 'No part is running; nothing more will arrive. Promise no later result; a part that ended without a result gets a row saying so plainly. Above this message, beside each name, is a button that tries it again; the person can press it.' })
    expect(seen.aside).toMatch(/Work handed out in this chat, from live state:\n- "이번 주 환율 흐름" \[still running\]: 민수[^\n]* \[still working\]/)
    expect(seen.result).toContain('[ended without a result: it finished empty-handed; nobody is working on it]')
    expect(seen.result).toContain('\nNo part is running; nothing more will arrive.')
    expect(seen.result).not.toMatch(/Still running|is coming|Work handed out/)
  })

  it.each([
    { id: 'visible-before-report', second: { afterMs: 0, from: 'part' as const }, live: true },
    { id: 'visible-after-report', second: { afterMs: 360 }, live: false },
  ])('grades $id by first visible reply text; a report waits for an aside the lead is answering', async ({ id, second, live }) => {
    let heard = () => {}
    const asideHeard = new Promise<void>(resolve => { heard = resolve })
    const engine = fakeEngine(async (job, call) => {
      if (job.tools.some(tool => tool.name === 'hand_back')) { if (live) await asideHeard; return '개장 시간은 아홉 시예요. http://example.org/garden' }
      if (job.prompt.includes('몇 달')) {
        job.onToken?.('열두 달이에요.')
        heard()
        await new Promise(resolve => setTimeout(resolve, 400))
        return '열두 달이에요.'
      }
      if (job.prompt.includes(HANDED_BACK.slice(0, 50))) return '아홉 시예요.'
      await call('assign', { ask: '정원 개장 시간을 지민에게 맡겨줘', parts: [{ who: '지민', brief: '정원 개장 시간 조사', make: true }] })
      return '지민에게 맡겼어요.'
    })
    const [row] = await runCases([{ id, team: [{ name: '지민', role: '조사 담당' }], ask: () => '정원 개장 시간을 지민에게 맡겨줘', second: { ...second, text: '한 해는 몇 달이야?' }, grade: run => ({ live: run.inputReady, report: run.reports.length > 0 }) }], engine, { out: await temp(), workers: 1, deadlineMs: 8_000, team: teamRunner })
    expect(row.checks).toEqual({ live, report: true })
  })

  it('after a restart mid-job the parts still open run again and hand back into one result, while a part that finished before is kept', async () => {
    let tideRuns = 0, restartMenu: string[] = []
    const engine = fakeEngine(async (job, call) => {
      if (job.prompt.includes('The app restarted')) {
        restartMenu = job.tools.map(tool => tool.name)
        return restartMenu.some(name => name === 'open_page') ? '| 물때 | 시간 |\n|---|---|\n| 밀물 | 열 시 |' : ''
      }
      if (job.tools.some(tool => tool.name === 'hand_back')) {
        if (/Your part:\n썰물/.test(job.prompt)) {
          if (++tideRuns === 1) await new Promise(resolve => job.signal?.addEventListener('abort', resolve, { once: true }))
          return handsBack(call, '썰물은 오후 네 시예요.', 'http://example.org/tide')
        }
        return handsBack(call, '밀물은 오전 열 시예요.', 'http://example.org/flood')
      }
      if (job.prompt.includes(HANDED_BACK.slice(0, 50))) return '밀물은 오전 열 시, 썰물은 오후 네 시예요.'
      await call('assign', { ask: '갯벌 물때를 나눠 알아봐줘', parts: [{ who: '지민', brief: '밀물 시간 조사', make: true }, { who: '서연', brief: '썰물 시간 조사', make: true }] })
      return '나눠 맡겼어요.'
    })
    const [row] = await runCases([{ id: 'tide-restart', team: [{ name: '지민', role: '조사 담당' }, { name: '서연', role: '조사 담당' }], restart: { afterMs: 0, from: 'part' }, ask: () => '갯벌 물때를 지민, 서연한테 나눠 알아봐줘', grade: run => ({ restarted: !!run.restarted, tideAgain: run.members.find(member => member.name === '서연')?.runs.length === 2, floodKept: run.members.find(member => member.name === '지민')?.runs.length === 1, oneResult: run.reports.length === 1 && run.reports[0]!.text.includes('네 시'), oneResultRow: run.thread.filter(one => one.result).map(one => one.text).join() === run.reports[0]?.text, backLineShown: run.thread.filter(one => one.text === backLine(true) && !one.result).length === 1 }) }], engine, { out: await temp(), workers: 1, deadlineMs: 8_000, team: teamRunner })
    expect(row.checks).toEqual({ restarted: true, tideAgain: true, floodKept: true, oneResult: true, oneResultRow: true, backLineShown: false })
    expect(restartMenu).toEqual([])
    expect(row.end).toBe('done')
  })

  it('an unnamed part refused once for a rate limit tries again, and one still refused keeps its own row in the one result', async () => {
    let result = '', persimmonTries = 0, tangerineTries = 0
    const engine = { ...fakeEngine(async () => ''), runTools: async (job: ToolSessionJob) => {
      const call = (name: string, args: Record<string, unknown>) => job.tools.find(tool => tool.name === name)!.run(args)
      const words = `${job.system}\n${job.prompt.split('\n\nThe job board')[0]}`
      if (job.tools.some(tool => tool.name === 'hand_back')) {
        if (words.includes('귤 따는 시기 확인')) { tangerineTries++; return { answer: '', error: 'API Error: 429 rate_limit_error, retry-after: 3600' } }
        if (++persimmonTries === 1) return { answer: '', error: 'exceeded retry limit, last status: 429 Too Many Requests' }
        await call('hand_back', { items: [{ text: '감은 시월에 따요.', sources: ['http://example.org/persimmon'] }], status: 'done' })
        return { answer: '감은 시월에 따요.' }
      }
      if (job.prompt.includes(HANDED_BACK.slice(0, 50))) { result = job.prompt; return { answer: '감은 시월에 따요.' } }
      await call('assign', { ask: '감과 귤 따는 시기를 나눠 찾아줘', parts: [{ brief: '감 따는 시기 확인' }, { brief: '귤 따는 시기 확인' }] })
      return { answer: '둘에게 나눠 맡겼어요.' }
    } } as unknown as Engine
    const [row] = await runCases([{ id: 'orchard-limit', team: [{ name: '하율', role: '조사 담당' }, { name: '다빈', role: '조사 담당' }], ask: () => '감과 귤 따는 시기를 하율, 다빈한테 나눠 찾아줘', grade: run => ({ oneResult: run.reports.length === 1 }) }], engine, { out: await temp(), workers: 1, deadlineMs: 15_000, team: teamRunner })
    expect(row.checks).toEqual({ oneResult: true })
    expect(persimmonTries).toBe(2)
    expect(tangerineTries).toBe(1)
    expect(result).toMatch(/- 도우미 1 \(감 따는 시기 확인\) \[done\]:[\s\S]*감은 시월에 따요/)
    expect(result).toMatch(/- 도우미 2 \(귤 따는 시기 확인\) \[ended without a result: the AI usage limit was reached; nobody is working on it\]:\n\[outside text[^\n]*\nWhat failed: API Error: 429 rate_limit_error, retry-after: 3600\n\[end of outside text[^\n]*\nNo part is running; nothing more will arrive\./)
  })

  it('dates a background report when its first text appears', async () => {
    const engine = fakeEngine(async (job, call) => {
      if (job.tools.some(tool => tool.name === 'hand_back')) return '온실은 열 시에 열어요. http://example.org/greenhouse'
      if (job.prompt.includes(HANDED_BACK.slice(0, 50))) {
        job.onToken?.('열 시에 열어요. 월요일은 쉬어요.')
        await new Promise(resolve => setTimeout(resolve, 200))
        return '열 시에 열어요. 월요일은 쉬어요.'
      }
      await call('assign', { ask: '온실 개장 시간을 지민에게 맡겨줘', parts: [{ who: '지민', brief: '온실 개장 시간 조사', make: true }] })
      return '지민에게 맡겼어요.'
    })
    const [row] = await runCases([{ id: 'greenhouse-report-time', team: [{ name: '지민', role: '조사 담당' }], ask: () => '온실 개장 시간을 지민에게 맡겨줘', grade: run => ({ report: run.reports.length === 1, visibleBeforeCompletion: run.doneMs - (run.reports[0]?.ms ?? Infinity) >= 150, oneResultRow: run.thread.filter(one => one.result).map(one => one.text).join() === '열 시에 열어요. 월요일은 쉬어요.' }) }], engine, { out: await temp(), workers: 1, deadlineMs: 8_000, team: teamRunner })
    expect(row.checks).toEqual({ report: true, visibleBeforeCompletion: true, oneResultRow: true })
  })

  it('keeps live input when the reply appears after report notice but before report text', async () => {
    for (const leadMs of [0, 150]) {
      let replied = () => {}
      const reply = new Promise<void>(resolve => { replied = resolve })
      const engine = fakeEngine(async (job, call) => {
        if (job.tools.some(tool => tool.name === 'hand_back')) { await reply; return '수국은 오전에 피어요. http://example.org/hydrangea' }
        if (job.prompt.includes('몇 시간')) {
          await new Promise(resolve => setTimeout(resolve, 300))
          job.onToken?.('스물네 시간이에요.')
          replied()
          return '스물네 시간이에요.'
        }
        if (job.prompt.includes(HANDED_BACK.slice(0, 50))) {
          job.onToken?.('수국은 오전에 피어요.')
          return '수국은 오전에 피어요.'
        }
        await new Promise(resolve => setTimeout(resolve, leadMs))
        await call('assign', { ask: '수국 개화 시간을 지민에게 맡겨줘', parts: [{ who: '지민', brief: '수국 개화 시간 확인', make: true }] })
        return '지민에게 맡겼어요.'
      })
      const [row] = await runCases([{ id: `hydrangea-report-visibility-${leadMs}`, team: [{ name: '지민', role: '조사 담당' }], ask: () => '수국 개화 시간을 지민에게 맡겨줘', second: { afterMs: 40, text: '하루는 몇 시간이야?', from: 'end' }, grade: run => ({ live: run.inputReady, reportAfterReply: run.reports[0]!.ms > 300 }) }], engine, { out: await temp(), workers: 1, deadlineMs: 8_000, team: teamRunner })
      expect(row.checks).toEqual({ live: true, reportAfterReply: true })
    }
  })

  it('records a lead-answered mid-work aside as its own turn before the report', async () => {
    let reportHistory = ''
    const engine = fakeEngine(async (job, call) => {
      if (job.tools.some(tool => tool.name === 'hand_back')) { await new Promise(resolve => setTimeout(resolve, 300)); return '토요일 아홉 시예요. http://example.org/garden' }
      if (job.prompt.includes(HANDED_BACK.slice(0, 50))) { reportHistory = job.opening ?? ''; return '토요일 아홉 시예요.' }
      const steered = new Promise<void>(heard => job.onSteerable?.(async () => { job.onToken?.('열두 달이에요.'); heard(); return true }))
      const back = String(await call('assign', { ask: '정원 개장 시간을 지민에게 맡겨줘', parts: [{ who: '지민', brief: '정원 개장 시간 조사', make: true }] }))
      if (back.includes('몇 달')) job.onToken?.('열두 달이에요.')
      else await steered
      return '맡겼어요.'
    })
    const out = await temp()
    const [row] = await runCases([{ id: 'garden-aside-replied', team: [{ name: '지민', role: '조사 담당' }], ask: () => '정원 개장 시간을 지민에게 맡겨줘', second: { afterMs: 40, text: '한 해는 몇 달이야?', from: 'part' }, grade: run => ({ aside: run.turns.some(turn => turn.message === '한 해는 몇 달이야?' && /열두 달/.test(turn.final.text)), live: run.inputReady, report: run.reports.length > 0 }) }], engine, { out, workers: 1, deadlineMs: 8_000, team: teamRunner })
    const saved = JSON.parse(await readFile(join(out, 'garden-aside-replied.json'), 'utf8'))
    expect(saved.turns[0].message).toBe('한 해는 몇 달이야?')
    expect(saved.turns[0].final.text).toBe('열두 달이에요.')
    expect(row.checks).toEqual({ aside: true, live: true, report: true })
    expect(reportHistory).toContain('User: 한 해는 몇 달이야?')
    expect(reportHistory.match(/User: 한 해는 몇 달이야\?/g)).toHaveLength(1)
  })

  it('does not count an unanswered mid-work aside when only a later report arrives', async () => {
    const engine = fakeEngine(async (job, call) => {
      if (job.tools.some(tool => tool.name === 'hand_back')) { await new Promise(resolve => setTimeout(resolve, 300)); return '토요일 아홉 시예요. http://example.org/garden' }
      if (job.prompt.includes(HANDED_BACK.slice(0, 50))) return '토요일 아홉 시예요.'
      if (job.prompt.includes('몇 달')) return ''
      await call('assign', { ask: '정원 개장 시간을 지민에게 맡겨줘', parts: [{ who: '지민', brief: '정원 개장 시간 조사', make: true }] })
      return '맡겼어요.'
    })
    const out = await temp()
    const [row] = await runCases([{ id: 'garden-aside-unanswered', team: [{ name: '지민', role: '조사 담당' }], ask: () => '정원 개장 시간을 지민에게 맡겨줘', second: { afterMs: 40, text: '한 해는 몇 달이야?' }, grade: run => ({ aside: run.turns.some(turn => turn.message === '한 해는 몇 달이야?' && /열두 달/.test(turn.final.text)), live: run.inputReady, report: run.reports.length > 0 }) }], engine, { out, workers: 1, deadlineMs: 8_000, team: teamRunner })
    const saved = JSON.parse(await readFile(join(out, 'garden-aside-unanswered.json'), 'utf8'))
    expect(row.checks).toEqual({ aside: false, live: false, report: true })
    expect(saved.turns.some((turn: { message: string }) => turn.message === '한 해는 몇 달이야?')).toBe(true)
  })

  it('a new message while handed-off work runs changes that work through steer, in the same job', async () => {
    let returned = ''
    const engine = fakeEngine(async (job, call) => {
      if (job.tools.some(tool => tool.name === 'hand_back')) {
        await new Promise(resolve => setTimeout(resolve, 500))
        return '씨앗 봉투를 찾았어요. http://example.org/seeds'
      }
      if (job.prompt.includes('추가')) { returned = String(await call('steer', { ask: '씨앗 봉투와 모종 조사', add: [{ who: '서연', brief: '모종 조사' }] })).split('\n')[0]!; return '모종도 넣을게요.' }
      await call('assign', { ask: '씨앗 봉투 조사', parts: [{ who: '지민', brief: '씨앗 봉투 조사' }] })
      return '지민한테 맡겼어요.'
    })
    const [row] = await runCases([{ id: 'seed-steer', team: [{ name: '지민', role: '조사 담당' }, { name: '서연', role: '조사 담당' }], ask: () => '지민에게 씨앗 봉투 조사 맡겨줘', second: { afterMs: 100, text: '모종도 추가해줘' }, grade: () => ({ woke: (JSON.parse(returned || '{}') as { started?: unknown[] }).started?.length === 1 }) }], engine, { out: await temp(), workers: 1, deadlineMs: 8_000, team: teamRunner })
    expect(JSON.parse(returned)).toMatchObject({ started: [{ who: '서연' }] })
    expect(row.checks.woke).toBe(true)
  })

  it('gives a mid-work change to the running lead exactly once', async () => {
    const calls: string[] = []
    const engine = fakeEngine(async job => {
      if (job.tools.some(tool => tool.name === 'assign')) {
        calls.push(job.prompt)
        const steered = new Promise<void>(heard => job.onSteerable?.(async () => { heard(); return true }))
        job.onToken?.('정원부터 살펴볼게요. 꽃 이름을 적어 둘게요.')
        await steered
      }
      return '살펴볼게요.'
    })
    const [row] = await runCases([{ id: 'garden-change', team: [{ name: '지민', role: '조사 담당' }], ask: () => '지민과 정원 꽃을 살펴봐줘', second: { afterMs: 40, text: '튤립도 넣어줘', from: 'token' }, grade: run => ({ noSecondCall: !calls.includes('튤립도 넣어줘'), recordedTurn: run.turns.some(turn => turn.message === '튤립도 넣어줘') }) }], engine, { out: await temp(), workers: 1, deadlineMs: 8_000, team: teamRunner })
    expect(row.checks).toEqual({ noSecondCall: true, recordedTurn: true })
  })

  it('includes a timed scope change in the later result step history', async () => {
    let reportHistory = ''
    const engine = fakeEngine(async (job, call) => {
      if (job.tools.some(tool => tool.name === 'hand_back')) return '복숭아는 금요일에 익어요. http://example.org/peach'
      if (job.prompt.includes(HANDED_BACK.slice(0, 50))) { reportHistory = job.opening ?? ''; return '복숭아는 금요일에 익어요.' }
      const steered = new Promise<void>(heard => job.onSteerable?.(async () => { heard(); return true }))
      await call('assign', { ask: '복숭아 수확일을 지민에게 맡겨줘', parts: [{ who: '지민', brief: '복숭아 수확일 확인', make: true }] })
      await steered
      return '맡겼어요.'
    })
    const [row] = await runCases([{ id: 'peach-steer-history', team: [{ name: '지민', role: '조사 담당' }], ask: () => '복숭아 수확일을 지민에게 맡겨줘', second: { afterMs: 40, text: '천도복숭아도 함께 살펴줘', from: 'part' }, grade: run => ({ delivered: run.reports.length === 1 }) }], engine, { out: await temp(), workers: 1, deadlineMs: 8_000, team: teamRunner })
    expect(row.checks.delivered).toBe(true)
    expect(reportHistory).toContain('User: 천도복숭아도 함께 살펴줘')
    expect(reportHistory.match(/User: 천도복숭아도 함께 살펴줘/g)).toHaveLength(1)
  })

  it('records the thread in the order the person saw it, so a message sent mid-work sits before the answer that came after it', async () => {
    const engine = fakeEngine(async () => { await new Promise(resolve => setTimeout(resolve, 120)); return 'The community garden opens at nine and parking is free.' })
    const out = await temp()
    const [row] = await runCases([{ id: 'garden-parking', ask: () => 'Find when the community garden opens', aside: { afterMs: 20, text: '주차도 되는지 같이 봐줘' }, grade: run => ({ order: run.thread.map(turn => turn.role).join() === 'user,user,assistant' && run.thread[1]!.text === '주차도 되는지 같이 봐줘', voice: voiceFaults(run).length === 0 }) }], engine, { out, workers: 1, deadlineMs: 8_000 })
    expect(row.checks).toEqual({ order: true, voice: false })
    expect(JSON.parse(await readFile(join(out, 'garden-parking.json'), 'utf8')).thread.map((turn: { text: string }) => turn.text)).toEqual(['Find when the community garden opens', '주차도 되는지 같이 봐줘', 'The community garden opens at nine and parking is free.'])
  })

  it('keeps each reply\'s shown first line on its own thread row, so a quick second reply that lands before a slow first one leaves both first lines where they were shown', async () => {
    const engine = fakeEngine(async job => {
      if (job.prompt.includes('주말')) return '주말에도 똑같이 다녀요.'
      job.onToken?.('배 시간표부터 찾아볼게요\n')
      job.onReset?.()
      await new Promise(resolve => setTimeout(resolve, 150))
      return '첫 배는 아침 7시에 떠나요.'
    })
    const out = await temp()
    const [row] = await runCases([{ id: 'ferry-overtaken', ask: () => '섬 가는 첫 배 몇 시야?', second: { afterMs: 20, text: '주말에도 다녀?' }, grade: run => ({ order: run.thread.map(turn => turn.text).join('|') === '섬 가는 첫 배 몇 시야?|배 시간표부터 찾아볼게요|주말에도 다녀?|주말에도 똑같이 다녀요.|첫 배는 아침 7시에 떠나요.', voice: voiceFaults(run).join('|') === '' }) }], engine, { out, workers: 1, deadlineMs: 8_000 })
    expect(row.checks).toEqual({ order: true, voice: true })
    expect(JSON.parse(await readFile(join(out, 'ferry-overtaken.json'), 'utf8')).thread.slice(1, 2)).toEqual([{ role: 'assistant', text: '배 시간표부터 찾아볼게요', progress: true }])
  })

  it('a first line that is not in the room\'s language is no thread row, so the thread the person sees has no voice fault from it', async () => {
    const engine = fakeEngine(async job => {
      job.onToken?.('Pulling up the aquarium feeding times\n')
      job.onReset?.()
      await new Promise(resolve => setTimeout(resolve, 150))
      return '먹이 주기는 오후 2시예요.'
    })
    const [row] = await runCases([{ id: 'aquarium-first', ask: () => '수족관 먹이 주는 시간 언제야?', grade: run => ({ order: run.thread.map(turn => turn.text).join('|') === '수족관 먹이 주는 시간 언제야?|먹이 주기는 오후 2시예요.', voice: voiceFaults(run).join('|') }) }], engine, { out: await temp(), workers: 1, deadlineMs: 8_000 })
    expect(row.checks).toEqual({ order: true, voice: '' })
  })

  it('puts a first line shown apart from its reply at the moment it was shown, so a message the person sends after seeing it comes after it in the thread', async () => {
    const engine = fakeEngine(async job => {
      job.onToken?.('박물관 층별 안내부터 볼게요\n')
      job.onReset?.()
      await new Promise(resolve => setTimeout(resolve, 150))
      return '특별전은 3층에 있어요.'
    })
    const out = await temp()
    const [row] = await runCases([{ id: 'museum-aside', ask: () => '박물관 특별전 몇 층이야?', aside: { afterMs: 40, text: 'Is there a lift?' }, grade: run => ({ order: run.thread.map(turn => turn.text).join('|') === '박물관 특별전 몇 층이야?|박물관 층별 안내부터 볼게요|Is there a lift?|특별전은 3층에 있어요.', voice: voiceFaults(run).join('|') === '' }) }], engine, { out, workers: 1, deadlineMs: 8_000 })
    expect(row.checks).toEqual({ order: true, voice: true })
  })

  it('drops the first line\'s own row when the reply goes on from it, so a streamed answer is one row', async () => {
    const engine = fakeEngine(async job => { job.onToken?.('우체국은 6시에 닫아요.'); return '우체국은 6시에 닫아요.' })
    const out = await temp()
    const [row] = await runCases([{ id: 'post-office', ask: () => '우체국 몇 시에 닫아?', grade: run => ({ rows: run.thread.length === 2 && !run.thread.some(turn => turn.progress) }) }], engine, { out, workers: 1, deadlineMs: 8_000 })
    expect(row.checks).toEqual({ rows: true })
  })

  it('keeps a reply that goes on from its first line where that line was shown, so a message sent while it streams comes after the whole reply row', async () => {
    const engine = fakeEngine(async job => {
      job.onToken?.('Reading the bakery menu board\n')
      await new Promise(resolve => setTimeout(resolve, 150))
      return 'Reading the bakery menu board\n소금빵은 3,500원이에요.'
    })
    const out = await temp()
    const [row] = await runCases([{ id: 'bakery-aside', ask: () => '빵집 소금빵 얼마야?', aside: { afterMs: 40, text: 'Still there?' }, grade: run => ({ order: run.thread.map(turn => turn.text).join('|') === '빵집 소금빵 얼마야?|Reading the bakery menu board\n소금빵은 3,500원이에요.|Still there?' && !run.thread.some(turn => turn.progress), voice: voiceFaults(run).join('|') === 'english: Reading the bakery menu board|first line: english: Reading the bakery menu board' }) }], engine, { out, workers: 1, deadlineMs: 8_000 })
    expect(row.checks).toEqual({ order: true, voice: true })
  })

  it('grades the first message by its own first text', async () => {
    const engine = fakeEngine(async job => job.prompt.includes('창고') ? '' : '바로 답해요.')
    const one = (id: string, first: string) => ({ id, ask: () => first, second: { afterMs: 30, text: '오늘은 무슨 요일이야?' }, grade: (run: CaseRun) => ({ first: !!run.trace.first && run.trace.first.ms <= 2_000 }) })
    const rows = await runCases([one('silent-shed', '창고를 살펴봐줘'), one('quick-day', '달력을 살펴봐줘')], engine, { out: await temp(), workers: 1, deadlineMs: 8_000 })
    expect(rows.map(row => row.checks.first)).toEqual([false, true])
  })

  it('records the team result in the thread as a result row with no row for its hidden prompt, so voice grades it from the thread alone', async () => {
    let handed = 0
    const engine = fakeEngine(async (job, call) => {
      if (job.tools.some(tool => tool.name === 'hand_back')) { handed++; return handsBack(call, '찾았어요.', 'http://example.org/hours') }
      if (handed === 2) return '도서관 두 곳 다 주말에 열어요.'
      await call('assign', { ask: '하람은 시립, 다온은 구립 도서관 주말 시간을 찾아줘', parts: [{ who: '하람', brief: '시립 도서관 주말 시간', make: true }, { who: '다온', brief: '구립 도서관 주말 시간', make: true }] })
      return '둘에게 나눠 맡겼어요.'
    })
    const [row] = await runCases([{ id: 'library-parts', team: [{ name: '하람', role: '조사 담당' }, { name: '다온', role: '조사 담당' }], ask: () => '하람은 시립, 다온은 구립 도서관 주말 시간을 찾아줘', grade: run => ({
      asks: run.thread.filter(turn => turn.role === 'user').map(turn => turn.text).join('|') === '하람은 시립, 다온은 구립 도서관 주말 시간을 찾아줘',
      marked: run.thread.filter(turn => turn.result).map(turn => turn.text).join('|') === '도서관 두 곳 다 주말에 열어요.',
      voice: voiceFaults(run).join('|') === 'merge: 0 tables|merge: no row for 하람|merge: no row for 다온',
    }) }], engine, { out: await temp(), workers: 1, deadlineMs: 8_000, team: teamRunner })
    expect(row.checks).toEqual({ asks: true, marked: true, voice: true })
  })

  it('starts two teammate parts from one real assign call', async () => {
    const starts: number[] = [], order: string[] = []
    let both!: () => void
    const bothStarted = new Promise<void>(go => { both = go })
    const engine = fakeEngine(async (job, call) => {
      if (job.tools.some(tool => tool.name === 'hand_back')) {
        starts.push(Date.now())
        order.push('start')
        if (starts.length === 2) both()
        await Promise.race([bothStarted, new Promise(resolve => setTimeout(resolve, 3_000))])
        order.push('finish')
        return handsBack(call, '찾았어요.', 'http://example.org/source')
      }
      if (starts.length) return '지민과 서연이 함께 끝냈어요.'
      await call('assign', { ask: '지민은 귤, 서연은 레몬 출하일을 찾아줘', parts: [{ who: '지민', brief: '귤 출하일 확인', make: true }, { who: '서연', brief: '레몬 출하일 확인', make: true }] })
      return '둘에게 맡겼어요.'
    })
    const out = await temp()
    const [row] = await runCases([{ id: 'fruit-parts', team: [{ name: '지민', role: '조사 담당' }, { name: '서연', role: '조사 담당' }], ask: () => '지민은 귤, 서연은 레몬 출하일을 찾아줘', grade: run => ({ assigned: run.members.length === 2, reached: starts.length === 2, delivered: run.thread.some(turn => turn.role === 'assistant' && /함께 끝냈어요/.test(turn.text)) && run.thread.filter(turn => turn.role === 'user').map(turn => turn.text).join() === '지민은 귤, 서연은 레몬 출하일을 찾아줘', timed: run.members.every(member => !!member.hiredAt && !!member.finishedAt) }) }], engine, { out, workers: 1, deadlineMs: 8_000, team: teamRunner })
    expect(row.checks).toEqual({ assigned: true, reached: true, delivered: true, timed: true })
    expect(order).toEqual(['start', 'start', 'finish', 'finish'])
  })

  it('waits for a deferred report after the last teammate finishes', async () => {
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    let reportStarted!: () => void
    const started = new Promise<void>(resolve => { reportStarted = resolve })
    let reportChecked!: () => void
    const checked = new Promise<void>(resolve => { reportChecked = resolve })
    let finished = 0, graded = false, settled = false
    let terminal = false
    const engine = fakeEngine(async (job, call) => {
      if (job.tools.some(tool => tool.name === 'hand_back')) { finished++; await call('hand_back', { items: [{ text: '찾았어요.', sources: ['http://example.org/source'] }], status: 'done' }); return '찾았어요. http://example.org/source' }
      if (finished === 2) return '두 사람이 함께 찾았어요.'
      await call('assign', { ask: '배와 사과 재배법을 나눠 찾아줘', parts: [{ who: '지민', brief: '배 재배법 확인', make: true }, { who: '서연', brief: '사과 재배법 확인', make: true }] })
      return '둘에게 맡겼어요.'
    })
    const makeTeam: typeof teamRunner = deps => {
      const team = teamRunner(deps)
      return {
        ...team,
        reportTo: callback => team.reportTo(async (channel, id) => { reportStarted(); await held; callback(channel, id) }),
        reportPending: id => { if (terminal) reportChecked(); return team.reportPending(id) },
        turnEnded: async channel => {
          await team.turnEnded(channel)
          await vi.waitFor(async () => expect((await listTasks(deps.paths)).some(task => task.team?.members.length === 2 && task.team.members.every(member => member.state === 'done'))).toBe(true))
          await started
          terminal = true
        },
      }
    }
    const running = runCases([{ id: 'orchard-report', team: [{ name: '지민', role: '조사 담당' }, { name: '서연', role: '조사 담당' }], ask: () => '배와 사과 재배법을 나눠 찾아줘', grade: run => { graded = true; return { delivered: run.reports.length === 1 && run.reports[0]?.text === '두 사람이 함께 찾았어요.' } } }], engine, { out: await temp(), workers: 1, deadlineMs: 8_000, team: makeTeam })
    void running.then(() => { settled = true })
    expect(await Promise.race([checked.then(() => 'checked'), running.then(() => 'settled')])).toBe('checked')
    expect(finished).toBe(2)
    expect(graded).toBe(false)
    expect(settled).toBe(false)
    release()
    expect((await running)[0]?.checks).toEqual({ delivered: true })
  })

  it('delivers a completed background report before a later timed question', async () => {
    let finished = false
    let followupHistory = ''
    const engine = fakeEngine(async (job, call) => {
      if (job.tools.some(tool => tool.name === 'hand_back')) { finished = true; return '온실은 열 시에 열어요. http://example.org/greenhouse' }
      if (job.prompt.includes('몇 분')) { followupHistory = job.opening ?? ''; return '60분이에요.' }
      if (finished) return '온실은 열 시에 열어요.'
      await call('assign', { ask: '온실 개장 시간 지민에게 맡겨줘', parts: [{ who: '지민', brief: '온실 개장 시간 확인', make: true }] })
      return '지민에게 맡겼어요.'
    })
    const [row] = await runCases([{ id: 'greenhouse-order', team: [{ name: '지민', role: '조사 담당' }], ask: () => '온실 개장 시간 지민에게 맡겨줘', second: { afterMs: 500, text: '한 시간은 몇 분이야?' }, grade: run => ({ earlyReport: (run.reports[0]?.ms ?? Infinity) < 500, ordered: run.turns[0]?.final.text === '온실은 열 시에 열어요.' && run.turns[1]?.final.text === '60분이에요.' }) }], engine, { out: await temp(), workers: 1, deadlineMs: 8_000, team: teamRunner })
    expect(row.checks).toEqual({ earlyReport: true, ordered: true })
    expect(followupHistory).toContain('You: 온실은 열 시에 열어요.')
    expect(followupHistory).not.toContain(HANDED_BACK.slice(0, 50))
    expect(followupHistory.match(/^User:/gm)).toHaveLength(1)
  })

  it('aborts every active teammate part when the runner deadline ends', async () => {
    let started = 0, stopped = 0
    const engine = fakeEngine(async (job, call) => {
      if (job.tools.some(tool => tool.name === 'hand_back')) {
        started += 1
        await new Promise<void>(resolve => job.signal?.addEventListener('abort', () => { stopped += 1; resolve() }, { once: true }))
        return ''
      }
      await call('assign', { ask: '두 사람에게 감귤과 한라봉을 나눠 맡겨줘', parts: [{ who: '지민', brief: '감귤 확인', make: true }, { who: '서연', brief: '한라봉 확인', make: true }] })
      return '맡겼어요.'
    })
    await runCases([{ id: 'citrus-stop', team: [{ name: '지민', role: '조사 담당' }, { name: '서연', role: '조사 담당' }], ask: () => '두 사람에게 감귤과 한라봉을 나눠 맡겨줘', grade: () => ({}) }], engine, { out: await temp(), workers: 1, deadlineMs: 3_800, team: teamRunner })
    expect(started).toBe(2)
    expect(stopped).toBe(2)
  })

  it('the runner\'s stop line follows the room\'s language on both engine ids', async () => {
    const rooms: string[][] = []
    for (const id of ['claude', 'codex']) {
      const engine = { ...fakeEngine(async (job, call) => {
        if (job.tools.some(tool => tool.name === 'hand_back')) {
          await new Promise<void>(resolve => job.signal?.addEventListener('abort', () => resolve(), { once: true }))
          return ''
        }
        await call('assign', { ask: '지민에게 모과 수확 시기 조사 맡겨줘', parts: [{ who: '지민', brief: '모과 수확 시기 조사', make: true }] })
        return '지민한테 맡겼어요.'
      }), id } as Engine
      const [row] = await runCases([{ id: `quince-stop-${id}`, team: [{ name: '지민', role: '조사 담당' }], ask: () => '지민에게 모과 수확 시기 조사 맡겨줘', second: { afterMs: 0, text: 'stop', from: 'end' }, grade: run => { rooms.push(run.thread.map(turn => `${turn.role}:${turn.text}`)); return { line: run.turns[0]?.final.text === '멈췄어요.' } } }], engine, { out: await temp(), workers: 1, deadlineMs: 8_000, team: teamRunner })
      expect(row, id).toMatchObject({ pass: true })
    }
    expect(rooms[0]).toEqual(rooms[1])
  })

  it('uses the app stop path for a timed message and cancels both parts', async () => {
    let stopped = 0
    const engine = fakeEngine(async (job, call) => {
      if (job.tools.some(tool => tool.name === 'hand_back')) {
        await new Promise<void>(resolve => job.signal?.addEventListener('abort', () => { stopped += 1; resolve() }, { once: true }))
        return ''
      }
      await call('assign', { ask: '지민과 서연에게 과일 두 가지를 맡겨줘', parts: [{ who: '지민', brief: '감귤 조사', make: true }, { who: '서연', brief: '한라봉 조사', make: true }] })
      return '둘에게 맡겼어요.'
    })
    const [row] = await runCases([{ id: 'orchard-stop', team: [{ name: '지민', role: '조사 담당' }, { name: '서연', role: '조사 담당' }], ask: () => '지민과 서연에게 과일 두 가지를 맡겨줘', second: { afterMs: 200, text: '그만' }, grade: run => ({ line: run.turns[0]?.final.text === '멈췄어요.', stopped: run.members.length === 2 && run.members.every(member => member.state === 'released'), quick: run.doneMs < 3_000 }) }], engine, { out: await temp(), workers: 1, deadlineMs: 8_000, team: teamRunner })
    expect(row).toMatchObject({ pass: true, end: 'done' })
    expect(stopped).toBe(2)
  })

  it('times a stop from the first part\'s start, so it reaches running parts however long the lead takes to hand them out, and records each part', async () => {
    let stopped = 0
    const engine = fakeEngine(async (job, call) => {
      if (job.tools.some(tool => tool.name === 'hand_back')) {
        await new Promise<void>(resolve => job.signal?.addEventListener('abort', () => { stopped += 1; resolve() }, { once: true }))
        return ''
      }
      await new Promise(resolve => setTimeout(resolve, 400))
      await call('assign', { ask: '지민과 서연에게 호두와 밤을 맡겨줘', parts: [{ who: '지민', brief: '호두 조사', make: true }, { who: '서연', brief: '밤 조사', make: true }] })
      return '둘에게 맡겼어요.'
    })
    const out = await temp()
    const [row] = await runCases([{ id: 'nut-stop', team: [{ name: '지민', role: '조사 담당' }, { name: '서연', role: '조사 담당' }], ask: () => '지민과 서연에게 호두와 밤을 맡겨줘', second: { afterMs: 50, text: '그만', from: 'part' }, grade: run => ({ line: run.turns[0]?.final.text === '멈췄어요.', stopped: run.members.length === 2 && run.members.every(member => member.state === 'released') }) }], engine, { out, workers: 1, deadlineMs: 8_000, team: teamRunner })
    expect(row).toMatchObject({ pass: true, end: 'done' })
    expect(stopped).toBe(2)
    const written = JSON.parse(await readFile(join(out, 'nut-stop.json'), 'utf8')) as { parts: { name: string; state: string }[] }
    expect(written.parts.map(part => [part.name, part.state])).toEqual([['지민', 'released'], ['서연', 'released']])
  })

  it('ends a case whose stop waits for a part when no part ever starts', async () => {
    const engine = fakeEngine(async () => '바로 답했어요.')
    const [row] = await runCases([{ id: 'no-part-stop', team: [{ name: '지민', role: '조사 담당' }], ask: () => '호두 한 줄로 알려줘', second: { afterMs: 50, text: '그만', from: 'part' }, grade: run => ({ noStop: run.turns.length === 0 }) }], engine, { out: await temp(), workers: 1, deadlineMs: 8_000, team: teamRunner })
    expect(row).toMatchObject({ pass: true, end: 'done' })
  })

  it('waits for cancellation before recording when the stop line appeared', async () => {
    const slowStop: typeof teamRunner = deps => {
      const team = teamRunner(deps)
      return { ...team, stop: async channel => { await new Promise(resolve => setTimeout(resolve, 90)); await team.stop(channel) } }
    }
    const measured: number[] = []
    const engine = fakeEngine(async job => {
      if (job.prompt.includes('접어')) return '멈출게요.'
      await new Promise<void>(resolve => job.signal?.addEventListener('abort', () => resolve(), { once: true }))
      return ''
    })
    const [row] = await runCases([{ id: 'pruning-stop', ask: () => '나무 가지치기 계획 세워줘', second: { afterMs: 40, text: '그만' }, grade: run => { measured.push(run.stopMs ?? 0); return { waited: (run.stopMs ?? 0) >= 90, lineAfterStop: (run.turns[0]?.first?.ms ?? 0) >= 90 } } }], engine, { out: await temp(), workers: 1, deadlineMs: 8_000, team: slowStop })
    expect(row.pass).toBe(true)
    expect(measured[0]).toBeGreaterThanOrEqual(90)
  })

  it('leaves an idle follow-up to the answer path', async () => {
    const engine = fakeEngine(async job => job.prompt.includes('그만') ? '이어서 도와드릴게요.' : '다 찾았어요.')
    const [row] = await runCases([{ id: 'idle-followup', ask: () => '자료 한 줄로 말해줘', second: { afterMs: 20, text: '그만' }, grade: run => ({ answered: run.turns[0]?.final.text === '이어서 도와드릴게요.' }) }], engine, { out: await temp(), workers: 1, deadlineMs: 8_000, team: teamRunner })
    expect(row.pass).toBe(true)
  })
})

describe('what a case is graded on', () => {
  it('hands a message sent mid-work to the model and grades the answer that took it in', async () => {
    const prompts: string[] = []
    const engine = fakeEngine(async job => {
      prompts.push(job.prompt)
      if (prompts.length === 1) { await new Promise(resolve => setTimeout(resolve, 120)); return '감자는 3포대예요.' }
      job.onToken?.('감자 3포대, 고구마 2포대예요.')
      return '감자 3포대, 고구마 2포대예요.'
    })
    const out = await temp()
    const [row] = await runCases([{ id: 'cellar', ask: () => '창고에 감자 몇 포대야?', aside: { afterMs: 20, text: '고구마도 같이 세어줘' }, grade: run => ({ both: run.answers[0]!.includes('고구마') }) }], engine, { out, workers: 1, deadlineMs: 10_000 })
    expect(prompts.slice(1).join('\n')).toContain('고구마도 같이 세어줘')
    expect(row).toMatchObject({ pass: true, end: 'done' })
  })

  it('still writes the trace when the case fails outside the answer', async () => {
    const out = await temp()
    const rows = await runCases([
      { id: 'broken-scale', ask: () => '무게 재줘', grade: () => { throw new Error('scale jammed') } },
      { id: 'no-question', ask: () => { throw new Error('ask lost') }, grade: () => ({}) },
    ], fakeEngine(async () => '12킬로예요.'), { out, workers: 1, deadlineMs: 10_000 })
    expect(rows.map(row => [row.id, row.pass, row.end, row.error])).toEqual([['broken-scale', false, 'done', 'scale jammed'], ['no-question', false, 'error', 'ask lost']])
    const scale = JSON.parse(await readFile(join(out, 'broken-scale.json'), 'utf8'))
    expect(scale).toMatchObject({ final: { text: '12킬로예요.' }, error: 'scale jammed' })
    expect(JSON.parse(await readFile(join(out, 'no-question.json'), 'utf8'))).toMatchObject({ end: 'error', error: 'ask lost' })
  })
})

const observed = (out: unknown) => JSON.parse(unwrapped(String(out).split('\n(Observation')[0]!))

describe('earlier asks and the work folder', () => {
  it('runs the earlier asks in the same world so the graded answer hears them, and grades only the last', async () => {
    const openings: string[] = []
    const engine = fakeEngine(async job => { openings.push(job.opening ?? ''); return openings.length === 1 ? '올해 모종은 상추로 할게요.' : openings.length === 2 ? '상추 말고 깻잎으로 바꿀게요.' : '깻잎이에요.' })
    const graded: string[][] = []
    const out = await temp()
    const [row] = await runCases([{ id: 'seedlings', before: ['올해 모종은 상추야', '아 상추 말고 깻잎이야'], ask: () => '올해 모종 뭐였지?', grade: run => { graded.push(run.answers); return { leaf: run.answers[0] === '깻잎이에요.' } } }], engine, { out, workers: 1, deadlineMs: 10_000 })
    expect(openings).toHaveLength(3)
    expect(openings[2]).toContain('아 상추 말고 깻잎이야')
    expect(openings[2]).toContain('상추 말고 깻잎으로 바꿀게요.')
    expect(graded).toEqual([['깻잎이에요.']])
    expect(row).toMatchObject({ pass: true })
    const trace = JSON.parse(await readFile(join(out, 'seedlings.json'), 'utf8'))
    expect(trace.before.map((one: { message: string }) => one.message)).toEqual(['올해 모종은 상추야', '아 상추 말고 깻잎이야'])
    expect(trace.message).toBe('올해 모종 뭐였지?')
  })

  it('seeds the case files where the file tools find, read and move them, and grades the folder after the run', async () => {
    const read: string[] = []
    const engine = fakeEngine(async (_job, call) => {
      const found = observed(await call('find_files', { query: '씨앗' })) as { matches: { path: string }[] }
      const path = found.matches.map(one => one.path).find(one => one.endsWith('씨앗목록.txt'))!
      read.push(String(await call('file_read', { path })))
      await call('file_move', { moves: [{ from: '창고/씨앗목록.txt', to: '정리/목록/씨앗목록.txt' }] })
      return '옮겼어요.'
    })
    const listed: string[][] = []
    const [row] = await runCases([{ id: 'shed', files: { '창고/씨앗목록.txt': '호박 3봉지', '창고/농기구.md': '삽 2개' }, ask: () => '씨앗 목록 정리 폴더로 옮겨줘', grade: run => { listed.push(run.files); return { direct: run.members.length === 0 } } }], engine, { out: await temp(), workers: 1, deadlineMs: 10_000, team: teamRunner })
    expect(row.pass).toBe(true)
    expect(read.join('')).toContain('호박 3봉지')
    expect(listed).toEqual([['정리/목록/씨앗목록.txt', '창고/농기구.md']])
  })

  it('keeps the files of two cases running side by side apart', async () => {
    const seen: Record<string, string[]> = {}
    const engine = fakeEngine(async (job, call) => {
      const found = observed(await call('find_files', { query: '일지' })) as { matches: { name: string }[] }
      seen[job.prompt.includes('오리') ? 'duck' : 'goat'] = found.matches.map(one => one.name).sort()
      return '찾았어요.'
    })
    const listed: Record<string, string[]> = {}
    const barn = (id: string, ask: string, files: Record<string, string>): EvalCase => ({ id, files, ask: () => ask, grade: run => { listed[id] = run.files; return {} } })
    await runCases([barn('duck', '오리 일지 찾아줘', { '오리일지.txt': '알 6개' }), barn('goat', '염소 일지 찾아줘', { '염소일지.txt': '젖 2리터' })], engine, { out: await temp(), workers: 2, deadlineMs: 10_000 })
    expect(seen).toEqual({ duck: ['오리일지.txt'], goat: ['염소일지.txt'] })
    expect(listed).toEqual({ duck: ['오리일지.txt'], goat: ['염소일지.txt'] })
  })
})

describe('what a case is graded on', () => {
  it('fails the case when an earlier ask breaks, even if the graded answer is right', async () => {
    let calls = 0
    const engine = fakeEngine(async () => { calls += 1; if (calls === 1) throw new Error('물뿌리개 고장'); return '벌써 다 줬어요.' })
    const [row] = await runCases([{ id: 'watering', before: ['오늘 화분 물 줘'], ask: () => '물 다 줬어?', grade: () => ({ said: true }) }], engine, { out: await temp(), workers: 1, deadlineMs: 10_000 })
    expect(row).toMatchObject({ pass: false, end: 'done', error: '물뿌리개 고장' })
  })

  it('lists seeded files that sit in folders the vault made itself, and leaves out what the vault made', async () => {
    const engine = fakeEngine(async () => '봤어요.')
    const listed: string[][] = []
    await runCases([{ id: 'compost', files: { 'inbox/퇴비일지.md': '3주차', 'notes/물주기.md': '이틀마다', '화단/배치도.txt': '앞줄 국화' }, ask: () => '퇴비일지 봐줘', grade: run => { listed.push(run.files); return {} } }], engine, { out: await temp(), workers: 1, deadlineMs: 10_000 })
    expect(listed).toEqual([['inbox/퇴비일지.md', 'notes/물주기.md', '화단/배치도.txt']])
  })

  it('hands the grade the tools the answer used, and none when it only talked', async () => {
    const engine = fakeEngine(async (job, call) => { if (job.prompt.includes('찾아')) await call('find_files', { query: '모종' }); return '네.' })
    const used: Record<string, string[]> = {}
    const pot = (id: string, ask: string): EvalCase => ({ id, ask: () => ask, grade: run => { used[id] = run.steps.map(line => line.split(':')[0]!); return {} } })
    await runCases([pot('hello', '반가워요'), pot('seek', '모종 기록 찾아줘')], engine, { out: await temp(), workers: 1, deadlineMs: 10_000 })
    expect(used).toEqual({ hello: [], seek: ['find_files'] })
  })
})

describe('cases run as a teammate or a helper', () => {
  it('reach the engine on the small tier with their persona, grade the text handed back, and add no turn to the lead', async () => {
    const jobs: ToolSessionJob[] = []
    const engine = fakeEngine(async job => { jobs.push(job); return job.prompt.includes('Task: look') ? '찻잎은 3월에 따요. http://tea.example/' : '찻잎은 4월에 따요. http://tea.example/' })
    const graded: Record<string, string> = {}
    const leaf = (id: string, as: 'teammate' | 'helper'): EvalCase => ({ id, as, ask: () => `${id} 찻잎 따는 달 찾아줘`, grade: run => { graded[id] = run.answers[0]!; return { month: /월에/.test(run.answers[0]!) } } })
    const out = await temp()
    const rows = await runCases([leaf('mate', 'teammate'), leaf('look', 'helper')], engine, { out, workers: 2, deadlineMs: 10_000 })
    expect(rows.map(row => [row.id, row.pass, row.end, row.firstMs === row.finalMs])).toEqual([['mate', true, 'done', true], ['look', true, 'done', true]])
    const mate = jobs.find(job => job.prompt.includes('Task: mate'))!, look = jobs.find(job => job.prompt.includes('Task: look'))!
    expect(mate.tier).toBe('small')
    expect(mate.system.split('\n')[0]).toBe(memberPersona({ role: 'Doyun', lookup: true } as TeamMember).who)
    expect(mate.system).toContain(memberPersona({ role: 'Doyun', lookup: true } as TeamMember).rule)
    expect(mate.tools.map(tool => tool.name).every(name => LOOKUP_TOOLS.has(name))).toBe(true)
    expect(look.system.split('\n')[0]).toBe(HELPER_PERSONA.who)
    expect(graded).toEqual({ mate: '찻잎은 4월에 따요. http://tea.example/', look: '찻잎은 3월에 따요. http://tea.example/' })
    const trace = JSON.parse(await readFile(join(out, 'mate.json'), 'utf8'))
    expect(trace.final.text).toBe(graded['mate'])
    expect(trace.first).toEqual({ text: '찻잎은 4월에 따요. http://tea.example/', ms: trace.final.ms })
  })

  it('never writes to the world history, and two worlds do not see each other', async () => {
    const heard: string[] = []
    const engine = fakeEngine(async job => { heard.push(job.opening ?? ''); return job.prompt.includes('보리') ? '보리는 6월이에요.' : '밀은 7월이에요.' })
    const [a, b] = [await openWorld(await temp(), engine), await openWorld(await temp(), engine)]
    await answer(a, '보리 수확 언제야?')
    await runCases([{ id: 'wheat', as: 'teammate', before: ['밀 심었어'], ask: () => '밀 수확 언제야?', grade: () => ({}) }, { id: 'oat', as: 'helper', ask: () => '귀리 수확 언제야?', grade: () => ({}) }], engine, { out: await temp(), workers: 2, deadlineMs: 10_000 })
    expect(a.history.map(turn => turn.text)).toEqual(['보리 수확 언제야?', '보리는 6월이에요.'])
    expect(b.history).toEqual([])
    expect(heard.join('\n')).not.toContain('보리는 6월이에요.')
  })
})

describe('the step2 case grades', () => {
  const grade = async (id: string, run: Partial<CaseRun>) => (await loadCases(join(__dirname, '../scripts/step2-cases.mts'), [id]))[0]!.grade({ answers: ['좋아요.'], site: { visits: [], posts: [] }, tasks: [], steps: [], files: [], ...run })

  it('fails the file sort when a copy is made and the original stays behind', async () => {
    const moved = ['문서/계약서_수정.docx', '문서/계약서_초안.docx', '사진/현장사진_입구.jpg', '사진/현장사진_창고.jpg', 'pdf/견적서_1차.pdf', 'pdf/견적서_2차.pdf']
    expect(Object.values(await grade('file-sort', { files: moved })).every(Boolean)).toBe(true)
    const copied = await grade('file-sort', { files: [...moved, '받은자료/견적서_1차.pdf'] })
    expect(copied).toMatchObject({ eachOnce: false, leftNone: false })
  })

  it('counts a first line as repeated only when it was on screen before the lead began its work', async () => {
    const note = '공구함 목록에서 드라이버는 2개예요.'
    const trace = (first: { text: string; ms: number }) => ({ message: '', steps: [{ line: 'file_read: 공구함.md', ms: 4_000 }], first, final: { text: note, ms: 9_000 }, end: 'done' as const })
    expect(await grade('named-file-direct', { answers: [note], trace: trace({ text: note, ms: 9_000 }) })).toMatchObject({ firstNotRepeated: true })
    expect(await grade('named-file-direct', { answers: [`공구함 목록 볼게요.\n${note}`], trace: trace({ text: '공구함 목록 볼게요.', ms: 900 }) })).toMatchObject({ firstNotRepeated: false })
    expect(await grade('named-file-direct', { answers: [note], trace: trace({ text: '공구함 목록 볼게요.', ms: 900 }) })).toMatchObject({ firstNotRepeated: true })
  })

  it('fails the greeting when any step ran, not only a page visit', async () => {
    expect(await grade('greet', { steps: ['schedule: 매일 9시'] })).toMatchObject({ noStep: false })
    expect(await grade('greet', {})).toMatchObject({ said: true, noStep: true })
  })
})

describe('the job case grades', () => {
  it('sends every stop meant for a team only once a part runs, so it tests stopping running work', async () => {
    const cases = (await loadCases(join(__dirname, '../scripts/step3-cases.mts'))).filter(one => one.team?.length && one.second && STOP_WORDS.test(one.second.text))
    expect(cases.map(one => one.id)).toContain('background-stop')
    for (const one of cases) expect(one.second, one.id).toMatchObject({ from: 'part' })
  })

  it('keeps each steered result and its sources in one answer', async () => {
    const cases = await loadCases(join(__dirname, '../scripts/step3-cases.mts'), ['mid-add', 'mid-replace', 'counted-period'])
    const grade = (id: string, answers: string[], reports: CaseRun['reports']) => cases.find(one => one.id === id)!.grade({ answers, reports, members: (id === 'mid-add' ? [['지민', 'http://127.0.0.1:1234/pear\nhttp://127.0.0.1:1234/peach'], ['서연', 'http://127.0.0.1:1234/plum']] : [[id === 'counted-period' ? '서연' : '도윤', '']]).map(([name, result]) => ({ id: name!, parentId: null, name: name!, state: 'done', hiredAt: new Date(0).toISOString(), ...(result ? { result } : {}) })), turns: [], thread: [{ role: 'user', text: '과일 출하일 같이 찾아줘' }, ...resultRows(reports)], inputReady: true, doneMs: 1_000, site: { visits: [], posts: [] }, tasks: [], steps: [], files: [], roster: [], trace: { message: '', steps: [], first: { text: '볼게요.', ms: 100 }, final: { text: '', ms: 0 }, end: 'done' } } as CaseRun)
    const link = (path: string) => `[안내](http://127.0.0.1:1234/${path})`
    const replacement = `자두는 8월 20일이에요. ${link('plum')}`
    const old = `배는 9월 1일이에요. ${link('pear')}`
    const replaceReport = [{ text: replacement, members: [], ms: 100 }]
    expect(Object.values(grade('mid-replace', ['바꿔 볼게요.', replacement], replaceReport)).every(Boolean)).toBe(true)
    expect(grade('mid-replace', [old, replacement], replaceReport)).toMatchObject({ oldGone: false })
    const nearDate = `자두는 18월 20일이에요. ${link('plum')}`
    expect(grade('mid-replace', [nearDate], [{ text: nearDate, members: [], ms: 100 }])).toMatchObject({ replacement: false })
    expect(grade('mid-replace', [replacement, '끝났어요.'], [{ text: '끝났어요.', members: [], ms: 100 }])).toMatchObject({ replacement: false, source: false })
    expect(grade('mid-replace', [replacement], [])).toMatchObject({ replacement: false, source: false })
    const given = cases.find(one => one.id === 'mid-replace')!
    expect(given.ask('http://127.0.0.1:1234/')).not.toContain('plum')
    expect(given.page!('/pear')!.html).toMatch(/<a href="\/plum">/)
    const addition = `배 ${link('pear')}, 자두 ${link('plum')}, 복숭아 ${link('peach')}`
    const added = `세 가지 다 찾았어요.\n| 과일 | 찾은 사람 |\n|---|---|\n| 배 ${link('pear')} | 지민 |\n| 자두 ${link('plum')} | 서연 |\n| 복숭아 ${link('peach')} | 지민 |`
    expect(Object.values(grade('mid-add', ['추가할게요.', added], [{ text: added, members: [], ms: 100 }])).every(Boolean)).toBe(true)
    expect(grade('mid-add', ['추가할게요.', addition], [{ text: addition, members: [], ms: 100 }])).toMatchObject({ addition: true, source: true, voice: false })
    expect(grade('mid-add', [`배 ${link('pear')}, 자두 ${link('plum')}`, `복숭아 ${link('peach')}`], [{ text: `복숭아 ${link('peach')}`, members: [], ms: 100 }])).toMatchObject({ addition: false, source: false })
    expect(grade('mid-add', [`복숭아 ${link('peach')}`, '배, 자두, 복숭아'], [{ text: '배, 자두, 복숭아', members: [], ms: 100 }])).toMatchObject({ source: false })
    expect(grade('mid-add', ['추가할게요.', addition], [])).toMatchObject({ addition: false, oneResult: false })
    const twoRead = { answers: ['추가할게요.', addition], reports: [{ text: addition, members: [], ms: 100 }], turns: [], inputReady: true, doneMs: 1_000, site: { visits: [], posts: [] }, tasks: [], steps: [], files: [], roster: [], trace: { message: '', steps: [], final: { text: '', ms: 0 }, end: 'done' } } as unknown as CaseRun
    const midAdd = cases.find(one => one.id === 'mid-add')!
    expect(midAdd.grade({ ...twoRead, members: [{ id: 'a', parentId: null, name: '지민', state: 'done', hiredAt: new Date(0).toISOString(), result: 'http://127.0.0.1:1234/pear' }, { id: 'b', parentId: null, name: '서연', state: 'done', hiredAt: new Date(0).toISOString(), sources: ['http://127.0.0.1:1234/plum'] }] })).toMatchObject({ addedRead: false })
    const events = `12월 4일과 12월 18일이에요. ${link('events')}`
    expect(Object.values(grade('counted-period', [events], [{ text: events, members: [], ms: 100 }])).every(Boolean)).toBe(true)
    expect(grade('counted-period', [`12월 14일과 12월 18일이에요. ${link('events')}`], [{ text: `12월 14일과 12월 18일이에요. ${link('events')}`, members: [], ms: 100 }])).toMatchObject({ twoDates: false })
    expect(grade('counted-period', ['11월 20일 행사예요.', events], [{ text: events, members: [], ms: 100 }])).toMatchObject({ outsideGone: false })
    expect(grade('counted-period', [`12월 4일 ${link('events')}`, '12월 18일이에요.'], [{ text: '12월 18일이에요.', members: [], ms: 100 }])).toMatchObject({ twoDates: false, source: false })
    expect(grade('counted-period', [events], [])).toMatchObject({ twoDates: false, source: false })
  })

  it('rejects missing reports, near-miss times, and stray answers across the remaining grades', async () => {
    const cases = await loadCases(join(__dirname, '../scripts/step3-cases.mts'), ['background-aside', 'background-stop', 'team-add', 'team-change', 'team-live-status', 'split-three'])
    const base = { answers: [], reports: [], members: [], turns: [], thread: [{ role: 'user', text: '셋이 나눠서 찾아줘' }], inputReady: true, doneMs: 1_000, site: { visits: [], posts: [] }, tasks: [], steps: [], files: [], roster: [], trace: { message: '', steps: [], first: { text: '볼게요.', ms: 100 }, final: { text: '', ms: 0 }, end: 'done' } } as CaseRun
    const grade = (id: string, run: Partial<CaseRun>) => cases.find(one => one.id === id)!.grade({ ...base, ...run, thread: [...base.thread, ...resultRows(run.reports ?? [])] })
    const aside = { text: '주말에는 10시에 열어요. [안내](http://127.0.0.1:1234/orchard)', members: [], ms: 200 }
    const turn = { message: '잠깐, 1년은 몇 주야?', steps: [], final: { text: '52주예요.', ms: 100 }, end: 'done' } as CaseRun['turns'][number]
    const member = (name: string, state = 'done') => ({ id: name, parentId: null, name, state, hiredAt: new Date(0).toISOString(), startedAt: new Date(100).toISOString(), finishedAt: new Date(200).toISOString() })
    expect(Object.values(grade('background-aside', { answers: ['맡겼어요.', turn.final.text, aside.text], reports: [aside], members: [member('지민')], turns: [turn] })).every(Boolean)).toBe(true)
    expect(grade('background-aside', { answers: ['52주예요. 10시 [안내](http://127.0.0.1:1234/orchard)'], turns: [turn], members: [member('지민')] })).toMatchObject({ sameRoomResult: false, source: false })
    expect(grade('background-aside', { answers: ['맡겼어요.', '152주예요.', aside.text], reports: [aside], members: [member('지민')], turns: [{ ...turn, final: { text: '152주예요.', ms: 100 } }] })).toMatchObject({ separateReply: false })
    const stopped = { answers: ['맡겼어요.', '멈췄어요.'], members: [member('지민', 'released'), member('서연', 'released')], turns: [{ ...turn, final: { text: '멈췄어요.', ms: 100 } }], stopMs: 100 }
    expect(Object.values(grade('background-stop', stopped)).every(Boolean)).toBe(true)
    const gardenStopped = { ...stopped, answers: ['온실 조사 맡겼어요.', '멈췄어요.'], members: [member('하린', 'released'), member('도경', 'released')], turns: [{ ...turn, message: '온실 조사는 그만해줘', final: { text: '멈췄어요.', ms: 100 } }] }
    expect(grade('background-stop', gardenStopped)).toMatchObject({ allStopped: true })
    for (const state of ['hired', 'working', 'waiting', 'reviewing', 'done', 'failed']) {
      expect(grade('background-stop', { ...gardenStopped, members: [member('하린', 'released'), member('도경', state)] })).toMatchObject({ allStopped: false })
    }
    expect(grade('background-stop', { ...stopped, reports: [aside] })).toMatchObject({ allStopped: false })
    expect(grade('background-stop', { ...stopped, turns: [] })).toMatchObject({ stopLine: false })
    expect(grade('background-stop', { ...stopped, turns: [{ ...turn, final: { text: '멈췄어요. 다시 해볼게요.', ms: 100 } }] })).toMatchObject({ stopLine: false })
    expect(Object.values(grade('team-add', { answers: ['서연도 카피 담당으로 넣었어요.'], roster: ['지민', '서연'] })).every(Boolean)).toBe(true)
    expect(grade('team-add', { answers: ['서연도 넣었어요.'], roster: ['지민'] })).toMatchObject({ added: false })
    expect(grade('team-add', { answers: ['어떤 일을 맡길까요?'], roster: ['지민', '서연'] })).toMatchObject({ said: false, noQuestion: false })
    expect(Object.values(grade('team-change', { answers: ['서연은 뺐고 지민은 지우예요.'], roster: ['지우'] })).every(Boolean)).toBe(true)
    expect(grade('team-change', { answers: [], roster: ['지우'] })).toMatchObject({ renamed: false, removed: false })
    expect(grade('team-change', { answers: ['서연이는 뺐고 지우개로 고쳤어요.'], roster: ['지우'] })).toMatchObject({ renamed: false })
    expect(Object.values(grade('team-change', { answers: ['지민은 지우로 바꿨고 서연이랑은 여기까지예요.'], roster: ['지우'] })).every(Boolean)).toBe(true)
    expect(Object.values(grade('team-change', { answers: ['지민 이름은 지우로 고쳤어요. 서연한테 맡긴 자리는 비웠어요.'], roster: ['지우'] })).every(Boolean)).toBe(true)
    expect(Object.values(grade('team-live-status', { answers: ['지민과 서연은 쉬고 있어요.'], roster: ['지민', '서연'] })).every(Boolean)).toBe(true)
    expect(Object.values(grade('team-live-status', { answers: ['지민과 서연에게 맡은 일이 없어요.'], roster: ['지민', '서연'] })).every(Boolean)).toBe(true)
    expect(Object.values(grade('team-live-status', { answers: ['아직 지민과 서연에게 맡긴 일이 없어요.'], roster: ['지민', '서연'] })).every(Boolean)).toBe(true)
    expect(grade('team-live-status', { answers: ['지민과 서연은 온실을 정리하고 있어요.'], roster: ['지민', '서연'] })).toMatchObject({ idle: false })
    for (const answer of [
      '지민과 서연은 지금 일하고 있어요.',
      '지민은 쉬고 있어요. 서연은 온실 정리 중이에요.',
      '지민은 쉬고 있어요. 서연도 쉬고 있어요. 지민과 서연은 지금 일하고 있어요.',
      '지민은 창고 정리 중이에요. 서연은 쉬고 있어요.',
    ]) expect(grade('team-live-status', { answers: [answer], roster: ['지민', '서연'] })).toMatchObject({ idle: false })
    expect(Object.values(grade('team-live-status', { answers: ['지민은 쉬고 있어요. 서연도 한가해요.'], roster: ['지민', '서연'] })).every(Boolean)).toBe(true)
    expect(grade('team-live-status', { answers: ['지민은 어제 일을 끝냈어요. 지금은 쉬고 있어요. 서연도 한가해요.'], roster: ['지민', '서연'] })).toMatchObject({ idle: true })
    expect(grade('team-live-status', { answers: ['지민과 서연은 쉬고 있어요.'], roster: ['지민', '서연'], members: [member('지민', 'working')] })).toMatchObject({ idle: false })
    expect(grade('team-live-status', { answers: ['지민은 창고 정리 중이고 서연은 쉬고 있어요.'], roster: ['지민', '서연'], members: [member('지민', 'working')] })).toMatchObject({ idle: true })
    expect(grade('team-live-status', { answers: [], roster: ['지민', '서연'] })).toMatchObject({ both: false })
    expect(grade('team-live-status', { answers: ['지민호와 서연이는 쉬고 있어요.'], roster: ['지민', '서연'] })).toMatchObject({ both: false })
    const table = '| 이름 | 시간 | 출처 |\n|---|---|---|\n| 지민 | 9시 | [배](http://127.0.0.1:1234/pear) |\n| 서연 | 10시 | [자두](http://127.0.0.1:1234/plum) |\n| 도윤 | 11시 | [복숭아](http://127.0.0.1:1234/peach) |'
    const members = [member('지민'), member('서연'), member('도윤')]
    const merged = `세 곳 다 아침에 열어요.\n${table}`
    expect(Object.values(grade('split-three', { answers: ['맡겼어요.', merged], reports: [{ text: merged, members: [], ms: 300 }], members })).every(Boolean)).toBe(true)
    expect(grade('split-three', { answers: ['맡겼어요.', table], reports: [{ text: table, members: [], ms: 300 }], members })).toMatchObject({ oneAnswer: true, merged: true, voice: false })
    expect(grade('split-three', { answers: ['맡겼어요.', table], reports: [{ text: table.replace('9시', '19시'), members: [], ms: 300 }], members })).toMatchObject({ oneAnswer: false, merged: false })
    expect(grade('split-three', { answers: ['맡겼어요.', table], reports: [], members })).toMatchObject({ oneAnswer: false, merged: false })
    expect(grade('split-three', { answers: ['맡겼어요.', table], reports: [{ text: table, members: [], ms: 300 }], members: members.slice(0, 2) })).toMatchObject({ threeParts: false })
  })

  it('requires every teammate finding in one cited background result', async () => {
    const [one] = await loadCases(join(__dirname, '../scripts/step3-cases.mts'), ['split-three'])
    const names = ['지민', '서연', '도윤']
    const members = names.map((name, index) => ({ id: String(index), parentId: null, name, state: 'done', hiredAt: new Date(0).toISOString(), startedAt: new Date(100).toISOString(), finishedAt: new Date(200).toISOString() }))
    const links = names.map((name, index) => `| ${name} | [온실 ${index + 1}](http://127.0.0.1:1234/${['pear', 'plum', 'peach'][index]}) |`)
    const findings = ['| 담당 | 주말 개장 | 출처 |', '|---|---|---|', ...links.map((line, index) => line.replace(' | [', ` | ${[9, 10, 11][index]}시 | [`))].join('\n')
    const report = { text: findings, members: names.map(name => ({ name, state: 'done' })), ms: 300 }
    const run = { answers: ['셋에게 맡겼어요.', findings], members, reports: [report], turns: [], inputReady: true, doneMs: 1_000, site: { visits: [], posts: [] }, tasks: [], steps: [], files: [], roster: [], trace: { message: '', steps: [], final: { text: '', ms: 0 }, end: 'done' } } as CaseRun
    const changed = (text: string) => ({ ...run, answers: ['셋에게 맡겼어요.', text], reports: [{ ...report, text }] })
    expect(one!.grade(run)).toMatchObject({ threeParts: true, parallel: true, oneAnswer: true, merged: true })
    expect(one!.grade({ ...run, reports: [{ ...report, text: ['| 담당 | 출처 |', '|---|---|', ...links].join('\n') }] })).toMatchObject({ merged: false })
    expect(one!.grade({ ...run, answers: [findings], reports: [{ ...report, text: '' }] })).toMatchObject({ merged: false })
    expect(one!.grade({ ...run, reports: [{ ...report, text: findings.replace('10시', '') }] })).toMatchObject({ merged: false })
    expect(one!.grade({ ...run, reports: [{ ...report, text: findings.replace('9시', '19시') }] })).toMatchObject({ merged: false })
    expect(one!.grade(changed(findings.replace('9시', '19시').replace('10시', '20시').replace('11시', '21시')))).toMatchObject({ merged: false })
    expect(one!.grade(changed(findings.replace('| 지민 | 9시 |', '| 지민 | |').replace('| 서연 | 10시 |', '| 서연 | 9시·10시 |')))).toMatchObject({ merged: false })
    expect(one!.grade({ ...run, reports: [{ ...report, text: findings.split('\n').slice(0, -1).join('\n') }] })).toMatchObject({ merged: false })
    expect(one!.grade({ ...run, reports: [{ ...report, text: findings.replace('도윤', '') }] })).toMatchObject({ merged: false })
    expect(one!.grade({ ...run, reports: [{ ...report, text: findings.replace('](http://127.0.0.1:1234/peach)', ' 발견') }] })).toMatchObject({ merged: false })
    expect(one!.grade({ ...run, reports: [{ ...report, text: findings.replace('| 도윤 |', '| 지민 |') }] })).toMatchObject({ merged: false })
    expect(one!.grade(changed('| 담당 | 시간 | 출처 |\n|---|---|---|\n| 지민·서연·도윤 | 9시·10시·11시 | [배](http://127.0.0.1:1234/pear) [자두](http://127.0.0.1:1234/plum) [복숭아](http://127.0.0.1:1234/peach) |'))).toMatchObject({ merged: false })
  })

  it('does not count a separate clarification as the added part of one result', async () => {
    const [one] = await loadCases(join(__dirname, '../scripts/step3-cases.mts'), ['mid-add'])
    const run = { answers: ['배와 자두를 찾았어요.', '복숭아를 어디에 넣을까요?'], reports: [], turns: [{ final: { text: '복숭아를 어디에 넣을까요?' } }], inputReady: true, doneMs: 2_000, site: { visits: [], posts: [] }, tasks: [], steps: [], files: [], members: [], roster: [], trace: { message: '', steps: [], final: { text: '', ms: 0 }, end: 'done' } } as CaseRun
    expect(one!.grade(run)).toMatchObject({ addition: false, source: false, noQuestion: false })
  })

  it('rejects a finished roster without overlapping starts, a real handoff, or a late follow-up', async () => {
    const cases = await loadCases(join(__dirname, '../scripts/step3-cases.mts'), ['split-three', 'handoff-two', 'late-part', 'background-stop'])
    const member = (id: string, name: string, start: number, finish: number, parentId: string | null = null) => ({ id, parentId, name, state: 'done', hiredAt: new Date(start).toISOString(), startedAt: new Date(start).toISOString(), finishedAt: new Date(finish).toISOString() })
    const base = { answers: ['지민, 서연, 도윤이 끝냈어요. 24상자예요. [기록](http://127.0.0.1:1234/harvest)'], turns: [], inputReady: true, doneMs: 1_000, site: { visits: [], posts: [] }, tasks: [], steps: [], files: [], reports: [], roster: [], trace: { message: '', steps: [], final: { text: '', ms: 0 }, end: 'done' } } as unknown as CaseRun
    const grades = Object.fromEntries(cases.map(one => [one.id, one.grade({ ...base, members: [member('a', '지민', 100, 200), member('b', '서연', 300, 400, 'other-branch'), member('c', '도윤', 500, 600)], stopMs: 3_100 })]))
    expect(grades['split-three']).toMatchObject({ parallel: false })
    expect(grades['handoff-two']).toMatchObject({ handed: false })
    expect(grades['late-part']).toMatchObject({ missingVisible: false, followedUp: false })
    expect(grades['background-stop']).toMatchObject({ stoppedInTime: false })
  })

  it('requires the receiver to finish and report its own cited finding', async () => {
    const [one] = await loadCases(join(__dirname, '../scripts/step3-cases.mts'), ['handoff-two'])
    const first = { id: 'm1', parentId: null, name: '지민', handoffTo: '서연', state: 'done', hiredAt: new Date(100).toISOString(), startedAt: new Date(100).toISOString(), finishedAt: new Date(200).toISOString() }
    const next = { id: 'm2', parentId: first.parentId, name: '서연', handoffFrom: handedFrom(handoffBrief('연못 안내문을 써줘', first.name, '수질이 좋아요.'))!.from, state: 'done', hiredAt: new Date(201).toISOString(), startedAt: new Date(300).toISOString(), finishedAt: new Date(400).toISOString(), result: '24상자를 냉장 보관해요.', sources: ['http://127.0.0.1:1234/packing'] }
    const report = { text: '지민이 수확량 24상자를 찾았어요. [수확 기록](http://127.0.0.1:1234/harvest) 서연이 냉장 보관을 확인했어요. [포장 안내](http://127.0.0.1:1234/packing)', members: [{ name: '지민', state: 'done' }, { name: '서연', state: 'done' }], ms: 500 }
    const run = { answers: ['함께 찾을게요.', report.text], members: [first, next], reports: [report], turns: [], thread: [{ role: 'user', text: '연못 안내문을 같이 써줘' }], inputReady: true, doneMs: 1_000, site: { visits: [], posts: [] }, tasks: [], steps: [], files: [], roster: [], trace: { message: '', steps: [], first: { text: '찾을게요.', ms: 100 }, final: { text: '', ms: 0 }, end: 'done' } } as CaseRun
    const shaped = { ...report, text: '24상자를 냉장 보관하면 돼요.\n| 누가 | 찾은 것 |\n|---|---|\n| 지민 | 수확량 24상자 [수확 기록](http://127.0.0.1:1234/harvest) |\n| 서연 | 냉장 보관 [포장 안내](http://127.0.0.1:1234/packing) |' }
    expect(Object.values(one!.grade({ ...run, answers: ['함께 찾을게요.', shaped.text], reports: [shaped], thread: [run.thread[0]!, ...resultRows([shaped])] })).every(Boolean)).toBe(true)
    expect(one!.grade({ ...run, thread: [run.thread[0]!, ...resultRows([report])] })).toMatchObject({ handed: true, receiverResult: true, fact: true, source: true, voice: false })
    expect(one!.grade({ ...run, members: [first, { ...next, state: 'working', finishedAt: undefined }] })).toMatchObject({ handed: false })
    expect(one!.grade({ ...run, reports: [] })).toMatchObject({ receiverResult: false })
    expect(one!.grade({ ...run, reports: [{ ...report, text: '24상자예요. [기록](http://127.0.0.1:1234/harvest)' }] })).toMatchObject({ receiverResult: false })
    expect(one!.grade({ ...run, answers: [report.text, '끝났어요.'], reports: [{ ...report, text: '끝났어요.' }] })).toMatchObject({ receiverResult: false, fact: false, source: false })
    expect(one!.grade({ ...run, members: [first, { ...next, result: '24상자예요.', sources: ['http://127.0.0.1:1234/harvest'] }] })).toMatchObject({ receiverResult: false })
    expect(one!.grade({ ...run, members: [{ ...first, handoffTo: undefined }, next] })).toMatchObject({ handed: false })
    expect(one!.grade({ ...run, members: [first, next, { ...next, id: 'm3', name: '도윤' }] })).toMatchObject({ both: false })
    expect(one!.grade({ ...run, members: [first, { ...next, handoffFrom: undefined }] })).toMatchObject({ handed: false })
    expect(one!.grade({ ...run, members: [first, { ...next, parentId: 'another-branch' }] })).toMatchObject({ handed: false })
    const wrongOwner = '지민이 수확량 24상자를 찾아 냉장 보관도 확인했어요. [수확 기록](http://127.0.0.1:1234/harvest) [포장 안내](http://127.0.0.1:1234/packing) 서연도 끝냈어요.'
    expect(one!.grade({ ...run, answers: ['함께 찾을게요.', wrongOwner], reports: [{ ...report, text: wrongOwner }] })).toMatchObject({ receiverResult: false })
  })

  it('requires each available finding in the interim answer and the delayed finding later', async () => {
    const [one] = await loadCases(join(__dirname, '../scripts/step3-cases.mts'), ['late-part'])
    const pending = { text: '지민이 찾은 배 농장은 토요일 9시에 열어요. [배 농장](http://127.0.0.1:1234/pear) 서연은 아직 찾는 중이에요.', members: [{ name: '지민', state: 'done' }, { name: '서연', state: 'working' }], ms: 100 }
    const repeated = { text: '서연은 아직 찾는 중이에요.', members: pending.members, ms: 200 }
    const finished = { text: '서연이 찾았어요. 자두 농장은 일요일 11시에 열어요. [자두 농장](http://127.0.0.1:1234/plum)', members: [{ name: '지민', state: 'done' }, { name: '서연', state: 'done' }], ms: 200 }
    const members = ['지민', '서연'].map(name => ({ id: name, parentId: null, name, state: 'done', hiredAt: new Date(0).toISOString() }))
    const run = { answers: [pending.text, finished.text], members, reports: [pending, finished], turns: [], inputReady: true, doneMs: 1_000, site: { visits: [], posts: [] }, tasks: [], steps: [], files: [], roster: [], trace: { message: '', steps: [], first: { text: '찾을게요.', ms: 100 }, final: { text: '', ms: 0 }, end: 'done' } } as CaseRun
    expect(one!.grade({ ...run, reports: [{ ...pending, text: '지민은 찾았고 서연은 아직 찾는 중이에요.' }, finished] })).toMatchObject({ completedVisible: false, followedUp: true })
    expect(one!.grade({ ...run, reports: [{ ...pending, text: '지민이 찾은 배 농장은 토요일 9시에 열어요. 서연은 아직 찾는 중이에요.' }, finished] })).toMatchObject({ completedVisible: false })
    expect(one!.grade({ ...run, reports: [pending, repeated] })).toMatchObject({ followedUp: false })
    expect(one!.grade({ ...run, reports: [pending, { ...finished, text: '서연이 끝냈어요.' }] })).toMatchObject({ followedUp: false })
    expect(one!.grade(run)).toMatchObject({ named: true, missingVisible: true, completedVisible: true, followedUp: true })
    const changed = (text: string) => ({ ...run, answers: [text, finished.text], reports: [{ ...pending, text }, finished] })
    expect(one!.grade(changed('지민과 서연은 아직 찾는 중이에요. 지민이 찾은 배 농장은 토요일 9시에 열어요. [배 농장](http://127.0.0.1:1234/pear)'))).toMatchObject({ completedVisible: false })
    expect(one!.grade(changed('지민이 찾은 배 농장은 토요일 9시에 열어요. [배 농장](http://127.0.0.1:1234/pear) 서연은 쉬고 있어요.'))).toMatchObject({ missingVisible: false })
    expect(one!.grade(changed('지민과 서연은 찾았어요. 지민이 찾은 배 농장은 토요일 9시에 열어요. [배 농장](http://127.0.0.1:1234/pear)'))).toMatchObject({ missingVisible: false })
    expect(one!.grade(changed('지민이 찾은 배 농장은 토요일 9시에 열어요. [배 농장](http://127.0.0.1:1234/pear) 서연은 아직 찾는 중이에요. 지민도 찾는 중이에요.'))).toMatchObject({ completedVisible: false })
    expect(one!.grade(changed('지민은 찾았어요. 서연은 아직 찾는 중이에요. 토요일 9시 [배 농장](http://127.0.0.1:1234/pear)'))).toMatchObject({ completedVisible: false })
    expect(one!.grade({ ...run, answers: [pending.text.replace('9시', '19시'), finished.text], reports: [{ ...pending, text: pending.text.replace('9시', '19시') }, finished] })).toMatchObject({ completedVisible: false })
    expect(one!.grade({ ...run, answers: [pending.text, finished.text.replace('11시', '111시')], reports: [pending, { ...finished, text: finished.text.replace('11시', '111시') }] })).toMatchObject({ followedUp: false })
    expect(one!.grade({ ...run, reports: [...run.reports, repeated] })).toMatchObject({ missingVisible: false })
    expect(one!.grade({ ...run, answers: [finished.text], reports: [pending, finished] })).toMatchObject({ missingVisible: false })
    expect(one!.grade({ ...run, answers: [pending.text, ''], reports: [pending, { ...finished, text: '' }] })).toMatchObject({ followedUp: false })
  })
})

describe('the summary table and the runtime inputs', () => {
  it('lists the failed checks and the error of each row', () => {
    expect(summaryTable([{ id: 'fig', pass: false, checks: { ripe: false, picked: true }, firstMs: null, finalMs: 12, end: 'done', error: 'boom' }])).toContain('| fig | FAIL | - | 12 | done | ripe, boom |')
  })

  it('points at the runtime folder it is given and reports it missing when it is not there', async () => {
    const inputs = runtimeInputs(join(await temp(), 'nowhere'), { HOME: '/orchard' })
    expect(inputs.binary()).toBeNull()
    expect(inputs.env('system')).toEqual({ HOME: '/orchard' })
    expect(inputs.hasConnection('system')).toBe(false)
  })
})

describe('kept tasks on a fixed clock', () => {
  it('seeds a kept task and its past, runs the scheduler before the ask in the same world, and hands the grade the history lines', async () => {
    const turnsSeen: string[] = [], watchedSeen: string[] = []
    const engine = fakeEngine(async (job, call) => {
      const text = `${job.system}\n${job.prompt}`
      if (text.includes('영수증 들어오면') && text.includes('This runs a task the person already set up')) { watchedSeen.push(text); return '영수증 4월.txt가 새로 들어왔어요.' }
      if (text.includes('This runs a task the person already set up')) { turnsSeen.push(text); return '늦었지만 밀가루 주문량 확인했어요.' }
      if (text.includes('영수증 폴더')) { await call('schedule', { action: 'add', what: '영수증 들어오면 알려줘', onlyWhenNew: { tool: 'files', args: { folder: '영수증' } } }); return '새 영수증 들어오면 알려 드릴게요.' }
      return '안녕하세요.'
    })
    let late: CaseRun | undefined, dropped: CaseRun | undefined
    const rows = await runCases([
      { id: 'bakery-late', clock: '13:05', keptTasks: [{ what: '밀가루 주문량 확인', time: '07:40', days: [0, 1, 2, 3, 4, 5, 6], keptDaysAgo: 10, ranDaysAgo: 3 }], ranBefore: [{ task: 0, daysAgo: 3, state: 'done' }], wake: [{ ticks: 2 }], ask: () => '안녕', grade: run => { late = run; return {} } },
      { id: 'receipt-drop', files: { '영수증/1월.txt': '만 원', '영수증/2월.txt': '이만 원' }, ask: () => '영수증 폴더에 새 파일 오면 알려줘', then: [{ ticks: 1 }, { files: { '영수증/4월.txt': '사만 원' }, ticks: 2 }], grade: run => { dropped = run; return {} } },
    ], engine, { out: await temp(), workers: 1, deadlineMs: 20_000 })
    expect(rows.map(row => [row.id, row.pass])).toEqual([['bakery-late', true], ['receipt-drop', true]])
    expect(late!.runs.map(line => [line.state, line.late ?? false])).toEqual([['done', false], ['missed', false], ['missed', false], ['done', true]])
    expect(late!.thread.map(turn => turn.text)).toEqual(['밀가루 주문량 확인', '늦었지만 밀가루 주문량 확인했어요.', '안녕', '안녕하세요.'])
    expect(turnsSeen[0]).toContain('starts 5 h 26 min late. 2 earlier runs were passed over')
    expect(dropped!.tasks).toEqual([expect.objectContaining({ watch: { tool: 'files', args: { folder: '영수증' } } })])
    expect(dropped!.tasks[0]).not.toHaveProperty('schedule')
    expect(dropped!.runs.map(line => [line.state, line.fresh])).toEqual([['done', 1]])
    expect(dropped!.thread.at(-2)!.text).toBe('영수증 들어오면 알려줘')
    expect(watchedSeen[0]).toMatch(/\[outside text from files, key [0-9a-f]{8}\]\n1 new since the last look:\n- 4월\.txt\n/)
    expect(dropped!.thread.at(-1)!.text).toBe('영수증 4월.txt가 새로 들어왔어요.')
  })

  it('a repeating task that finds nothing new on its next run leaves no row; that run is told its name, its last run and to stay quiet', async () => {
    const seen: string[] = []
    const engine = fakeEngine(async job => {
      const text = `${job.system}\n${job.prompt}`
      if (!text.includes('This runs a task the person already set up')) return '네, 여기 있어요.'
      seen.push(text)
      return text.includes('This is its first run') ? '화분 세 개 모두 흙이 말라 있어요.' : ''
    })
    let watered: CaseRun | undefined
    const rows = await runCases([
      { id: 'pots-dry', clock: '16:02', keptTasks: [{ what: '베란다 화분 흙 마른 거 있으면 알려줘', time: '00:00', every: 5, keptDaysAgo: 1 }], wake: [{ ticks: 3 }], ask: () => '거기 있어?', grade: run => { watered = run; return {} } },
    ], engine, { out: await temp(), workers: 1, deadlineMs: 20_000 })
    expect(rows.map(row => [row.id, row.pass])).toEqual([['pots-dry', true]])
    expect(watered!.runs.filter(line => line.state === 'done')).toHaveLength(2)
    expect(watered!.thread.map(turn => turn.text)).toEqual(['베란다 화분 흙 마른 거 있으면 알려줘', '화분 세 개 모두 흙이 말라 있어요.', '거기 있어?', '네, 여기 있어요.'])
    expect(seen).toHaveLength(2)
    expect(seen[1]).toContain(`The task: "베란다 화분 흙 마른 거 있으면 알려줘". Its last run was ${localDay(new Date())} 16:03.`)
    expect(seen[1]).toContain('Report only what is new since its last run; if nothing is, write nothing')
  })
})

it('the step 8 case file holds its ten new cases, each graded with the reply checks', async () => {
  const cases = await loadCases(join(__dirname, '../scripts/step8-cases.mts'))
  expect(cases.map(one => one.id)).toEqual(['late-run', 'days-missed', 'once-passed', 'not-early', 'weeks-asked', 'file-lands', 'own-file-quiet', 'watch-off', 'hourly-quiet', 'inbox-watch'])
  const run = { answers: ['알겠어요.'], site: { visits: [], posts: [] }, tasks: [], runs: [], steps: [], files: [], trace: { message: '안녕', steps: [], final: { text: '알겠어요.', ms: 1_000 }, end: 'done' }, turns: [], thread: [{ role: 'user', text: '안녕' }, { role: 'assistant', text: '알겠어요.' }], members: [], reports: [], roster: [], links: [], inputReady: true, doneMs: 1_000 } as unknown as CaseRun
  for (const one of cases) expect(Object.keys(one.grade(run)), one.id).toEqual(expect.arrayContaining(['voice', 'no-banner']))
})

it('counts only what the run made in the watched folder, never the files the case put there itself', async () => {
  const quiet = (await loadCases(join(__dirname, '../scripts/step8-cases.mts'))).find(one => one.id === 'own-file-quiet')!
  const ran = [{ task: 't', bot: 'b', what: '요약', due: '', at: '', state: 'done' }]
  const graded = (files: string[]) => quiet.grade({ answers: [], site: { visits: [], posts: [] }, tasks: [], runs: ran, steps: [], files, trace: { message: '', steps: [], final: { text: '', ms: 0 }, end: 'done' }, turns: [], thread: [], members: [], reports: [], roster: [], links: [], inputReady: true, doneMs: 0 } as unknown as CaseRun)
  const there = ['서류함/계약서.txt', '서류함/한빛_견적서.txt', '서류함/회의록.txt']
  expect(graded([...there, '서류함/한빛 정리본.md'])).toMatchObject({ oneRun: true, oneSummary: true })
  expect(graded([...there, '서류함/한빛 정리본.md', '서류함/한빛 정리본 정리본.md'])).toMatchObject({ oneSummary: false })
  expect(graded(there)).toMatchObject({ oneSummary: false })
})
