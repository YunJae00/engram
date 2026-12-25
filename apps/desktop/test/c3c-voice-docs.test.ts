import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { appendBotTurn, initVault, readBotTranscript, type AgentTool, type Engine, type ToolSessionJob } from 'core'

const bus = vi.hoisted(() => ({ sent: [] as { type: string; text?: string }[] }))
vi.mock('electron', () => ({ app: { getPath: () => 'C:/home', isPackaged: false }, ipcMain: { handle: () => {} } }))
vi.mock('../src/main/engine-health.js', () => ({ broadcast: (event: { type: string }) => { bus.sent.push(event) } }))
vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))

import { sessionRules } from '../../../packages/core/test/rules.js'
import { SPEAK_RULE, promptParts } from '../../../packages/core/src/prompt.js'
import { drawnBubbles } from '../src/renderer/src/markdown.js'
const answerSetInTurn = (ipc: string): number => ipc.slice(ipc.indexOf('const ran = await answer({'), ipc.indexOf('afterAnswer = async () => {')).split('result.answer = ').length - 1
import { answer, openWorld } from '../src/main/answer.js'
import { ownWork } from './helpers/own-work.js'
import { chatMenu } from '../src/main/tool-kit.js'
import { conversationProgress } from '../src/main/conversation-progress.js'
import { turnGoals } from '../src/main/turn-state.js'
import { createBotThreads } from '../src/renderer/src/lib/botThreads.js'
import { displayTaskAnswer } from '../src/renderer/src/lib/threadLang.js'
import { fakeClock } from './helpers/fake-clock.js'

beforeEach(() => { fakeClock() })

const source = (name: string) => readFileSync(new URL(`../src/main/${name}`, import.meta.url), 'utf8')
const COLLEAGUE_RULE = readFileSync(new URL('../../../packages/core/src/prompt.ts', import.meta.url), 'utf8')
const tool = (name: string): AgentTool => ({ name, acts: name === 'ppt_build' || name === 'file_edit_package', description: name, argsSchema: { type: 'object' }, run: async () => '' })
const MENU = ['keep_in_mind', 'search_memory', 'file_read', 'find_files', 'file_move', 'ppt_build', 'file_read_package', 'file_edit_package', 'search_web', 'open_page', 'ask_person'].map(tool)
const LEAD_MENU = [...chatMenu(MENU).map(one => one.name), 'build']
async function lead(message: string, history: { role: 'user' | 'assistant'; text: string }[] = [], said: string[] = []) {
  const root = await mkdtemp(join(process.cwd(), 'tmp/c3c-')), jobs: ToolSessionJob[] = []
  try {
    const engine = { id: 'claude', desktopToolIsolation: true, detect: async () => ({ installed: true, loggedIn: true }), run: async function* () { yield { type: 'result', text: '' } }, runTools: async (job: ToolSessionJob) => { jobs.push(job); for (const piece of said) job.onToken?.(piece); return { answer: said.length ? said.join('') : '네, 그렇게 할게요.' } } } as unknown as Engine
    const world = { ...await openWorld(root, engine), history: [...history] }
    const { build } = await ownWork(world, message, MENU)
    const { result, trace } = await answer(world, message, { tools: [...MENU, build] })
    return { job: jobs[0], calls: jobs.length, posted: result?.answer, trace, rows: world.history, told: jobs.map(job => `${job.system}\n${job.opening ?? ''}\n${job.prompt}`).join('\n') }
  } finally { await rm(root, { recursive: true, force: true }) }
}

describe('the first line is the lead\'s own words, not a host waiting line', () => {
  const ask = '"답장이 늦어 미안해요"라는 말을 공손한 영문 메일 문장으로 옮겨줘'

  it('a turn with no tool call shows the lead\'s answer alone, with no line above it and no first-line module', () => {
    const store = createBotThreads()
    store.begin('1', ask)
    const reply = '이렇게 쓰면 돼요. I sincerely apologize for my late reply.'
    store.handleEvent({ type: 'chat:token', channel: 'bot-1', text: reply })
    store.handleEvent({ type: 'chat:done', channel: 'bot-1', text: reply })
    expect(store.thread('1').messages.map(message => message.text)).toEqual([ask, reply])
    expect(source('ipc.ts')).toContain('finishProgress(channel, rawText)')
    expect(() => source('first-line.ts')).toThrow()
  })

  it('stack-3: a lookup\'s first line is the lead\'s own, is kept as its own row once the tool call starts, and nothing is held back from the stream', () => {
    const store = createBotThreads()
    store.begin('1', '애플 주식 지금 얼마야')
    store.handleEvent({ type: 'chat:token', channel: 'bot-1', text: '지금 시세 확인할게요.' })
    store.handleEvent({ type: 'chat:first', channel: 'bot-1', id: 't1', key: 'first:t1', text: '지금 시세 확인할게요.' })
    store.handleEvent({ type: 'chat:done', channel: 'bot-1', text: '지금 1주에 181달러예요.' })
    expect(store.thread('1').messages.map(message => [message.text, message.key ?? '', !!message.streaming])).toEqual([['애플 주식 지금 얼마야', '', false], ['지금 시세 확인할게요.', 'first:t1', false], ['지금 1주에 181달러예요.', '', false]])
    const ipc = source('ipc.ts')
    expect(ipc).not.toContain('ack: { channel,')
    expect(ipc).toContain("if (!signal.aborted && !peer && !view?.group && !rewriting) broadcast({ type: 'chat:token', channel, text })")
    expect(ipc).not.toContain('replying')
    expect(source('aside-ipc.ts')).not.toMatch(/asideVoice|heldRounds|quick\(/)
  })

  it('a line the lead writes before a tool call is stored once by the turn\'s own first-line store, and the progress tracker stores none of it', async () => {
    const root = await mkdtemp(join(process.cwd(), 'tmp/c3c-')), paths = await initVault(root, { git: false })
    try {
      const progress = conversationProgress(), channel = 'bot-1'
      turnGoals.set(channel, '우리 강아지 이름은 콩떡이야. 기억해')
      await appendBotTurn(paths, '1', { role: 'user', text: '우리 강아지 이름은 콩떡이야. 기억해', at: 'start' })
      bus.sent.length = 0
      progress.observe({ type: 'chat:token', channel, text: '콩떡이 기억해 둘게요.\n\n' })
      progress.observe({ type: 'bot:step', channel, line: 'keep_in_mind: 콩떡' } as never)
      expect(bus.sent).toEqual([])
      expect((await readBotTranscript(paths, '1')).map(turn => turn.text)).toEqual(['우리 강아지 이름은 콩떡이야. 기억해'])
      expect(source('ipc.ts')).not.toContain('onReset:')
      expect(source('ipc.ts')).toContain("const id = newTurnId(), key = `first:${id}`, said = finishProgress(channel, text)")
    } finally { turnGoals.delete('bot-1'); await rm(root, { recursive: true, force: true }) }
  })

  it('a line that names a step leaves the transcript as it was when a tool call follows it', async () => {
    const root = await mkdtemp(join(process.cwd(), 'tmp/c3c-')), paths = await initVault(root, { git: false })
    try {
      const progress = conversationProgress(), channel = 'bot-1'
      turnGoals.set(channel, 'fixtures/meeting-notes.md 회의록에서 할 일만 뽑아줘')
      await appendBotTurn(paths, '1', { role: 'user', text: 'fixtures/meeting-notes.md 회의록에서 할 일만 뽑아줘', at: 'start' })
      progress.observe({ type: 'chat:token', channel, text: '회의록부터 읽어볼게요.\n\n' })
      progress.observe({ type: 'bot:step', channel, line: 'Read: meeting-notes.md' } as never)
      expect((await readBotTranscript(paths, '1')).map(turn => turn.role)).toEqual(['user'])
    } finally { turnGoals.delete('bot-1'); await rm(root, { recursive: true, force: true }) }
  })

  it('a step line with no tool call after it is simply the start of the answer, one row', async () => {
    const { trace, rows } = await lead('fixtures/meeting-notes.md 읽고 담당자별로 정리해줘', [], ['회의록부터 읽어볼게요.\n\n', '할 일은 세 가지예요.'])
    expect(trace.first?.text).toBe('회의록부터 읽어볼게요.')
    expect(rows.filter(row => row.role === 'assistant')).toEqual([{ role: 'assistant', text: '회의록부터 읽어볼게요.\n\n할 일은 세 가지예요.' }])
  })

  it('a short ask answered with no tool call leaves no line above the answer, and the answer is posted as the model wrote it', () => {
    const store = createBotThreads()
    store.begin('1', ask)
    const reply = '이렇게 쓰면 돼요. I apologize for the late reply.'
    store.handleEvent({ type: 'chat:done', channel: 'bot-1', text: reply })
    expect(store.thread('1').messages.map(message => message.text)).toEqual([ask, reply])
    expect(answerSetInTurn(source('ipc.ts'))).toBe(0)
    expect(source('ipc.ts')).toContain('await deliverAnswer(result.answer, result.asked ? result.options : [], result.files)')
    const rules = sessionRules({ engineId: 'claude', desktop: false, tools: [] })
    expect(rules).toContain(SPEAK_RULE)
    expect(drawnBubbles({ text: `${reply}\n\n- ${reply}` }, 'ko')).toHaveLength(1)
    expect(rules).not.toContain('kept as is after a few warm Korean words')
    expect(source('engine-claude-session.ts')).toContain('if (text && this.turn) this.turn.answer = text')
    expect(source('codex-native.ts')).toContain("if (type === 'agentMessage') turn.answer = text(item['text']) || turn.answer")
    expect(source('ipc.ts')).not.toContain('withoutWorkNote')
    expect(rules).not.toContain('is written again in it')
  })

  it('the renderer streams the lead\'s words as they come and the answer replaces the streaming row', () => {
    const store = createBotThreads()
    store.begin('1', '나 누구랑 일하지?')
    store.handleEvent({ type: 'chat:token', channel: 'bot-1', text: '민호 님이랑 ' })
    expect(store.thread('1').messages.at(-1)?.text).toBe('민호 님이랑 ')
    store.handleEvent({ type: 'chat:done', channel: 'bot-1', text: '민호 님이랑 일하세요.' })
    expect(store.thread('1').messages.map(message => message.text)).toEqual(['나 누구랑 일하지?', '민호 님이랑 일하세요.'])
  })

  it('tells the lead nothing about a pending first line: its words are the answer from the start', async () => {
    const { told } = await lead('애플 주식 지금 얼마야')
    expect(told).not.toMatch(/first line to the person is being sent|already sent to the person this turn/)
  })

  it('the host has no safety line for any ask, and naming the step is the lead\'s alone', async () => {
    for (const message of ['애플 주식 지금 얼마야', '회의록 요약해줘', '요즘 경쟁사 신제품 동향 알아봐줘']) {
      const { calls, trace } = await lead(message, [], ['지금 확인해 볼게요.\n\n'])
      expect(calls, message).toBe(1)
      expect(trace.first?.text, message).toBe('지금 확인해 볼게요.')
    }
    expect(source('answer.ts')).not.toMatch(/SAFETY_LINE|FALLBACK/)
  })

  it('takes thanks, praise and goodbyes to the lead like any message, in one model call, and shows the reply it writes', async () => {
    for (const message of ['오늘 정말 고마웠어요', '덕분에 살았어요', '내일 봐요']) {
      const { calls, posted } = await lead(message, [], ['별말씀을요.'])
      expect(calls, message).toBe(1)
      expect(posted, message).toBe('별말씀을요.')
    }
  })

  it('takes something the person only told to the lead, which sees the thread and writes the answer in one call', async () => {
    const said = '이번 토요일에 동생 결혼식이라 아침 일찍 대전 내려가'
    const { calls, posted, told } = await lead(said, [{ role: 'user', text: '주말에 뭐 할지 아직 몰라' }, { role: 'assistant', text: '천천히 정하셔도 돼요.' }])
    expect(calls).toBe(1)
    expect(posted).toBe('네, 그렇게 할게요.')
    expect(told).toContain('주말에 뭐 할지 아직 몰라')
    expect(told).toContain(said)
    expect(source('answer.ts')).not.toMatch(/told:|onlyTells|TOLD_NOTE/)
    expect(source('ipc.ts')).not.toMatch(/reply: !\(turn\?\.context/)
    expect(source('answer.ts')).not.toMatch(/talked|smallTalkAnswer/)
    expect(source('answer.ts')).not.toContain("'answer' in decided")
  })
})

describe('the lead\'s words stream as written, before and between tool calls', () => {
  const streamed = async (pieces: string[]): Promise<string[]> => {
    const root = await mkdtemp(join(process.cwd(), 'tmp/c3c-'))
    try {
      const engine = { id: 'claude', desktopToolIsolation: true, run: async function* () { yield { type: 'result', text: '' } }, runTools: async (job: { onToken?(text: string): void }) => { await new Promise(done => setTimeout(done, 20)); for (const piece of pieces) job.onToken?.(piece); return { answer: pieces.at(-1)! } } } as unknown as Engine
      const seen: string[] = []
      await answer(await openWorld(root, engine), '분기 실적 슬라이드 정리해줘', { onToken: text => { seen.push(text) } })
      return seen
    } finally { await rm(root, { recursive: true, force: true }) }
  }

  it('holds only an opening of one sentence: every piece the lead streams reaches the thread in order and as written', async () => {
    for (const narration of ['I\'ll read the file first.', 'I\'ll read the sales data and build the monthly summary workbook with a chart.', '3번 슬라이드 제목이 "지역별 실적"으로 되어 있네요. 그 부분만 바꿔요.']) {
      const pieces = [narration, '그 장표의 제목을 "주요 성과"로 바꿨어요.']
      expect((await streamed(pieces)).join(''), narration).toBe(pieces.join(''))
    }
    expect(await streamed(['I\'ll read the file first.', '그 장표의 제목을 "주요 성과"로 바꿨어요.'])).toEqual(['I\'ll read the file first.그 장표의 제목을 "주요 성과"로 바꿨어요.'])
    expect(source('answer.ts')).not.toMatch(/firstLineState|held/)
  })

  it('streams a long round of words in the room\'s language as it comes once it is past an opening, words in another language whole when the step ends, and a plain answer whole', async () => {
    const foreign = 'I will read the sales data first, then build the monthly summary workbook with a chart, and after that I will double-check every total against the source rows before writing the final answer. '.repeat(2)
    const narration = '먼저 파일을 읽고, 그다음 표를 만들고, 마지막으로 합계를 하나씩 맞춰 본 다음에 정리해서 올릴게요. '.repeat(6)
    expect([...narration].length).toBeGreaterThan(200)
    const pieces = narration.match(/.{1,40}/g)!
    expect(await streamed(pieces)).toEqual([pieces[0]! + pieces[1]!, ...pieces.slice(2)])
    expect(await streamed(foreign.match(/.{1,40}/g)!)).toEqual([foreign])
    expect(await streamed(['지금 1달러에 1,385원이에요.'])).toEqual(['지금 1달러에 1,385원이에요.'])
  })

  it('keeps the first line as its own row and every later interim line in the live line, as the model wrote them, and stores no progress turn, with no language check by the host; the Korean rule is in the prompt', async () => {
    const store = createBotThreads()
    store.begin('1', 'fixtures/meeting-notes.md 팀에 공유하기 좋게 정리해줘')
    store.handleEvent({ type: 'chat:token', channel: 'bot-1', text: 'I\'ll read the file first.' })
    store.handleEvent({ type: 'chat:first', channel: 'bot-1', id: 'f1', key: 'first:f1', text: 'I\'ll read the file first.' })
    store.handleEvent({ type: 'chat:done', channel: 'bot-1', text: '결정사항이랑 할 일 위주로 정리했어요.' })
    expect(store.thread('1').messages.map(message => message.text)).toEqual(['fixtures/meeting-notes.md 팀에 공유하기 좋게 정리해줘', 'I\'ll read the file first.', '결정사항이랑 할 일 위주로 정리했어요.'])
    expect(sessionRules({ engineId: 'claude', desktop: false, tools: [] })).toContain(SPEAK_RULE)
    store.begin('2', '도시 네 곳 날씨 정리해줘')
    store.handleEvent({ type: 'chat:first', channel: 'bot-2', id: 'f2', key: 'first:f2', text: '날씨부터 볼게요.' })
    store.handleEvent({ type: 'bot:step', channel: 'bot-2', line: 'said: 셋 중 둘은 끝났어요.' })
    expect(store.thread('2').workLines).toEqual(['said: 셋 중 둘은 끝났어요.'])
    expect(store.thread('2').messages.map(message => message.text)).toEqual(['도시 네 곳 날씨 정리해줘', '날씨부터 볼게요.', ''])
    store.begin('3', 'Read all four items')
    store.handleEvent({ type: 'chat:first', channel: 'bot-3', id: 'f3', key: 'first:f3', text: 'Reading them now.' })
    store.handleEvent({ type: 'bot:step', channel: 'bot-3', line: 'said: Two of four are done.' })
    expect(store.thread('3').workLines).toEqual(['said: Two of four are done.'])
    expect(store.thread('3').messages.some(message => message.progress)).toBe(false)

    const root = await mkdtemp(join(process.cwd(), 'tmp/c3c-')), paths = await initVault(root, { git: false })
    try {
      const progress = conversationProgress()
      turnGoals.set('bot-9', 'fixtures/sales.csv로 월별 합계 엑셀 만들고 차트도 넣어줘')
      await appendBotTurn(paths, '9', { role: 'user', text: 'fixtures/sales.csv로 월별 합계 엑셀 만들고 차트도 넣어줘', at: 'start' })
      progress.observe({ type: 'chat:token', channel: 'bot-9', text: 'I\'ll read the sales data and build the monthly summary workbook with a chart.' })
      progress.observe({ type: 'chat:token', channel: 'bot-9', text: '월별 합계는 다 넣었어요.' })
      expect((await readBotTranscript(paths, '9')).filter(turn => turn.progress)).toEqual([])
    } finally { turnGoals.delete('bot-9'); await rm(root, { recursive: true, force: true }) }
  })
})

describe('short asks, statements and corrections', () => {
  it('gives a short ask to write, reword, pick or translate the same menu and call shape as a file or deck ask: no short rules, the small tier, no light effort', async () => {
    const asks = ['송년회 초대 문구 한 줄 지어줘', '이 메모 더 다정하게 바꿔줘', '야유회 장소 두 곳만 추천해줘', '사내 봉사활동 소개 슬라이드 4장 만들어줘', '창고 재고 파일 열어서 볼펜 몇 개 남았는지 알려줘']
    const jobs = await Promise.all(asks.map(async ask => (await lead(ask)).job!))
    for (const [at, job] of jobs.entries()) {
      expect(job.tools.map(one => one.name), asks[at]).toEqual(jobs[0]!.tools.map(one => one.name))
      expect(job.tools.map(one => one.name), asks[at]).toEqual(expect.arrayContaining(LEAD_MENU))
      expect(job.system, asks[at]).toBe(jobs[0]!.system)
      expect(job.tier, asks[at]).toBe('small')
      expect(job.effort, asks[at]).toBeUndefined()
    }
  })

  it('takes a correction to the lead as typed, with the ask before it in the history and no host note on what is asked now', async () => {
    const earlier = [{ role: 'user' as const, text: '본관 식당 이번 주 메뉴 정리해줘' }, { role: 'assistant' as const, text: '본관 식당 메뉴를 요일별로 정리했어요.' }]
    const { job, told } = await lead('아니 그거 말고 별관 식당 걸로', earlier)
    expect(job!.prompt).toContain('아니 그거 말고 별관 식당 걸로')
    expect(told).toContain('본관 식당 이번 주 메뉴 정리해줘')
    expect(told).not.toContain('What the person asks for now')
    expect(told).not.toContain('The person then changed it')
    expect(source('answer.ts')).not.toMatch(/routeAsk|askNow|isCorrection/)
  })
})

describe('desk tool menus', () => {
  it('builds the same menu whether or not the message asks for a check, and the send path reads no wording to pick tools', async () => {
    const plain = (await lead('사내 봉사활동 소개 슬라이드 4장 만들어줘')).job!.tools.map(one => one.name)
    for (const message of ['사내 봉사활동 소개 슬라이드 4장 만들고 숫자 맞는지 확인까지 해줘', 'Build the volunteer deck and double-check the numbers', '봉사활동 슬라이드 4장 만들고 끝나면 숫자를 한 줄씩 대조해 줘']) {
      expect((await lead(message)).job!.tools.map(one => one.name), message).toEqual(plain)
    }
    const ipc = source('ipc.ts')
    expect(ipc).not.toMatch(/asksForCheck|resultCheckTool|report_result_check/)
  })

  it('gives a remember, tidy, note, short-ask and deck turn the same chat menu of what the caller passed plus build, with no kind table in between', async () => {
    for (const message of ['우리 팀 회식은 매달 셋째 주 목요일이야', '공유 폴더 사진들 날짜별로 나눠줘', 'fixtures/weekly-sync.md 메모에서 결정된 것만 추려줘', '송년회 초대 문구 한 줄 지어줘', '사내 봉사활동 소개 슬라이드 4장 만들어줘']) {
      const names = (await lead(message)).job!.tools.map(one => one.name)
      expect(names, message).toEqual(expect.arrayContaining(LEAD_MENU))
      expect(names.filter(name => ['ppt_build', 'file_edit_package'].includes(name)), message).toEqual([])
    }
    const answerSource = source('answer.ts')
    expect(answerSource).toContain('...chat.filter(tool => tool.name !== BUILD_TOOL.name), ...making')
    expect(answerSource).not.toMatch(/DESK_TOOLS|deskMenu|closingBuilds/)
  })

  it('ends a tidy-up with counts per kind and answers a note in the chat', () => {
    expect(COLLEAGUE_RULE).not.toContain('sorted files are counts per kind')
    expect(SPEAK_RULE.match(/offer/g)).toHaveLength(1)
    expect(promptParts({ desktop: false, tools: MENU.map(one => one.name) }).speak).toBe(SPEAK_RULE)
    expect(COLLEAGUE_RULE).not.toContain('of a short note is answered in the chat')
    expect(COLLEAGUE_RULE).toContain('Never invent a result or a figure.')
  })
})

describe('a delivered answer is shown alone', () => {
  const reason = 'Unverified collection items (2/6): 한라산: The cited observation does not establish this item\'s limitation.'
  const wrapped = `Not verified as complete.\n\n${reason}\n\nUnverified response:\n덜 걷는 곳으로 세 군데 골랐어요.\n\n1. 해안도로 드라이브`

  it('posts the model\'s words with no reason wrapped around them, and an old wrapped turn still shows only its answer', () => {
    expect(displayTaskAnswer(wrapped, 'ko')).toBe('덜 걷는 곳으로 세 군데 골랐어요.\n\n1. 해안도로 드라이브')
    expect(displayTaskAnswer(wrapped, 'ko')).not.toMatch(/Unverified|확인하지 못한|현재까지/)
    const empty = 'Not verified as complete.\n\nThe last batch stopped before all pages were read. Inspect the current state and continue only unfinished reads.'
    expect(displayTaskAnswer(empty, 'ko')).not.toMatch(/[A-Za-z]{4,}/)
    for (const file of ['ipc.ts', 'team-runner.ts']) expect(source(file)).not.toMatch(/answerOnly|Not verified as complete/)
  })


})
