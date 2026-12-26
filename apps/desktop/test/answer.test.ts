import { readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentTool, Engine, ToolSessionJob } from 'core'
import { answer, openWorld } from '../src/main/answer.js'

const KOREAN_THREAD = roomLine('Korean')
import { SPEAK_RULE, roomLine } from '../../../packages/core/src/prompt.js'
import { PERSON_MEMORY, recordFacts } from '../../../packages/core/src/bot-memory.js'
import { createBot, updateBot } from '../../../packages/core/src/bots.js'
import { changeRooms, newRoom } from '../../../packages/core/src/group-rooms.js'
import { calendarLine } from '../../../packages/core/src/team-hire-tools.js'
import { appTurn, continuationPrompt, type DelegatedTask } from '../../../packages/core/src/delegated-tasks.js'
import { fakeClock } from './helpers/fake-clock.js'
import { ownWork } from './helpers/own-work.js'

beforeEach(() => { fakeClock() })

const scratch: string[] = []
const temp = async () => { const dir = await mkdtemp(join(tmpdir(), 'answer-test-')); scratch.push(dir); return dir }
afterEach(async () => { await Promise.all(scratch.splice(0).map(dir => rm(dir, { recursive: true, force: true }))) })

const wait = (ms: number) => new Promise(done => setTimeout(done, ms))
const fake = (lead: (job: ToolSessionJob) => Promise<string>): Engine => ({
  id: 'mock',
  desktopToolIsolation: true,
  detect: async () => ({ installed: true, loggedIn: true }),
  run: async function* () { yield { type: 'result', text: '' } },
  runTools: async (job: ToolSessionJob) => ({ answer: await lead(job) }),
}) as unknown as Engine

describe('answer is the one entry the app and the runner share', () => {
  it('hands the app\'s persona, memory, history, notes and tool list to the engine call', async () => {
    let told = '', menu: string[] = []
    const engine = fake(async job => { told = [job.system, job.opening, job.prompt].join('\n'); menu = job.tools.map(tool => tool.name); return '반납일은 금요일이에요.' })
    const shelf: AgentTool = { name: 'read_note', description: 'finds a book on the shelf', argsSchema: { type: 'object' }, acts: false, run: async () => '3층 서가' }
    const world = { ...await openWorld(await temp(), engine), history: [{ role: 'user' as const, text: '지난주에 빌린 책은 "바다의 지도"야' }, { role: 'assistant' as const, text: '"바다의 지도" 기억할게요.' }] }
    const { trace, result } = await answer(world, '그 책 반납일 언제야?', { tools: [shelf], persona: { who: 'You are 하람, the reading-room helper.', rule: '' }, memory: 'The person reads on the 3rd floor.', context: () => ({ turn: 'The library closes at 9.' }) })
    expect(told).toContain('하람, the reading-room helper')
    expect(told).toContain('The person reads on the 3rd floor.')
    expect(told).toContain('바다의 지도')
    expect(told).toContain('The library closes at 9.')
    expect(menu).toEqual(['read_note'])
    expect(result?.answer).toBe('반납일은 금요일이에요.')
    expect(trace.final.text).toBe('반납일은 금요일이에요.')
  })

  it('a teammate working a part gets its own persona and task and nothing of the lead: no lead notes, remembered facts, calendar, shell or extra tools', async () => {
    let job: ToolSessionJob | undefined
    const engine = fake(async seen => { job = seen; return '' })
    const shelf: AgentTool = { name: 'read_note', description: 'finds a seed packet', argsSchema: { type: 'object' }, acts: false, run: async () => '2번 서랍' }
    const world = await openWorld(await temp(), engine)
    await recordFacts(world.paths, PERSON_MEMORY, ['베란다에서 토마토를 키운다'])
    const task = 'Your part:\n토마토 씨앗 파종 시기 찾기'
    await answer(world, task, { internal: true, role: 'teammate', teammate: { who: 'You are 솔, seeds, on this person\'s team.', rule: 'Hand back what you found.' }, tools: [shelf], context: () => ({ turn: 'Greenhouse closes at 6.' }) })
    expect(job!.system.split('\n')[0]).toBe('You are 솔, seeds, on this person\'s team.')
    expect(job!.system).toContain('Hand back what you found.')
    expect(job!.system).not.toContain(SPEAK_RULE)
    expect(job!.prompt).toBe(`Task: ${task}`)
    expect(job!.tools.map(tool => tool.name)).toEqual(['read_note'])
    expect(job!.native).toBeUndefined()
  })

  it('tells the lead the thread is Korean on every step of a Korean thread, in the turn\'s notes and not in the rules, and says nothing for another language', async () => {
    const seen: ToolSessionJob[] = []
    const engine = fake(async job => { seen.push(job); return '네.' })
    await answer(await openWorld(await temp(), engine), '옥상 텃밭 물 주는 요일 정해줘', { tools: [] })
    await answer(await openWorld(await temp(), engine), 'Pick a day to water the roof garden', { tools: [] })
    const quiet = { ...await openWorld(await temp(), engine), history: [{ role: 'user' as const, text: '모종 12개 샀어' }, { role: 'assistant' as const, text: '기억해 둘게요.' }] }
    await answer(quiet, '12 + 30?', { tools: [] })
    await answer(quiet, 'Continue the unfinished part and hand over the link.', { tools: [], internal: true })
    expect(seen.map(job => job.prompt.includes(KOREAN_THREAD))).toEqual([true, false, true, true])
    expect(seen.some(job => job.system.includes(KOREAN_THREAD))).toBe(false)
    expect(seen[0]!.system).toBe(seen[1]!.system)
  })

  it('a turn the app starts by itself gets the same calendar, year rule and thread language as a turn the person starts, and its note says the person wrote nothing new', async () => {
    const seen: ToolSessionJob[] = []
    const engine = fake(async job => { seen.push(job); return '네.' })
    const world = { ...await openWorld(await temp(), engine), history: [{ role: 'user' as const, text: '3월 4일 부두 야간 개방 여부 확인해 둬' }, { role: 'assistant' as const, text: '확인해 볼게요.' }] }
    const note = continuationPrompt({ id: 't1', goal: '부두 야간 개방', botId: 'b1', state: 'running', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [] } as unknown as DelegatedTask, 'restart')
    await answer(world, '그거 어떻게 됐어?', { tools: [] })
    await answer(world, note, { tools: [], internal: true })
    expect(seen).toHaveLength(2)
    for (const job of seen) {
      expect(job.prompt).toContain(calendarLine())
      expect(job.prompt).toContain('A yearless day is ahead')
      expect(job.prompt).toContain(KOREAN_THREAD)
    }
    expect(seen[1]!.prompt).toContain(appTurn('부두 야간 개방'))
  })

  it('the lead\'s own first sentence is the first text: one model call, let out once it runs past that sentence, and the lead is told of no line sent for it', async () => {
    let told = ''
    const tokens: string[] = []
    const engine = fake(async job => { told = job.system + job.opening + job.prompt; job.onToken?.('대출 기록부터 볼게요.\n'); await wait(30); job.onToken?.('반납일은 금요일이에요.'); return '대출 기록부터 볼게요.\n반납일은 금요일이에요.' })
    const { trace } = await answer(await openWorld(await temp(), engine), '빌린 책 반납일 언제야?', { onToken: text => { tokens.push(text) } })
    expect(trace.first?.text).toBe('대출 기록부터 볼게요.')
    expect(tokens).toEqual(['대출 기록부터 볼게요.\n반납일은 금요일이에요.'])
    expect(told).not.toContain('already sent')
    expect(told).toContain('빌린 책 반납일 언제야?')
    expect(trace.final.text).toBe('대출 기록부터 볼게요.\n반납일은 금요일이에요.')
  })

  it('a telling is answered by the lead in one step, with the person\'s words as the task', async () => {
    let told = ''
    const lead = vi.fn(async (job: ToolSessionJob) => { told = job.system + job.opening + job.prompt; return '모레 연차시군요.' })
    const { trace } = await answer(await openWorld(await temp(), fake(lead)), '나 모레 하루 연차 냈어')
    expect(lead).toHaveBeenCalledOnce()
    expect(trace.first?.text).toBe('모레 연차시군요.')
    expect(told).toContain('나 모레 하루 연차 냈어')
  })

  it('starts the lead at once, with no other model call waited for first', async () => {
    let startedAt = 0
    const begun = performance.now()
    const engine = fake(async () => { startedAt = performance.now() - begun; return '열람실은 밤 9시까지예요.' })
    const { trace } = await answer(await openWorld(await temp(), engine), '열람실 몇 시까지 열어?')
    expect(startedAt).toBeLessThan(140)
    expect(trace.first?.text).toBe('열람실은 밤 9시까지예요.')
    expect(trace.final.text).toBe('열람실은 밤 9시까지예요.')
  })

  it('shows no host line while a slow lead thinks; its own words are the first text', async () => {
    const tokens: string[] = []
    const engine = fake(async job => { await wait(300); job.onToken?.('신간은 세 권이에요.'); return '신간은 세 권이에요.' })
    const { trace } = await answer(await openWorld(await temp(), engine), '이번 주 신간 몇 권이야?', { onToken: text => { tokens.push(text) } })
    expect(tokens).toEqual(['신간은 세 권이에요.'])
    expect(trace.first?.text).toBe('신간은 세 권이에요.')
    expect(trace.first!.ms).toBeGreaterThanOrEqual(290)
  })

  it('a greeting of one sentence is let out whole when the step ends, as the first text', async () => {
    const engine = fake(async job => { await wait(30); job.onToken?.('반가워요, 좋은 아침이에요.'); await wait(30); return '반가워요, 좋은 아침이에요.' })
    const tokens: string[] = []
    const { trace } = await answer(await openWorld(await temp(), engine), '사서님 안녕하세요', { onToken: text => { tokens.push(text) } })
    expect(tokens).toEqual(['반가워요, 좋은 아침이에요.'])
    expect(trace.first?.text).toBe('반가워요, 좋은 아침이에요.')
    expect(trace.first!.ms).toBeLessThanOrEqual(trace.final.ms)
  })

  it('a common-knowledge question is one lead step on the small tier, and the lead\'s words are the answer', async () => {
    const tiers: unknown[] = []
    const lead = vi.fn(async (job: ToolSessionJob) => { tiers.push(job.tier); return '한 시간은 3,600초예요. 하루면 86,400초고요.' })
    const { result, trace } = await answer(await openWorld(await temp(), fake(lead)), '1시간이 몇 초인지 궁금해')
    expect(lead).toHaveBeenCalledOnce()
    expect(tiers).toEqual(['small'])
    expect(result?.answer).toBe('한 시간은 3,600초예요. 하루면 86,400초고요.')
    expect(trace.final.text).toBe('한 시간은 3,600초예요. 하루면 86,400초고요.')
  })

  it('a long earlier conversation reaches the lead itself, which reads it for a recall', async () => {
    const told: string[] = []
    const engine = fake(async job => { told.push([job.system, job.opening, job.prompt].join('\n')); return '코트는 화요일에 찾으시면 돼요.' })
    const earlier = Array.from({ length: 40 }, (_, index) => [{ role: 'user' as const, text: `세탁소 메모 ${index}: 코트는 화요일에 찾기로 했어` }, { role: 'assistant' as const, text: '알겠어요.' }]).flat()
    await answer({ ...await openWorld(await temp(), engine), history: earlier }, '코트 언제 찾으러 가면 돼?')
    expect(told).toHaveLength(1)
    expect(told[0]).toContain('세탁소 메모 39: 코트는 화요일에 찾기로 했어')
  })

  it('a first line the lead streams before a tool call stays the first text, and the thread keeps it apart from the answer', async () => {
    const engine = fake(async job => { job.onToken?.('신간 목록부터 볼게요.'); job.onReset?.(); job.onToken?.('신간은 세 권이에요.'); return '신간은 세 권이에요.' })
    const world = await openWorld(await temp(), engine)
    const { trace } = await answer(world, '이번 주 들어온 신간 몇 권이야')
    expect(trace.first?.text).toBe('신간 목록부터 볼게요.')
    expect(world.history.filter(turn => turn.role === 'assistant').map(turn => turn.text)).toEqual(['신간 목록부터 볼게요.', '신간은 세 권이에요.'])
  })

  it('after the first line the answer streams once it runs past one sentence, and a short line a later tool call follows is never let out and reaches no step line', async () => {
    const engine = fake(async job => {
      job.onToken?.('창고 재고표부터 열어볼게요.'); job.onReset?.('read_file')
      job.onToken?.('표에 빈 칸이 있어서 '); job.onToken?.('지난달 것도 볼게요.'); job.onReset?.('read_file')
      for (const piece of ['우산은 ', '42개 남았어요. ', '[재고표](https://stock.example/umbrella)']) job.onToken?.(piece)
      return '우산은 42개 남았어요. [재고표](https://stock.example/umbrella)'
    })
    const streamed: string[] = [], kept: string[] = [], steps: string[] = []
    const { trace } = await answer(await openWorld(await temp(), engine), '우산 재고 몇 개 남았지?', { onFirst: async text => { kept.push(text) }, onToken: text => { streamed.push(text) }, onStep: line => { steps.push(line) } })
    expect(kept).toEqual(['창고 재고표부터 열어볼게요.'])
    expect(streamed).toEqual(['우산은 42개 남았어요. [재고표](https://stock.example/umbrella)'])
    expect(steps).toEqual([])
    expect(streamed.join('')).toBe(trace.final.text)
  })

  it('a sentence written before a tool that settles at once is no bubble: it is never let out and the final text is the turn\'s one row; before a reading tool it is the first bubble', async () => {
    const quick = (tool: string) => fake(async job => {
      job.onToken?.('격주 목요일 낮으로 잡아 둘게요.'); job.onReset?.(tool)
      job.onToken?.('격주 목요일 낮 열두 시 반에 재활용 내놓으라고 알려 드릴게요.')
      return '격주 목요일 낮 열두 시 반에 재활용 내놓으라고 알려 드릴게요.'
    })
    for (const tool of ['schedule', 'team', 'keep_in_mind', 'room', 'friend']) {
      const kept: string[] = [], streamed: string[] = []
      const world = await openWorld(await temp(), quick(tool))
      const done = await answer(world, '격주 목요일 낮마다 재활용 내놓으라고 알려줘', { onFirst: async text => { kept.push(text) }, onToken: text => { streamed.push(text) } })
      expect(kept, tool).toEqual([])
      expect(done.first, tool).toBeUndefined()
      expect(streamed, tool).toEqual(['격주 목요일 낮 열두 시 반에 재활용 내놓으라고 알려 드릴게요.'])
      expect(world.history.filter(row => row.role === 'assistant').map(row => row.text), tool).toEqual(['격주 목요일 낮 열두 시 반에 재활용 내놓으라고 알려 드릴게요.'])
    }
    const kept: string[] = []
    const world = await openWorld(await temp(), quick('search_web'))
    const done = await answer(world, '격주 목요일 낮마다 재활용 내놓으라고 알려줘', { onFirst: async text => { kept.push(text) } })
    expect(kept).toEqual(['격주 목요일 낮으로 잡아 둘게요.'])
    expect(done.first).toBe('격주 목요일 낮으로 잡아 둘게요.')
    expect(world.history.filter(row => row.role === 'assistant').map(row => row.text)).toEqual(['격주 목요일 낮으로 잡아 둘게요.', '격주 목요일 낮 열두 시 반에 재활용 내놓으라고 알려 드릴게요.'])
  })

  it('an engine that ends its sentence before it names the tool gets the same rule: held until the tool is known, a bubble before a command or a reading tool, none before a tool that settles at once', async () => {
    const said = (then: (job: ToolSessionJob) => void) => fake(async job => { job.onToken?.('창고 열쇠 위치부터 볼게요.'); job.onReset?.(); then(job); job.onToken?.('열쇠는 2번 서랍에 있어요.'); return '열쇠는 2번 서랍에 있어요.' })
    const firsts = async (then: (job: ToolSessionJob) => void): Promise<string[]> => { const kept: string[] = []; await answer(await openWorld(await temp(), said(then)), '창고 열쇠 어디 있지?', { onFirst: async text => { kept.push(text) } }); return kept }
    expect(await firsts(job => job.onReset?.('keep_in_mind'))).toEqual([])
    expect(await firsts(job => job.onReset?.('read_file'))).toEqual(['창고 열쇠 위치부터 볼게요.'])
    expect(await firsts(job => job.onReset?.())).toEqual(['창고 열쇠 위치부터 볼게요.'])
    expect(await firsts(() => undefined)).toEqual(['창고 열쇠 위치부터 볼게요.'])
    expect(await firsts(job => { job.onReset?.('schedule'); job.onReset?.('open_page') })).toEqual(['창고 열쇠 위치부터 볼게요.'])
  })

  it('hands a failed lead step back as the failure, with the trace kept', async () => {
    const engine = fake(async () => { throw new Error('서가 정리 중') })
    const { trace, result, failure } = await answer(await openWorld(await temp(), engine), '신간 목록 보여줘')
    expect(result).toBeUndefined()
    expect(failure).toBeInstanceOf(Error)
    expect(trace.error).toBe('서가 정리 중')
  })

  it('gives a lookup ask the same menu and call shape as any other ask, and runs no search before the model', async () => {
    const jobs: { tools: string[]; maxCalls: number; tier?: string; effort?: string; searchedBefore: number }[] = []
    let searches = 0
    const engine = fake(async job => { jobs.push({ tools: job.tools.map(tool => tool.name), maxCalls: job.maxCalls, ...(job.tier ? { tier: job.tier } : {}), ...(job.effort ? { effort: job.effort } : {}), searchedBefore: searches }); return '알아봤어요.' })
    const search: AgentTool = { name: 'search_web', description: 'searches the web', argsSchema: { type: 'object' }, acts: false, run: async () => { searches++; return 'results for "x"\n1. x' } }
    const open: AgentTool = { name: 'open_page', description: 'opens a page', argsSchema: { type: 'object' }, acts: false, run: async () => 'page' }
    const shelf: AgentTool = { name: 'ppt_build', description: 'builds a deck', argsSchema: { type: 'object' }, acts: true, run: async () => 'unused' }
    for (const ask of ['오사카 이번 주말 비 소식 좀 찾아봐 줄래', '어제 나스닥 마감 시세랑 엔화 환율 알아봐 줘', '봇 두 개 써서 성수동 팝업이랑 연남동 전시 따로 조사해줘', '탕비실 커피머신 세척 순서 정리해 볼래']) {
      const world = await openWorld(await temp(), engine), { build } = await ownWork(world, ask, [search, open, shelf])
      await answer(world, ask, { tools: [search, open, shelf, build], maxCalls: 12 })
    }
    expect(searches).toBe(0)
    expect(jobs).toHaveLength(4)
    for (const job of jobs) expect(job).toEqual(jobs[3])
    expect(jobs[0]!.tools.slice(0, 3)).toEqual(['search_web', 'open_page', 'build'])
    expect(jobs[0]!.tier).toBe('small')
    expect(jobs[0]!.maxCalls).toBe(12)
  })

  it('gives a deck, a note, a file question, a correction and a plain telling the same chat menu and call shape: the small tier, no light effort, no shorter turn, no file read for the model, and build in place of the file-making tool', async () => {
    const jobs: { tools: string[]; maxCalls: number; tier?: string; effort?: string; system: string }[] = [], prompts: string[] = []
    const engine = fake(async job => { jobs.push({ tools: job.tools.map(tool => tool.name), maxCalls: job.maxCalls, ...(job.tier ? { tier: job.tier } : {}), ...(job.effort ? { effort: job.effort } : {}), system: job.system }); prompts.push(job.prompt); return '했어요.' })
    const reader: AgentTool = { name: 'file_read', description: 'reads a file', argsSchema: { type: 'object' }, acts: false, run: async () => 'unused' }
    const build: AgentTool = { name: 'ppt_build', description: 'builds a deck', argsSchema: { type: 'object' }, acts: true, run: async () => 'unused' }
    const dir = await temp()
    const world = await openWorld(dir, engine)
    await writeFile(join(world.paths.workspace, 'kitchen-duty.md'), '- 월: 설거지 담당 민서')
    const { build: making } = await ownWork(world, '신입 교육 일정', [reader, build])
    for (const ask of ['신입 교육 일정 슬라이드 다섯 장 만들어줘', 'kitchen-duty.md 요약해줘', 'budget-q4.csv에서 총합 얼마야?', '아니 그거 말고 엑셀로', '오늘 드디어 이사 끝냈어'])
      await answer({ ...world, history: [] }, ask, { tools: [reader, build, making], maxCalls: 12 })
    expect(jobs).toHaveLength(5)
    for (const job of jobs) expect(job).toEqual({ tools: ['file_read', 'build'], maxCalls: 12, tier: 'small', system: jobs[0]!.system })
    expect(prompts.join('\n')).not.toContain('설거지 담당 민서')
  })

  it('gives every lead turn, a plain telling or a remember ask, a keeping rule with no line to copy that says it was kept', async () => {
    const seen: string[] = []
    const engine = fake(async job => { seen.push([job.system, job.opening, job.prompt].join('\n')); return '좋네요.' })
    const world = await openWorld(await temp(), engine)
    for (const ask of ['우리 집 강아지가 어제 처음 동네 한 바퀴 돌았어', '내 자전거 보관함 번호 412번이야, 기억해 줘', '아 412 말고 421이었어'])
      await answer({ ...world, history: [] }, ask)
    expect(seen).toHaveLength(3)
    for (const input of seen) {
      expect(input).toContain(SPEAK_RULE)
      const examples = [...input.matchAll(/"([^"]*[가-힣][^"]*)"/g)].map(found => found[1]!)
      expect(examples).toEqual([])
      expect(examples.filter(line => /기억해|기억할|저장했어|적어 둘/.test(line))).toEqual([])
    }
  })

  it('gives a lookup ask the lead\'s own first line, like any other ask', async () => {
    const engine = fake(async job => { job.onToken?.('오사카 주말 예보부터 볼게요.'); job.onReset?.(); return '오사카는 토요일 오후에 비가 와요.' })
    const { trace } = await answer(await openWorld(await temp(), engine), '오사카는 토요일에 비 온대? 알아봐 줘')
    expect(trace.first?.text).toBe('오사카 주말 예보부터 볼게요.')
  })

  it('keeps no lane, first search or swap round in answer or ipc', () => {
    const ipc = readFileSync(new URL('../src/main/ipc.ts', import.meta.url), 'utf8')
    const own = readFileSync(new URL('../src/main/answer.ts', import.meta.url), 'utf8')
    for (const file of [ipc, own]) expect(file).not.toMatch(/fastLane|firstSearch|swapRounds|laneToday|\bLANE_|laneSearches|laneChanged|searchFor|keepRead|skipWalls|lookup: true/)
    expect(own).not.toMatch(/firstLine|FirstLine|quick|\back:/)
  })

  it('ipc makes a bot\'s answer through answer, with no runBot call of its own', () => {
    const ipc = readFileSync(new URL('../src/main/ipc.ts', import.meta.url), 'utf8')
    expect(ipc).not.toMatch(/\brunBot\b/)
    expect(ipc).not.toMatch(/beginFirstLine|endFirstLine|firstLineReady|beginAnswer/)
    expect(ipc).toContain('const ran = await answer({ paths, botId: bot.id, engine: team.leadEngine(channel, engine),')
  })

  it('has one entry and no begin-then-run split: nothing is shown before the lead speaks', async () => {
    const answering = await import('../src/main/answer.js')
    expect(answering).not.toHaveProperty('beginAnswer')
    const tokens: string[] = []
    const engine = fake(async job => { job.onToken?.('영수증부터 달별로 나눌게요.'); job.onReset?.(); return '영수증은 달별로 나눠 뒀어요.' })
    const { trace, result } = await answer(await openWorld(await temp(), engine), '영수증 폴더 달별로 나눠줘', { onToken: text => { tokens.push(text) } })
    expect(tokens).toEqual(['영수증부터 달별로 나눌게요.'])
    expect(trace.first?.text).toBe('영수증부터 달별로 나눌게요.')
    expect(result?.answer).toBe('영수증은 달별로 나눠 뒀어요.')
  })

  it('ipc calls answer once its setup is done, and the skill shortlist never holds the lead\'s start', () => {
    const ipc = readFileSync(new URL('../src/main/ipc.ts', import.meta.url), 'utf8')
    const turn = ipc.slice(ipc.indexOf('async function handleChatSend('))
    const call = turn.indexOf('await answer({')
    for (const work of ['readChatAttachments(', 'await botToolSet({ channel, engine, settings, permission'])
      expect(turn.indexOf(work), work).toBeLessThan(call)
    const own = readFileSync(new URL('../src/main/answer.ts', import.meta.url), 'utf8')
    expect(own).not.toMatch(/namedText|namedBy|fileGiven|deskLane|deskKind|deskLight|closingBuilds/)
    expect(own).not.toContain('await skills()')
    expect(own).toContain('whenReady(skills ? skills() : Promise.resolve(undefined))')
    expect(ipc).not.toMatch(/\backs\b/)
  })
})

describe('a room is its own conversation', () => {
  it('a bot answering in a group room runs in that room\'s own session, whatever session its 1:1 options carried, and a result step runs in the speaker\'s own session with no tools', async () => {
    const keys: string[] = [], menus: number[] = []
    const engine = fake(async job => { keys.push(job.sessionKey ?? ''); menus.push(job.tools.length); return '좋아요.' })
    const world = await openWorld(await temp(), engine)
    const room = { id: 'room-7', name: '주말 모임', speaker: '가람' }
    await answer(world, '주말에 등산 갈까?', { internal: true })
    await answer({ ...world, room }, '주말에 등산 갈까?', { internal: true })
    await answer({ ...world, room }, '결과 정리해 줘', { internal: true, result: true })
    await answer(world, '결과 정리해 줘', { internal: true, result: true })
    expect(keys).toEqual([world.botId, `room-7@${world.botId}`, `room-7@${world.botId}`, world.botId])
    expect(menus.slice(2)).toEqual([0, 0])
    expect(menus[0]).toBeGreaterThan(0)
  })
})

describe('two tiers: the small lead hands a file to make to the big tier with build', () => {
  const build = (job: ToolSessionJob) => job.tools.find(one => one.name === 'build')!
  it('a file to make streams one sentence, calls build, and ends the turn; the big tier makes it as the bot\'s own part in its own session with the build menu', async () => {
    const jobs: ToolSessionJob[] = []
    const engine = fake(async job => {
      jobs.push(job)
      if (jobs.length > 1) return '동호회 예산 비교표를 엑셀로 만들었어요.'
      job.onToken?.('예산 비교표 만들게요.')
      job.onReset?.()
      await build(job).run({ what: '동호회 예산 비교 엑셀' }).catch(() => undefined)
      return ''
    })
    const world = await openWorld(await temp(), engine), ask = '사내 동호회 다섯 곳 올해 예산 비교표를 엑셀 파일로 만들어줘', work = await ownWork(world, ask)
    const ran = await answer(world, ask)
    expect(ran.trace.first?.text).toBe('예산 비교표 만들게요.')
    expect(ran.trace.final.text).toBe('')
    expect((await work.part()).result).toBe('동호회 예산 비교표를 엑셀로 만들었어요.')
    expect(jobs).toHaveLength(2)
    expect(jobs[0]!.tier).toBe('small')
    expect(jobs[1]!.tier).toBe('big')
    expect(jobs[1]!.sessionKey).toMatch(/:build$/)
    expect(jobs[0]!.tools.map(one => one.name)).not.toContain('file_create_workbook')
    expect(jobs[1]!.tools.map(one => one.name)).toContain('file_create_workbook')
    expect(jobs[1]!.tools.map(one => one.name)).not.toContain('build')
    expect(jobs[1]!.prompt).toContain('The lead handed this job to you to make: "동호회 예산 비교 엑셀"')
  })

  it('words the person sent while the lead ran reach the lead, which hands the changed scope to its own part', async () => {
    const jobs: ToolSessionJob[] = []
    const typed = ['아 동쪽 화단도 같이 넣어줘']
    const plots: AgentTool = { name: 'read_note', description: 'reads plots', argsSchema: { type: 'object', properties: {} }, acts: false, run: async () => '북쪽, 남쪽, 서쪽 화단' }
    const deck: AgentTool = { name: 'ppt_build', description: 'builds a deck', argsSchema: { type: 'object', properties: {} }, acts: true, run: async () => 'unused' }
    const engine = fake(async job => {
      jobs.push(job)
      if (jobs.length > 1) return '네 화단 모종 배치를 발표 자료로 만들었어요.'
      expect(String(await job.tools.find(one => one.name === 'read_note')!.run({}))).toContain('동쪽 화단도')
      await build(job).run({ what: '북쪽, 남쪽, 서쪽, 동쪽 화단 모종 배치 발표 자료' }).catch(() => undefined)
      return ''
    })
    const world = await openWorld(await temp(), engine), ask = '아파트 화단 세 곳 봄 모종 배치를 발표 자료로 만들어줘', work = await ownWork(world, ask, [plots, deck])
    await answer(world, ask, { tools: [plots, deck, work.build], takeSteer: () => typed.splice(0) })
    expect((await work.part()).result).toBe('네 화단 모종 배치를 발표 자료로 만들었어요.')
    expect(jobs).toHaveLength(2)
    expect(jobs[1]!.tools.map(one => one.name)).toEqual(['read_note', 'ppt_build'])
    expect(jobs[1]!.prompt).toContain('동쪽 화단 모종 배치 발표 자료')
  })

  it('a turn its caller runs as a teammate stays on the small tier and is offered no build', async () => {
    const jobs: ToolSessionJob[] = []
    const engine = fake(async job => { jobs.push(job); return '봉사 동아리 일정은 셋이 나눠 맡았어요.' })
    const { trace } = await answer(await openWorld(await temp(), engine), '봉사 동아리 이번 달 일정 셋이 나눠서 정리해줘', { role: 'teammate' })
    expect(jobs).toHaveLength(1)
    expect(jobs[0]!.tier).toBe('small')
    expect(jobs[0]!.tools.map(one => one.name)).not.toContain('build')
    expect(trace.final.text).toBe('봉사 동아리 일정은 셋이 나눠 맡았어요.')
  })

  it('a menu with nothing to make offers no build', async () => {
    const jobs: ToolSessionJob[] = []
    const engine = fake(async job => { jobs.push(job); return '반가워요.' })
    await answer(await openWorld(await temp(), engine), '안녕', { tools: [] })
    expect(jobs.map(job => job.tools.map(one => one.name))).toEqual([[]])
  })

  it('a stop during the lead step never starts the build step', async () => {
    const stop = new AbortController()
    let calls = 0
    const engine = fake(async job => {
      calls++
      job.onToken?.('정산표 시트 짤게요.')
      stop.abort()
      await build(job).run({ what: '정산표 시트' }).catch(() => undefined)
      return ''
    })
    const { trace } = await answer(await openWorld(await temp(), engine), '매출 장부로 분기 정산표 시트 짜줘', { signal: stop.signal })
    await wait(30)
    expect(calls).toBe(1)
    expect(trace.end).toBe('stop')
  })
})

describe('a correction, a file sort and a slide fix are the model\'s own tool calls; the host writes no reply', () => {
  const tool = (job: ToolSessionJob, name: string) => job.tools.find(one => one.name === name)!
  it('a correction reaches the model, whose keep_in_mind call replaces the old fact, and the thread stores the model\'s words', async () => {
    const { loadBotMemory, PERSON_MEMORY } = await import('core')
    let calls = 0
    const engine = fake(async job => {
      calls++
      if (calls === 1) { await tool(job, 'keep_in_mind').run({ kind: 'how', facts: ['내 단골 빵집은 전주점이다'] }, {}); return '알겠어요.' }
      expect(job.prompt).toContain('군산점')
      await tool(job, 'keep_in_mind').run({ kind: 'how', facts: ['내 단골 빵집은 군산점이다'], replaces: ['내 단골 빵집은 전주점이다'] }, {})
      return '군산점으로 고쳤어요.'
    })
    const world = await openWorld(await temp(), engine)
    await answer(world, '내 단골 빵집은 전주점이야, 잊지 말아줘')
    const { result } = await answer(world, '어 전주점 아니라 군산점이었어')
    expect(calls).toBe(2)
    expect(result?.answer).toBe('군산점으로 고쳤어요.')
    expect(result?.steps.map(step => step.tool)).toEqual(['keep_in_mind'])
    expect((await loadBotMemory(world.paths, PERSON_MEMORY)).facts.map(fact => fact.text)).toEqual(['내 단골 빵집은 군산점이다'])
    expect(world.history.filter(turn => turn.role === 'assistant').map(turn => turn.text)).toEqual(['알겠어요.', '군산점으로 고쳤어요.'])
  })

  it('a sort ask reaches the model with file_move on its menu, and the files move only by the model\'s call', async () => {
    const { mkdir, readdir } = await import('node:fs/promises')
    let menu: string[] = []
    const engine = fake(async job => {
      menu = job.tools.map(one => one.name)
      await tool(job, 'file_move').run({ moves: [{ from: '스캔본/영수증.jpg', to: '스캔본/사진/영수증.jpg' }, { from: '스캔본/계약서.pdf', to: '스캔본/문서/계약서.pdf' }] }, {})
      return '사진이랑 문서로 나눠 뒀어요.'
    })
    const world = await openWorld(await temp(), engine)
    await mkdir(join(world.paths.workspace, '스캔본'), { recursive: true })
    for (const name of ['영수증.jpg', '계약서.pdf']) await writeFile(join(world.paths.workspace, '스캔본', name), name)
    const { result } = await answer(world, '스캔본 안에 있는 거 사진 문서 나눠서 넣어놔')
    expect(menu).toContain('file_move')
    expect(result?.answer).toBe('사진이랑 문서로 나눠 뒀어요.')
    expect((await readdir(join(world.paths.workspace, '스캔본'))).sort()).toEqual(['문서', '사진'])
    expect(world.history.at(-1)).toEqual({ role: 'assistant', text: '사진이랑 문서로 나눠 뒀어요.' })
  })

  it('file_move tells the model no folder of the machine, and moves by a relative or an in-workspace absolute path but nothing outside', async () => {
    const { mkdir, readdir } = await import('node:fs/promises')
    const outside = join(await temp(), 'bus.pdf')
    await writeFile(outside, 'bus')
    let described = '', moved = '', refused = ''
    const engine = fake(async job => {
      const move = tool(job, 'file_move')
      described = move.description
      moved = await move.run({ moves: [{ from: 'receipts/2026-10-taxi.pdf', to: 'receipts/2026-10/taxi.pdf' }, { from: join(world.paths.workspace, 'receipts', '2026-11-lunch.pdf'), to: 'receipts/2026-11/lunch.pdf' }] }, {}) as string
      refused = await Promise.resolve(move.run({ moves: [{ from: outside, to: 'receipts/bus.pdf' }] }, {})).then(String, (error: Error) => error.message)
      return '달별 폴더로 나눴어요.'
    })
    const world = await openWorld(await temp(), engine)
    await mkdir(join(world.paths.workspace, 'receipts'), { recursive: true })
    for (const name of ['2026-10-taxi.pdf', '2026-11-lunch.pdf']) await writeFile(join(world.paths.workspace, 'receipts', name), name)
    await answer(world, '영수증을 달별 폴더로 나눠줘')
    expect(described).toBe('Move or rename their files and folders by workspace-relative paths, up to 500 at once. Makes folders, never overwrites or deletes, needs no approval.')
    expect(described).not.toContain(world.paths.workspace)
    expect(moved).toContain('"moved":2,')
    expect((await readdir(join(world.paths.workspace, 'receipts'))).sort()).toEqual(['2026-10', '2026-11'])
    expect(await readdir(join(world.paths.workspace, 'receipts', '2026-10'))).toEqual(['taxi.pdf'])
    expect(await readdir(join(world.paths.workspace, 'receipts', '2026-11'))).toEqual(['lunch.pdf'])
    expect(refused).toContain("Only the person's own files")
    expect(await readdir(dirname(outside))).toEqual(['bus.pdf'])
  })

  it('a slide title ask reaches the lead with the reading tools and build, and the build step gets the editing tool; nothing is edited before it is asked', async () => {
    const menus: string[][] = []
    let asked = ''
    const engine = fake(async job => {
      menus.push(job.tools.map(one => one.name))
      if (menus.length === 1) { asked = job.prompt; await tool(job, 'build').run({ what: '두 번째 장 제목 고치기' }).catch(() => undefined); return '' }
      return '두 번째 장 제목을 "올해 목표"로 바꿨어요.'
    })
    const world = await openWorld(await temp(), engine), ask = '아까 그 발표자료 두 번째 장 머리글 "올해 목표"로 고쳐줘', work = await ownWork(world, ask)
    await answer(world, ask)
    const result = await work.part()
    expect(asked).toContain('올해 목표')
    expect(menus[0]).toEqual(expect.arrayContaining(['file_read_package', 'build']))
    expect(menus[0]).not.toContain('file_edit_package')
    expect(menus[1]).toEqual(expect.arrayContaining(['file_read_package', 'file_edit_package']))
    expect(result.result).toBe('두 번째 장 제목을 "올해 목표"로 바꿨어요.')
  })

  it('answer.ts has no reply of its own', () => {
    const own = readFileSync(new URL('../src/main/answer.ts', import.meta.url), 'utf8')
    expect(own).not.toMatch(/desk-lane|keptFix|plainKeep|slideTitleFix|fixSlideTitle|sortByKind|keepAsk|const host/)
    expect(own).toContain("return runBot({ engine, workdir: engineCwd(paths), tools: menu.map(handOver).map(kept) }, message, {")
  })
})

describe('a delegating step keeps only its first line', () => {
  const handing = (said: { before?: string; after: string }): Engine => ({
    id: 'mock', desktopToolIsolation: true,
    detect: async () => ({ installed: true, loggedIn: true }),
    run: async function* () { yield { type: 'result', text: '' } },
    runTools: async (job: ToolSessionJob) => {
      if (said.before) job.onToken?.(said.before)
      const assign = job.tools.find(tool => tool.name === 'assign')!
      job.onReset?.('assign')
      await assign.run({ parts: [{ who: '서진', brief: '사내 체육대회 장소 후보 찾기' }] }, { task: '' })
      job.onToken?.(said.after)
      return { answer: said.after }
    },
  }) as unknown as Engine
  const assign: AgentTool = { name: 'assign', description: 'hands work over', argsSchema: { type: 'object' }, acts: false, facts: true, run: async () => JSON.stringify({ started: [{ who: '서진', part: '체육대회 장소' }] }) }

  it('stores the line written before the call once, streams nothing after it, and answers nothing: the first line and the item are the whole turn', async () => {
    const kept: string[] = [], streamed: string[] = []
    const done = await answer(await openWorld(await temp(), handing({ before: '서진한테 장소 찾아달라고 할게요.', after: '서진한테 넘겼어요.' })), '체육대회 장소 서진한테 알아봐 달라고 해', { tools: [assign], onFirst: async text => { kept.push(text) }, onToken: text => { streamed.push(text) } })
    expect(kept).toEqual(['서진한테 장소 찾아달라고 할게요.'])
    expect(streamed).toEqual([])
    expect(done.result?.answer).toBe('')
    expect(done.first).toBe('서진한테 장소 찾아달라고 할게요.')
    expect(done.delegated).toBe(true)
  })

  it('a turn that keeps no first bubble, as in a group room, gets its line before the call as live text at the call, and the text after the hand-off is its one answer', async () => {
    const streamed: string[] = [], steps: string[] = []
    const done = await answer(await openWorld(await temp(), handing({ before: '서진한테 대관 가능한 곳 물어볼게요.', after: '서진한테 넘겼어요.' })), '송년회 장소 서진한테 좀 부탁해 줘', { tools: [assign], onToken: text => { streamed.push(text) }, onStep: line => { steps.push(line) } })
    expect(streamed).toEqual(['서진한테 대관 가능한 곳 물어볼게요.', '서진한테 넘겼어요.'])
    expect(steps.join('\n')).not.toContain('서진한테 대관 가능한 곳 물어볼게요.')
    expect(done.first).toBeUndefined()
    expect(done.delegated).toBeUndefined()
    expect(done.result?.answer).toBe('서진한테 넘겼어요.')
  })

  it('with no line before the call, keeps no first line and the text after the call is the answer', async () => {
    const kept: string[] = []
    const done = await answer(await openWorld(await temp(), handing({ after: '서진한테 장소 후보 찾아 달라고 맡겼어요.' })), '체육대회 장소 서진한테 알아봐 달라고 해', { tools: [assign], onFirst: async text => { kept.push(text) } })
    expect(kept).toEqual([])
    expect(done.result?.answer).toBe('서진한테 장소 후보 찾아 달라고 맡겼어요.')
    expect(done.first).toBeUndefined()
    expect(done.delegated).toBeUndefined()
  })

  it('a step that read something before it handed work over keeps only its first line too: once work is handed over, nothing it writes afterwards is kept', async () => {
    const look: AgentTool = { name: 'search_web', description: 'searches', argsSchema: { type: 'object' }, acts: false, run: async () => 'results' }
    const engine = { ...handing({ before: '장소부터 볼게요.', after: '잠실 체육관이 비어 있어요. 서진한테 예약도 맡겼어요.' }) } as Engine
    const runTools = engine.runTools!
    engine.runTools = async job => { job.onToken?.('장소부터 볼게요.'); job.onReset?.('search_web'); await job.tools.find(tool => tool.name === 'search_web')!.run({}, { task: '' }); return runTools({ ...job, onToken: () => undefined }) }
    const done = await answer(await openWorld(await temp(), engine), '체육대회 장소 찾고 서진한테 예약 맡겨', { tools: [assign, look], onFirst: async () => undefined })
    expect(done.result?.answer).toBe('')
    expect(done.first).toBe('장소부터 볼게요.')
    expect(done.delegated).toBe(true)
  })

  it('a step that changes the team first, then hands work over, then writes more stores its first line at the hand-off, not at the team change, and streams nothing after the hand-off', async () => {
    const team: AgentTool = { name: 'team', description: 'changes the team', argsSchema: { type: 'object' }, acts: false, facts: true, run: async () => JSON.stringify({ added: ['라온', '보미'] }) }
    const engine = { ...handing({ after: '라온이랑 보미한테 나눠 줬어요. 다른 조건이 있으면 알려 주세요.' }) } as Engine
    const runTools = engine.runTools!
    const kept: string[] = [], streamed: string[] = []
    let keptAtTeam = -1
    engine.runTools = async job => { job.onToken?.('둘을 팀에 넣고 나눠 줄게요.'); job.onReset?.('team'); await job.tools.find(tool => tool.name === 'team')!.run({}, { task: '' }); keptAtTeam = kept.length; return runTools(job) }
    const done = await answer(await openWorld(await temp(), engine), '봄 소풍 도시락 집이랑 버스 대절 알아볼 사람 둘 만들어서 맡겨 줘', { tools: [team, assign], onFirst: async text => { kept.push(text) }, onToken: text => { streamed.push(text) } })
    expect(keptAtTeam).toBe(0)
    expect(kept).toEqual(['둘을 팀에 넣고 나눠 줄게요.'])
    expect(streamed).toEqual([])
    expect(done.result?.answer).toBe('')
    expect(done.first).toBe('둘을 팀에 넣고 나눠 줄게요.')
    expect(done.delegated).toBe(true)
  })

  it('a team change that itself starts the work shows the sentence written before it as the first line and nothing written after it; one that starts nothing keeps that sentence unseen', async () => {
    const run = async (fact: object, after: string) => {
      const team: AgentTool = { name: 'team', description: 'changes the team', argsSchema: { type: 'object' }, acts: false, facts: true, run: async () => JSON.stringify(fact) }
      const kept: string[] = [], streamed: string[] = []
      let keptAtTeam = -1
      const engine = fake(async job => { job.onToken?.('둘 만들어서 바로 알아보게 할게요.'); job.onReset?.('team'); await job.tools.find(tool => tool.name === 'team')!.run({}, { task: '' }); await Promise.resolve(); keptAtTeam = kept.length; job.onToken?.(after); return after })
      const done = await answer(await openWorld(await temp(), engine), '김장 배추 값이랑 절임 배추 파는 곳 알아볼 사람 둘 만들어서 알아봐 줘', { tools: [team], onFirst: async text => { kept.push(text) }, onToken: text => { streamed.push(text) } })
      return { done, kept, streamed, keptAtTeam }
    }
    const started = await run({ started: [{ who: '가람', part: '배추 값' }, { who: '나래', part: '절임 배추' }], addedToTeam: ['가람', '나래'] }, '가람이랑 나래가 알아보고 있어요.')
    expect(started.keptAtTeam).toBe(1)
    expect(started.kept).toEqual(['둘 만들어서 바로 알아보게 할게요.'])
    expect(started.streamed).toEqual([])
    expect(started.done.result?.answer).toBe('')
    expect(started.done.delegated).toBe(true)
    const added = await run({ added: ['가람', '나래'] }, '가람이랑 나래를 팀에 넣었어요.')
    expect(added.kept).toEqual([])
    expect(added.done.result?.answer).toBe('가람이랑 나래를 팀에 넣었어요.')
    expect(added.done.first).toBeUndefined()
  })

  it('once a step has handed work out, its own web search and page reads come back refused as a fact, its file read still runs, and a teammate\'s step is not held by it', async () => {
    const ran: string[] = []
    const tool = (name: string): AgentTool => ({ name, description: name, argsSchema: { type: 'object' }, acts: false, run: async () => { ran.push(name); return `${name} ran` } })
    const reads = ['search_web', 'open_page', 'read_pages', 'read_open_page', 'read_file', 'keep_in_mind']
    const seen: Record<string, string> = {}
    const engine = { ...handing({ after: '' }) } as Engine
    engine.runTools = async job => {
      const call = async (name: string, label: string) => { const out = await job.tools.find(one => one.name === name)!.run({}, { task: '' }); seen[label] = typeof out === 'string' ? out : out.text }
      await call('search_web', 'before')
      job.onToken?.('윤슬한테 맡길게요.')
      job.onReset?.('assign')
      await job.tools.find(one => one.name === 'assign')!.run({ parts: [{ who: '윤슬', covers: '등대 개방 시간', brief: '묵호 등대 개방 시간 찾기' }] }, { task: '' })
      for (const name of reads) await call(name, name)
      return { answer: '' }
    }
    await answer(await openWorld(await temp(), engine), '묵호 등대 언제 여는지 윤슬한테 알아봐 달라고 해', { tools: [assign, ...reads.map(tool)], onFirst: async () => undefined })
    expect(seen['before']).toContain('search_web ran')
    for (const name of ['search_web', 'open_page', 'read_pages', 'read_open_page']) { expect(seen[name]).toContain('"reason":"parts-out"'); expect(seen[name]).not.toContain(' ran') }
    expect(JSON.stringify(Object.values(seen))).not.toMatch(/[가-힣]/u)
    for (const name of ['read_file', 'keep_in_mind']) expect(seen[name]).toContain(`${name} ran`)
    expect(ran).toEqual(['search_web', 'read_file', 'keep_in_mind'])
    ran.length = 0
    await answer(await openWorld(await temp(), engine), '묵호 등대 개방 시간 찾기', { tools: [assign, ...reads.map(tool)], internal: true, role: 'teammate', teammate: { who: 'You are 윤슬.', rule: '' } })
    expect(ran).toEqual(['search_web', ...reads])
  })

  it('words the person sent after the hand-off lift the hold: the same step may search for them', async () => {
    const said = ['그리고 오늘 묵호 날씨는?'], ran: string[] = []
    const search: AgentTool = { name: 'search_web', description: 'searches', argsSchema: { type: 'object' }, acts: false, run: async () => { ran.push('search_web'); return 'results' } }
    const engine = { ...handing({ after: '' }) } as Engine
    engine.runTools = async job => {
      await job.tools.find(one => one.name === 'assign')!.run({ parts: [{ who: '윤슬', covers: '등대 개방 시간', brief: '묵호 등대 개방 시간 찾기' }] }, { task: '' })
      await job.tools.find(one => one.name === 'search_web')!.run({}, { task: '' })
      return { answer: '맑아요.' }
    }
    await answer(await openWorld(await temp(), engine), '묵호 등대 언제 여는지 윤슬한테 알아봐 달라고 해', { tools: [assign, search], takeSteer: () => said.splice(0) })
    expect(ran).toEqual(['search_web'])
  })

  it('a step that read a message the person sent meanwhile keeps the text it wrote for that message', async () => {
    const asked = ['회의실 프로젝터 리모컨 어디 있지?'], reply = '리모컨은 회의실 서랍 맨 위 칸에 있어요.'
    const engine = { ...handing({ after: '' }) } as Engine
    engine.runTools = async job => {
      job.onToken?.('서진한테 장소 찾아달라고 할게요.')
      job.onReset?.('assign')
      const seen = await job.tools.find(tool => tool.name === 'assign')!.run({ parts: [{ who: '서진', brief: '사내 체육대회 장소 후보 찾기' }] }, { task: '' })
      const text = typeof seen === 'string' ? seen : seen.text
      return { answer: text.includes('리모컨') ? reply : '' }
    }
    const done = await answer(await openWorld(await temp(), engine), '체육대회 장소 서진한테 알아봐 달라고 해', { tools: [assign], onFirst: async () => undefined, takeSteer: () => asked.splice(0) })
    expect(asked).toEqual([])
    expect(done.result?.answer).toBe(reply)
    expect(done.delegated).toBeUndefined()
  })

  it('a step that answered a message sent meanwhile in a bubble before it handed work out writes no third bubble after the hand-off', async () => {
    const typed = ['온실 환기창 수리 견적도 같이 봐줘'], firsts: string[] = []
    const search: AgentTool = { name: 'search_web', description: 'searches', argsSchema: { type: 'object' }, acts: false, run: async () => 'results' }
    const engine = { ...handing({ after: '' }) } as Engine
    engine.runTools = async job => {
      job.onToken?.('온실 난방기 견적부터 찾아볼게요.')
      job.onReset?.('search_web')
      await job.tools.find(tool => tool.name === 'search_web')!.run({}, { task: '' })
      job.onToken?.('환기창 수리 견적도 같이 맡길게요.')
      job.onReset?.('assign')
      await job.tools.find(tool => tool.name === 'assign')!.run({ parts: [{ who: '서진', covers: '난방기 견적', brief: '온실 난방기 견적 찾기' }, { who: '윤슬', covers: '환기창 견적', brief: '온실 환기창 수리 견적 찾기' }] }, { task: '' })
      return { answer: '서진과 윤슬이 견적 두 가지를 찾고 있어요. 끝나면 한 번에 정리해 드릴게요.' }
    }
    const done = await answer(await openWorld(await temp(), engine), '온실 난방기 견적 좀 알아봐줘', { tools: [assign, search], onFirst: async text => { firsts.push(text) }, takeSteer: () => typed.splice(0) })
    expect(typed).toEqual([])
    expect(firsts).toEqual(['온실 난방기 견적부터 찾아볼게요.', '환기창 수리 견적도 같이 맡길게요.'])
    expect(done.result?.answer).toBe('')
    expect(done.delegated).toBe(true)
  })
  it('a step that read a message sent meanwhile and then hands work out with a sentence in the call shows that sentence as its line back, and nothing it writes after the hand-off', async () => {
    const typed = ['온실 환기창 수리 견적도 같이 봐줘'], firsts: string[] = []
    const search: AgentTool = { name: 'search_web', description: 'searches', argsSchema: { type: 'object' }, acts: false, run: async () => 'results' }
    const engine = { ...handing({ after: '' }) } as Engine
    engine.runTools = async job => {
      job.onToken?.('온실 난방기 견적부터 찾아볼게요.')
      job.onReset?.('search_web')
      await job.tools.find(tool => tool.name === 'search_web')!.run({}, { task: '' })
      job.onReset?.('assign')
      await job.tools.find(tool => tool.name === 'assign')!.run({ say: '환기창 수리 견적도 같이 맡길게요.', parts: [{ who: '서진', covers: '난방기 견적', brief: '온실 난방기 견적 찾기' }, { who: '윤슬', covers: '환기창 견적', brief: '온실 환기창 수리 견적 찾기' }] }, { task: '' })
      return { answer: 'Two teammates are on the quotes now. They will send each result back here.' }
    }
    const done = await answer(await openWorld(await temp(), engine), '온실 난방기 견적 좀 알아봐줘', { tools: [assign, search], onFirst: async text => { firsts.push(text) }, takeSteer: () => typed.splice(0) })
    expect(typed).toEqual([])
    expect(firsts).toEqual(['온실 난방기 견적부터 찾아볼게요.', '환기창 수리 견적도 같이 맡길게요.'])
    expect(done.result?.answer).toBe('')
    expect(done.delegated).toBe(true)
  })
})

describe('who a bot is told it is, and who it is told is there', () => {
  it('a speaker in a group room is given the room\'s other members and what each is doing, never the whole team; in its own room it is given the team; a role equal to the name is said once', async () => {
    const jobs: ToolSessionJob[] = []
    const world = await openWorld(await temp(), fake(async job => { jobs.push(job); return '네.' }))
    const made: Record<string, string> = {}
    for (const [name, label] of [['누리', '정산'], ['한울', '섭외'], ['다래', '번역'], ['울릉도 배편', '울릉도 배편']] as const) made[name] = (await updateBot(world.paths, (await createBot(world.paths, { name, purpose: label })).id, { label })).id
    const room = await changeRooms(world.paths, (rooms, bots) => { const one = newRoom([made['누리']!, made['한울']!], bots); rooms.push(one); return one })
    if (!room.ok) throw new Error(room.reason)
    await answer({ ...world, botId: made['누리']!, history: [], room: { id: room.value.id, name: room.value.name, speaker: '누리' } }, '오늘 날씨 좋네', { tools: [] })
    const inRoom = jobs.at(-1)!.prompt
    expect(inRoom).toContain('The other members of this room:\n- 한울 (섭외)')
    expect(inRoom).not.toMatch(/Your team:|다래|울릉도|Openus/)
    await answer({ ...world, botId: made['누리']!, history: [] }, '오늘 날씨 좋네', { tools: [] })
    const own = jobs.at(-1)!
    for (const name of ['한울', '다래', '울릉도 배편']) expect(own.prompt).toContain(`- ${name} (`)
    expect(own.prompt).toContain('Your team:')
    expect(own.system.split('\n')[0]).toBe('You are 누리, a capable, friendly colleague on this person\'s team, talking with them on a messenger. 정산 is your work, not a limit on what you talk about.')
    expect(`${own.system}\n${own.prompt}`.split('정산').length - 1).toBe(1)
    await answer({ ...world, botId: made['울릉도 배편']!, history: [] }, '오늘 날씨 좋네', { tools: [] })
    const same = jobs.at(-1)!
    expect(same.system.split('\n')[0]).toBe('You are 울릉도 배편, a capable, friendly colleague on this person\'s team, talking with them on a messenger. That name is your work, not a limit on what you talk about.')
    expect(`${same.system}\n${same.prompt}`.split('울릉도 배편').length - 1).toBe(1)
  })
})

describe('a reply that does not read in the room\'s language is written again before anything of it is shown', () => {
  const speaking = (replies: string[], prompts: string[]): Engine => fake(async job => { prompts.push(job.prompt); const text = replies.shift()!; job.onToken?.(text); return text })
  it('a lead that answers a Korean room in English is owed one round with that fact, and the room gets only what it wrote there', async () => {
    const prompts: string[] = [], shown: string[] = []
    const world = await openWorld(await temp(), speaking(['The three seed trays are labelled now. Should I water them as well?', '모종판 세 개에 이름표를 붙였어요.'], prompts))
    const done = await answer(world, '모종판마다 이름표 붙여줘', { tools: [], onToken: text => shown.push(text) })
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('not written in Korean')
    expect(done.result!.answer).toBe('모종판 세 개에 이름표를 붙였어요.')
    expect(shown.join('')).toBe('모종판 세 개에 이름표를 붙였어요.')
    expect(world.history.at(-1)).toMatchObject({ role: 'assistant', text: '모종판 세 개에 이름표를 붙였어요.' })
  })
  it('a reply in the room\'s language, a requested English line inside a Korean reply and an English room are owed nothing', async () => {
    for (const [asked, reply] of [['물뿌리개 어디 뒀어?', '창고 선반 위에 있어요.'], ['"늦어서 미안해"를 영어로 한 줄만', '이렇게 쓰면 돼요. "I am so sorry for being late today."'], ['Where did the watering can go?', 'It is on the shed shelf.']] as const) {
      const prompts: string[] = []
      const done = await answer(await openWorld(await temp(), speaking([reply], prompts)), asked, { tools: [] })
      expect(prompts, asked).toHaveLength(1)
      expect(done.result!.answer).toBe(reply)
    }
  })
  it('asks at most twice, so a model that never switches still ends its turn', async () => {
    const prompts: string[] = []
    const done = await answer(await openWorld(await temp(), speaking(['Trays are done for today.', 'All trays are done for today.', 'Every tray is done for today.'], prompts)), '모종판 정리 끝났어?', { tools: [] })
    expect(prompts).toHaveLength(3)
    expect(done.result!.answer).toBe('Every tray is done for today.')
  })
})

describe('a speaker in a group room asks in its own bubble', () => {
  it('has no tool that asks the person and waits, so the room never stands still behind a question; in its own room the bot keeps it', async () => {
    const jobs: ToolSessionJob[] = []
    const world = await openWorld(await temp(), fake(async job => { jobs.push(job); return '모종은 상추로 할까요, 깻잎으로 할까요?' }))
    const ids = await Promise.all(['누리', '한울'].map(async name => (await createBot(world.paths, { name })).id))
    const made = await changeRooms(world.paths, (rooms, bots) => { const one = newRoom(ids, bots); rooms.push(one); return one })
    if (!made.ok) throw new Error(made.reason)
    const asking = (name: string): AgentTool => ({ name, description: name, argsSchema: { type: 'object' }, acts: false, facts: true, run: async () => '{}' })
    const tools = [asking('ask_person'), asking('search_web')]
    const done = await answer({ ...world, botId: ids[0]!, history: [], room: { id: made.value.id, name: made.value.name, speaker: '누리' } }, '옥상 텃밭에 심을 모종 좀 골라줘', { tools })
    expect(jobs.at(-1)!.tools.map(one => one.name)).toEqual(['search_web'])
    expect(done.result!.answer).toBe('모종은 상추로 할까요, 깻잎으로 할까요?')
    expect(done.result!.asked).toBeFalsy()
    await answer({ ...world, botId: ids[0]!, history: [] }, '옥상 텃밭에 심을 모종 좀 골라줘', { tools })
    expect(jobs.at(-1)!.tools.map(one => one.name)).toEqual(['ask_person', 'search_web'])
  })
})

describe('what a room has been shown stays: live text is always the start of the row stored in its place', () => {
  type Piece = string | { tool: string; args?: Record<string, unknown>; streams?: true }
  const fact = (name: string, out: unknown): AgentTool => ({ name, description: name, argsSchema: { type: 'object' }, acts: false, facts: true, run: async () => JSON.stringify(out) })
  const menu = (steer: unknown): AgentTool[] => [fact('team', { renamed: [{ was: '모란', name: '수련' }] }), fact('steer', steer), fact('assign', { started: [{ who: '수련', part: '분갈이 흙' }] }), { ...fact('search_web', {}), facts: false, run: async () => 'results' }]
  const changed = { told: ['m1'] }, refusedSteer = { changed: false, refused: [{ reason: 'no-part' }] }
  const play = (rounds: Piece[][]): Engine => {
    let round = 0
    return fake(async job => {
      let last = ''
      for (const piece of rounds[round++] ?? []) {
        if (typeof piece === 'string') { for (const chunk of piece.match(/[^]{1,7}/g)!) job.onToken?.(chunk); last = piece; continue }
        job.onReset?.(piece.tool)
        last = ''
        let written = ''
        if (piece.streams) for (const chunk of ['', ...JSON.stringify(piece.args).match(/[^]{1,9}/g)!]) job.onInput?.(written += chunk)
        await job.tools.find(tool => tool.name === piece.tool)!.run(piece.args ?? {}, { task: '' })
      }
      return last
    })
  }
  const room = async (rounds: Piece[][], steer: unknown = changed): Promise<string[]> => {
    const rows: string[] = [], seen: { at: number; text: string }[] = []
    let live = ''
    const done = await answer(await openWorld(await temp(), play(rounds)), '베란다 화분 분갈이 준비 좀 챙겨줘', { tools: menu(steer), onToken: text => { live += text; seen.push({ at: rows.length, text: live.trim() }) }, onFirst: async text => { rows.push(text); live = '' } })
    if (done.result!.answer.trim()) rows.push(done.result!.answer)
    for (const one of seen) expect(rows[one.at]?.startsWith(one.text), `"${one.text}" was shown in row ${one.at} of ${JSON.stringify(rows)}`).toBe(true)
    return rows
  }
  const short = '분갈이 흙부터 챙겨 볼게요.', long = '분갈이 흙부터 챙겨 볼게요. 화분 크기도 같이 적어 둘게요.', between = '흙은 배수가 잘 되는 걸로 골랐어요. 화분은 한 치수 큰 걸로 볼게요.', final = '흙 두 포대랑 한 치수 큰 화분이면 돼요. 주말에 같이 옮겨요.', parted = '흙은 배수가 잘 되는 걸로 골랐어요.\n\n화분은 한 치수 큰 걸로 볼게요.', foreign = 'The pots come first here, so I will size them before the soil.'

  it('holds for every shape of step, with an opening of one sentence and one that runs past it', async () => {
    expect(await room([[final]])).toEqual([final])
    expect(await room([[short]])).toEqual([short])
    expect(await room([[short, { tool: 'team' }, final]])).toEqual([final])
    expect(await room([[long, { tool: 'team' }, final]])).toEqual([long, final])
    expect(await room([[short, { tool: 'search_web' }, final]])).toEqual([short, final])
    expect(await room([[long, { tool: 'search_web' }, final]])).toEqual([long, final])
    expect(await room([[short, { tool: 'search_web' }, short, { tool: 'search_web' }, final]])).toEqual([short, final])
    expect(await room([[short, { tool: 'search_web' }, between, { tool: 'search_web' }, final]])).toEqual([short, final])
    expect(await room([[short, { tool: 'search_web' }, parted, { tool: 'search_web' }, final]])).toEqual([short, parted.split('\n\n')[0], final])
    expect(await room([[short, { tool: 'team' }, between, { tool: 'assign' }, final]])).toEqual([between])
    expect(await room([[short, { tool: 'team' }, { tool: 'assign' }, final]])).toEqual([short])
    expect(await room([[long, { tool: 'steer' }, final]])).toEqual([long])
  })

  it('after the first bubble a paragraph a tool follows is never shown or kept, and the final text is shown from its first line break on', async () => {
    const shown: string[] = []
    const done = await answer(await openWorld(await temp(), play([[short, { tool: 'search_web' }, between, { tool: 'search_web' }, parted]])), '베란다 화분 분갈이 준비 좀 챙겨줘', { tools: menu(changed), onToken: text => { shown.push(text) }, onFirst: async () => undefined })
    expect(shown.join('')).not.toContain('배수가 잘 되는 걸로 골랐어요. 화분은')
    expect(shown.length).toBeGreaterThan(1)
    expect(shown.join('')).toBe(parted)
    expect(done.result!.answer).toBe(parted)
  })

  it('text that does not read in the room\'s language is not let out while it is written: a tool after it leaves no bubble, and with no tool it is shown once, whole', async () => {
    expect(await room([[foreign, { tool: 'search_web' }, final]])).toEqual([final])
    expect(await room([[foreign, { tool: 'assign' }, final]])).toEqual([final])
    const shown: string[] = []
    await answer(await openWorld(await temp(), play([[foreign]])), '베란다 화분 분갈이 준비 좀 챙겨줘', { tools: menu(changed), onToken: text => { shown.push(text) }, onFirst: async () => undefined })
    expect(shown).toEqual([foreign])
  })

  const say = '수련한테 흙 고르는 일부터 넘길게요.', parts = { parts: [{ who: '수련', covers: '분갈이 흙' }] }

  it('a hand-off call that opens the step carries the first bubble: its say is stored before the tool runs, streamed in or arriving whole, and is the row the turn ends with', async () => {
    for (const streams of [true, undefined]) {
      const rows: string[] = [], before: string[][] = []
      const tools = menu(changed).map(tool => tool.name === 'assign' ? { ...tool, run: async () => { before.push([...rows]); return JSON.stringify({ started: [{ who: '수련', part: '분갈이 흙' }] }) } } : tool)
      const done = await answer(await openWorld(await temp(), play([[{ tool: 'assign', args: { say, ...parts }, ...(streams ? { streams } : {}) }, final]])), '베란다 화분 분갈이 준비 좀 챙겨줘', { tools, onFirst: async text => { rows.push(text) } })
      expect(before).toEqual([[say]])
      expect(rows).toEqual([say])
      expect(done.first).toBe(say)
      expect(done.delegated).toBe(true)
      expect(done.result!.answer).toBe('')
    }
  })

  it('a say adds no bubble to a step that already has its first one, and a say in another script than the room\'s is not shown', async () => {
    expect(await room([[short, { tool: 'assign', args: { say, ...parts }, streams: true }, final]])).toEqual([short])
    expect(await room([[long, { tool: 'assign', args: { say, ...parts } }, final]])).toEqual([long])
    expect(await room([[{ tool: 'assign', args: { say: 'I will hand the soil over to her right now.', ...parts }, streams: true }, final]])).toEqual([final])
  })

  it('in a group room a say is shown nowhere and stored nowhere', async () => {
    const world = await openWorld(await temp(), play([[{ tool: 'assign', args: { say, ...parts }, streams: true }, final]]))
    const ids = await Promise.all(['누리', '한울'].map(async name => (await createBot(world.paths, { name })).id))
    const made = await changeRooms(world.paths, (rooms, bots) => { const one = newRoom(ids, bots); rooms.push(one); return one })
    if (!made.ok) throw new Error(made.reason)
    const shown: string[] = [], group: typeof world = { ...world, botId: ids[0]!, room: { id: made.value.id, name: made.value.name, speaker: '누리' } }
    const done = await answer(group, '베란다 화분 분갈이 준비 좀 챙겨줘', { tools: menu(changed), onToken: text => { shown.push(text) } })
    expect(shown.join('')).not.toContain(say)
    expect(group.history.map(row => row.text).join('\n')).not.toContain(say)
    expect(done.first).toBeUndefined()
  })

  it('text goes out by paragraph, each checked: a paragraph in another language and all after it stay unseen, a tool of any kind stores only what was shown, and with no tool the answer is stored whole', async () => {
    const mixed = `${long}\n\n${foreign}\n\n${between}`
    expect(await room([[mixed, { tool: 'team' }, final]])).toEqual([long, final])
    expect(await room([[mixed, { tool: 'assign' }, final]])).toEqual([long])
    expect(await room([[mixed, { tool: 'search_web' }, final]])).toEqual([long, final])
    expect(await room([[mixed]])).toEqual([mixed])
    const shown: string[] = []
    await answer(await openWorld(await temp(), play([[mixed]])), '베란다 화분 분갈이 준비 좀 챙겨줘', { tools: menu(changed), onToken: text => { shown.push(text) }, onFirst: async () => undefined })
    expect(shown.join('')).toBe(mixed)
    expect(shown.at(-1)).toBe(`${foreign}\n\n${between}`)
    const both = `${long}\n\n${between} ${final}`
    expect(await room([[both, { tool: 'search_web' }, final]])).toEqual([both, final])
  })

  it('a steer that changed the job ends the turn\'s words at its first bubble; a refused one leaves the round after it as the answer', async () => {
    expect(await room([[short, { tool: 'steer' }, final]])).toEqual([short])
    expect(await room([[{ tool: 'steer' }, final]])).toEqual([final])
    expect(await room([[short, { tool: 'steer' }, final], [between]], refusedSteer)).toEqual([short, between])
  })
})
