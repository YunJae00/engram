import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { continuationPrompt, runBot, type AgentTool, type DelegatedTask, type Engine, type TeamMember, type ToolSessionJob } from 'core'
import { fakeClock } from './helpers/fake-clock.js'
import { readCard } from '../../../packages/core/test/result-card.js'
import { ownWork } from './helpers/own-work.js'

beforeEach(() => { fakeClock() })

vi.mock('electron', () => ({ app: { getPath: () => '', getVersion: () => '0', isPackaged: false, on: vi.fn(), whenReady: () => new Promise(() => undefined) }, BrowserWindow: { getAllWindows: () => [] }, dialog: {}, ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn() }, shell: {}, net: {}, nativeImage: {}, screen: {}, session: {}, powerMonitor: { on: vi.fn() }, Menu: {}, Notification: class {}, clipboard: {}, safeStorage: {}, systemPreferences: {}, webContents: {} }))

const { finishProgress } = await import('../src/main/conversation-progress.js')
const { answer, openWorld } = await import('../src/main/answer.js')
const { withFiles } = await import('../src/main/native-tools.js')

const DRAFT = [
  '등대는 토요일 오전 9시에 열어요 [1]. [항만 안내소](https://harbor.example/lighthouse?day=sat&gate=(north))',
  '',
  '---',
  '',
  '| 요일 | 여는 시간 | 출처 |',
  '|---|---|---|',
  '| 토 | 09:00 | [개방 공지](https://harbor.example/notice/41) |',
  '| 일 | 10:30 | [2] |',
  '',
  '입장은 무료예요.',
].join('\n')

const brain = (script: (job: ToolSessionJob) => Promise<string>): Engine => ({
  id: 'mock',
  detect: async () => ({ installed: true, loggedIn: true }),
  run: async function* () { yield { type: 'result', text: '' } },
  runTools: async (job: ToolSessionJob) => ({ answer: await script(job) }),
}) as unknown as Engine

const stored = (answer: string): string => finishProgress('bot-lighthouse', answer)
const tool = (name: string, run: AgentTool['run']): AgentTool => ({ name, description: name, argsSchema: { type: 'object', properties: {} }, acts: name === 'word_write', run })
const ipc = readFileSync(new URL('../src/main/ipc.ts', import.meta.url), 'utf8')

describe('what the model wrote is what the thread stores, in every lane', () => {
  it('plain turn: the streamed draft, the turn answer and the stored message are the same bytes', async () => {
    const streamed: string[] = []
    const result = await runBot({ engine: brain(async job => { for (const piece of DRAFT.match(/[^]{1,7}/g)!) job.onToken?.(piece); return DRAFT }), workdir: '.', tools: [] }, '등대 주말 개방 시간 알려줘', { guided: false, short: true, onToken: text => { streamed.push(text) } })
    expect(streamed.join('')).toBe(DRAFT)
    expect(result.answer).toBe(DRAFT)
    expect(stored(result.answer)).toBe(DRAFT)
    expect(result.files ?? []).toEqual([])
  })

  it('lookup: after the model\'s own search on the full menu the draft is posted as written, with the links the model wrote and no others', async () => {
    const asked: string[] = []
    const search = tool('search_web', async args => { asked.push(String(args['query'])); return 'results for "등대 개방" at https://search.example/?q=lighthouse\n- 개방 공지 — https://harbor.example/notice/41\n- 섬 여행 후기 — https://blog.example/trip' })
    const menu: string[] = []
    const root = await mkdtemp(join(tmpdir(), 'one-writer-'))
    const engine = brain(async job => { menu.push(...job.tools.map(one => one.name)); await job.tools.find(one => one.name === 'search_web')!.run({ query: '등대 개방 시간' }); return DRAFT })
    const { result } = await answer(await openWorld(root, engine), '섬 등대 이번 토요일에 몇 시에 문 여는지 좀 찾아봐', { tools: [search, tool('team', async () => 'offered')] }).finally(() => rm(root, { recursive: true, force: true }))
    if (!result) throw new Error('no result')
    expect(asked).toEqual(['등대 개방 시간'])
    expect(menu).toEqual(expect.arrayContaining(['search_web', 'team']))
    expect(result.answer).toBe(DRAFT)
    expect(stored(result.answer)).toBe(DRAFT)
    expect(result.answer).not.toContain('blog.example')
    expect(result.answer).not.toContain('search.example')
  })

  it('a build: the lead hands the file to its own part, which makes it by its own call on the build menu; its reply after the build is the part\'s result as written, and the file travels beside it as one card', async () => {
    const id = '5f0c1a2b-aaaa-bbbb-cccc-0123456789ab-등대 안내문.docx'
    const build = tool('word_write', async () => JSON.stringify({ artifact: id, markdownLink: `[등대 안내문.docx](engram-artifact:${encodeURIComponent(id)})`, completeReadback: true }))
    const jobs: ToolSessionJob[] = []
    const root = await mkdtemp(join(tmpdir(), 'one-writer-'))
    const engine = brain(async job => {
      jobs.push(job)
      const handOff = job.tools.find(one => one.name === 'build')
      if (handOff) { await Promise.resolve(handOff.run({ what: '등대 안내문 문서' })).catch(() => undefined); return '' }
      await job.tools.find(one => one.name === 'word_write')!.run({ title: '등대 안내문' })
      return DRAFT
    })
    const world = await openWorld(root, engine), work = await ownWork(world, '등대 안내문을 문서 파일로 써줘', [build, tool('search_web', async () => 'unused')])
    await answer(world, '등대 안내문을 문서 파일로 써줘', { tools: [build, tool('search_web', async () => 'unused'), work.build] })
    const made = await work.part().finally(() => rm(root, { recursive: true, force: true }))
    expect(jobs).toHaveLength(2)
    expect(jobs[0]!.tools.map(one => one.name)).toEqual(['search_web', 'build'])
    expect(jobs[1]!.tools.map(one => one.name)).toEqual(expect.arrayContaining(['word_write', 'search_web']))
    expect(jobs.map(one => one.tier)).toEqual(['small', 'big'])
    expect(made.result).toBe(DRAFT)
    expect(stored(made.result!)).toBe(DRAFT)
    expect(made.result).not.toContain('engram-artifact:')
    expect(made.cards).toEqual([{ name: '등대 안내문.docx', href: encodeURIComponent(id) }])
    expect(withFiles(made.result!, made.cards)).toBe(`${DRAFT}\n\n[등대 안내문.docx](engram-artifact:${encodeURIComponent(id)})`)
  })

  it('team result: the lead step is handed every teammate\'s words and sources, and its draft is posted as written', async () => {
    const part = (id: string, role: string, more: Partial<TeamMember>): TeamMember => ({ id, parentId: null, depth: 1, role, brief: `${role} 몫`, botId: `bot-${id}`, lookup: true, background: true, state: 'done', sessionKey: `team-t-${id}`, hiredAt: new Date(0).toISOString(), ...more })
    const task = { id: 't', botId: 'lead', goal: '등대랑 방파제 개방 시간 알아봐줘', state: 'running', createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(), log: [], team: { hires: 3, maxHires: 8, maxDepth: 3, big: false, members: [
      part('m1', '가람', { title: '등대', result: '등대는 토요일 9시에 열어요. https://harbor.example/notice/41', sources: ['https://harbor.example/notice/41'] }),
      part('m2', '나래', { title: '방파제', result: '방파제 산책로는 공사로 닫혀 있어요.', sources: ['https://harbor.example/works'] }),
      part('m3', '다온', { title: '유람선', state: 'working' }),
    ] } } as unknown as DelegatedTask
    const card = continuationPrompt(task, 'report')
    expect(readCard(card).parts).toEqual([
      { who: '가람', part: '등대', state: 'done', result: '등대는 토요일 9시에 열어요. https://harbor.example/notice/41', sources: ['https://harbor.example/notice/41'] },
      { who: '나래', part: '방파제', state: 'done', result: '방파제 산책로는 공사로 닫혀 있어요.', sources: ['https://harbor.example/works'] },
      { who: '다온', part: '유람선', state: 'working' },
    ])
    let seen = ''
    const result = await runBot({ engine: brain(async job => { seen = `${job.system}\n${job.prompt}`; return DRAFT }), workdir: '.', tools: [] }, card, { guided: false, modelHint: 'smart' })
    for (const words of ['등대는 토요일 9시에 열어요.', 'https://harbor.example/notice/41', '방파제 산책로는 공사로 닫혀 있어요.', 'https://harbor.example/works', '다온']) expect(seen).toContain(words)
    expect(result.answer).toBe(DRAFT)
    expect(stored(result.answer)).toBe(DRAFT)
  })

  it('a stop after the first text keeps the streamed words as the turn\'s final text', async () => {
    const root = await mkdtemp(join(tmpdir(), 'one-writer-'))
    const stop = new AbortController()
    const engine = brain(job => new Promise(resolve => setTimeout(() => { job.onToken?.('창고 두 곳 재고는 맞아요. '); job.onToken?.('세 번째 창고 보는 중이에요'); setTimeout(() => stop.abort(), 20); job.signal?.addEventListener('abort', () => resolve(''), { once: true }) }, 10)))
    const { trace } = await answer(await openWorld(root, engine), '창고 세 곳 재고 숫자 맞는지 봐줘', { signal: stop.signal, tools: [] }).finally(() => rm(root, { recursive: true, force: true }))
    expect(trace.end).toBe('stop')
    expect(trace.final.text).toBe('창고 두 곳 재고는 맞아요. 세 번째 창고 보는 중이에요')
  })

  it('a session that streamed its answer but returned no text ends with the streamed words, not with nothing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'one-writer-'))
    const engine = brain(async job => { await new Promise(go => setTimeout(go, 10)); job.onToken?.('회의실 B는 목요일 오후 3시가 비어 있어요.'); return '' })
    const { trace, result } = await answer(await openWorld(root, engine), '목요일에 회의실 B 빈 시간 있어?', { tools: [] }).finally(() => rm(root, { recursive: true, force: true }))
    expect(trace.end).toBe('done')
    expect(result?.answer).toBe('회의실 B는 목요일 오후 3시가 비어 있어요.')
    expect(trace.final.text).toBe(result?.answer)
  })

  it('the chat turn delivers the model step\'s answer as written, then does its bookkeeping where an error cannot reach the answer', () => {
    const from = ipc.indexOf('const ran = await answer({')
    const turn = ipc.slice(from, ipc.indexOf('    } catch (err) {', from))
    expect(turn.length).toBeGreaterThan(1000)
    expect(turn).not.toMatch(/result\.answer\s*=[^=]/)
    expect(turn).toContain('await deliverAnswer(result.answer, result.asked ? result.options : [], result.files)')
    const before = turn.slice(0, turn.indexOf('afterAnswer = async () => {')), after = turn.slice(turn.indexOf('afterAnswer = async () => {'))
    expect(before).toContain('await deliverAnswer(')
    for (const step of ['recordSkillUse(', 'markRoutineRun(', 'record.end(', 'recordBotSites(', 'rememberTurn(']) {
      expect(after).toContain(step)
      expect(before).not.toContain(step)
    }
    const tail = ipc.slice(ipc.indexOf('    } catch (err) {', from))
    expect(tail.indexOf("await afterAnswer?.().catch(error => flog('chat-after-answer', error))")).toBeGreaterThan(tail.indexOf('    } finally {'))
    expect(ipc).not.toContain('answerDelivered')
    expect(ipc).toContain('const cleaned = finishProgress(channel, rawText)')
    expect(ipc).toContain("await appendBotTurn(paths, bot.id, { role: 'assistant', text: cleaned,")
    expect(ipc).toContain('context: () => ({ attachments: attachments.context')
    expect(ipc).not.toMatch(/\.replace\([^\n]*result\.answer|result\.answer\.replace\(/)
  })

  it('a hidden task turn writes no failure text of its own: it hands every failure to the task, which alone knows whether an answer was already delivered', () => {
    const from = ipc.indexOf('const ran = await answer({')
    const caught = ipc.slice(ipc.indexOf('    } catch (err) {', from), ipc.indexOf('    } finally {', from))
    const quiet = caught.indexOf('if (turn) {')
    expect(quiet).toBeGreaterThan(0)
    expect(caught.slice(quiet, caught.indexOf('\n', quiet))).toContain('throw err')
    for (const text of ['deliverAnswer(', 'appendBotTurn(', "type: 'chat:error'"]) expect(caught.indexOf(text)).toBeGreaterThan(quiet)
    expect(ipc).toContain("} else if (!turn) throw new EngineCallError(EMPTY_REPLY, 'crash')")
    expect(ipc).not.toMatch(/turn\?\.verification|held: true/)
  })

  it('a hidden task turn that finds the AI signed out or limited before it starts hands that to the task and writes nothing itself', () => {
    const early = ipc.slice(ipc.indexOf("if (!engine || isLimited(engine.id, channel)) {"))
    const first = early.slice(early.indexOf('\n') + 1, early.indexOf('\n', early.indexOf('\n') + 1))
    expect(first).toBe('      if (turn) throw engine ? new QuotaError() : new AuthError()')
  })

  it('the stop line has one writer: the room\'s stopper, after the stopped turn has ended, whatever phase that turn was in', () => {
    expect(ipc).toContain("const stopLane = stopper(paths, {")
    expect(ipc).toContain("  const stopChat = async (channel?: string): Promise<void> => {\n    await stopLane(channel)\n    voice.stopped(channel)\n  }\n")
    for (const gone of ['stopTurn', 'stopLine(', 'stopLines', 'deliverStop']) expect(ipc).not.toContain(gone)
    expect(ipc.match(/if \(signal\.aborted\) return\n/g)?.length).toBeGreaterThanOrEqual(2)
  })

  it('a hidden task turn that finds computer access unavailable hands that to the task and writes nothing itself', () => {
    expect(ipc).toContain("catch (error) { if (turn?.quiet) throw error; broadcast({ type: 'chat:error', channel,")
  })

  it('an aborted turn ends with the stop line or nothing, never an empty finished bubble, a group member that passes only has its typing row closed, and no held draft is dropped from the screen', () => {
    expect(ipc.match(/type: 'chat:done', channel, text: ''/g)).toEqual(["type: 'chat:done', channel, text: ''", "type: 'chat:done', channel, text: ''"])
    expect(ipc).toContain("      if (ran.passed && !signal.aborted) broadcast({ type: 'chat:done', channel, text: '' })\n")
    expect(ipc).toContain("} else if (!turn && ran.first !== undefined) {\n        answering.delete(channel)\n        broadcast({ type: 'chat:done', channel, text: '' })\n")
    for (const gone of ['answerOnly', 'holdTaskResult', 'dropHeldDraft', 'Not verified as complete.', 'keepStopMark', 'noteStopped']) expect(ipc).not.toContain(gone)
  })
})
