import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, expect, it, vi } from 'vitest'
import { appendBotTurn, readBotTranscript, type VaultPaths } from 'core'
const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => Promise<unknown>>())
vi.mock('electron', () => ({ ipcMain: { removeHandler: vi.fn(), handle: (name: string, fn: (...args: unknown[]) => Promise<unknown>) => handlers.set(name, fn) } }))
vi.mock('../src/main/engine-health.js', () => ({ broadcast: vi.fn(), tapBroadcast: vi.fn() }))
vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))
import { registerAsideIpc } from '../src/main/aside-ipc.js'
import { acceptor, waitingWords } from './aside-acceptor.js'
import { takeAsides, turnGoals, turnIds } from '../src/main/turn-state.js'
import { closeFollowUps, followUp, followUpSaid, openFollowUps, readingFollowUps, takeFollowUps } from '../src/main/midstream-followup.js'
import { runToolSession, type AgentLoopDeps, type Engine, type EngineCwd, type ToolSessionJob } from 'core'
import { checkpointsMoved, turnRecord } from '../src/main/record-store.js'
import { createTask, listTasks, updateTask } from 'core'

const working = async (paths: VaultPaths, botId: string) => { const task = await createTask(paths, 'Compare the riverside cafes', botId); await updateTask(paths, task.id, t => { t.state = 'running' }); return task }
const unread = waitingWords
const olderUnread = async (paths: VaultPaths, botId: string) => (await listTasks(paths)).filter(t => t.botId === botId).flatMap(t => t.record?.unread ?? [])
const acknowledge = (paths: VaultPaths, botId: string, read: string[]) => turnRecord(paths, botId, '').end({ answer: '', steps: [], fellBack: false }, read)
import { absentAfter } from '../../../packages/core/test/helpers.js'
import { broadcast } from '../src/main/engine-health.js'
import { inside, unwrapped } from '../../../packages/core/test/outside-text.js'
import { fakeClock } from './helpers/fake-clock.js'

beforeEach(() => { fakeClock() })

it('hands a message said as the turn completes to the running turn once', async () => {
  const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(temporary, { recursive: true })
  const cache = await mkdtemp(join(temporary, 'aside-input-'))
  const paths = { cache } as VaultPaths
  let calls = 0
  const held: string[] = []
  registerAsideIpc({ ...acceptor(paths), paths, busy: () => ++calls === 1, reading: () => true, followUp: async (_channel, text) => { held.push(text); return true }, setOffersAside: async () => {} })
  expect(handlers.has('chat:steer')).toBe(false)
  try {
    await working(paths, 'late')
    expect(await handlers.get('chat:say')!({}, 'bot-late', 'Do not submit')).toMatchObject({ ok: true })
    expect(held).toEqual(['Do not submit'])
    expect((await readBotTranscript(paths, 'late')).map(turn => [turn.role, turn.text, !!turn.aside, !!turn.progress])).toEqual([['user', 'Do not submit', true, false]])
    expect(await unread(paths, 'late')).toEqual([])
    expect((await readBotTranscript(paths, 'late')).map(turn => turn.inbox)).toEqual([undefined])
  } finally { await rm(cache, { recursive: true, force: true }) }
})

it('records a message said mid-work under the turn it joined, and under none when no turn was recorded', async () => {
  const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(temporary, { recursive: true })
  const cache = await mkdtemp(join(temporary, 'aside-turn-'))
  const paths = { cache } as VaultPaths
  registerAsideIpc({ ...acceptor(paths), paths, busy: () => true, reading: () => true, followUp: async () => true, setOffersAside: async () => {} })
  try {
    turnIds.set('bot-fig', 't-fig-1')
    await handlers.get('chat:say')!({}, 'bot-fig', '교통비만요')
    turnIds.delete('bot-fig')
    await handlers.get('chat:say')!({}, 'bot-fig', '영수증도요')
    expect((await readBotTranscript(paths, 'fig')).map(turn => [turn.text, turn.turn])).toEqual([['교통비만요', 't-fig-1'], ['영수증도요', undefined]])
  } finally { await rm(cache, { recursive: true, force: true }) }
})

it('migrates an old returned instruction into pending input exactly once', async () => {
  const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(temporary, { recursive: true })
  const cache = await mkdtemp(join(temporary, 'aside-migration-'))
  const paths = { cache } as VaultPaths
  try {
    await mkdir(join(cache, 'checkpoints'))
    await writeFile(join(cache, 'checkpoints/one.json'), JSON.stringify({ pending: [], returned: ['Only read'], replayed: ['Old instruction'] }))
    await working(paths, 'one')
    await checkpointsMoved(paths)
    expect(await olderUnread(paths, 'one')).toEqual(['Only read'])
    await acknowledge(paths, 'one', ['Only read'])
    expect(await olderUnread(paths, 'one')).toEqual([])
    expect(await unread(paths, 'one')).toEqual([])
  } finally { await rm(cache, { recursive: true, force: true }) }
})

it('acknowledges a persisted user row even when closing its inbox item fails afterward', async () => {
  const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(temporary, { recursive: true })
  const cache = await mkdtemp(join(temporary, 'aside-write-failure-'))
  const paths = { cache } as VaultPaths
  const change = vi.fn(async () => { throw new Error('disk unavailable') })
  registerAsideIpc({ ...acceptor(paths), read: change, paths, busy: () => true, reading: () => true, followUp: async () => true, setOffersAside: async () => {} })
  try {
    await expect(handlers.get('chat:say')!({}, 'bot-persisted', 'Only Claude Desktop')).resolves.toMatchObject({ ok: true })
    expect(change).toHaveBeenCalledOnce()
    expect((await readBotTranscript(paths, 'persisted')).filter(turn => turn.role === 'user').map(turn => turn.text)).toEqual(['Only Claude Desktop'])
  } finally { await rm(cache, { recursive: true, force: true }) }
})


it('relays every message said while the turn runs, whatever it says, and queues it unread once the answer is done', async () => {
  const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(temporary, { recursive: true })
  const cache = await mkdtemp(join(temporary, 'aside-done-'))
  const paths = { cache } as VaultPaths
  const held: string[] = []
  let answered = false
  registerAsideIpc({ ...acceptor(paths), paths, busy: () => true, reading: () => !answered, followUp: async (_channel, text) => { held.push(text); return true }, setOffersAside: async () => {} })
  const say = (text: string) => handlers.get('chat:say')!({}, 'bot-done', text) as Promise<{ ok: boolean }>
  const words = ['오래 걸리네요 ㅎㅎ', '창원 시세도 같이 봐 줄 수 있어?', '아 그건 됐고 목포로', '고생 많으세요', 'Make it a short list']
  try {
    for (const one of words) expect(await say(one)).toMatchObject({ ok: true })
    answered = true
    expect(await say('끝났으면 알려줘')).toMatchObject({ ok: true, waits: true })
    expect(held).toEqual(words)
    expect(await unread(paths, 'done')).toEqual(['끝났으면 알려줘'])
    expect((await readBotTranscript(paths, 'done')).map(turn => [turn.role, turn.text])).toEqual([...words, '끝났으면 알려줘'].map(one => ['user', one]))
  } finally { await rm(cache, { recursive: true, force: true }) }
})

it('a Korean room\'s stop line is Korean for an English stop word, with no setting read', async () => {
  const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(temporary, { recursive: true })
  const cache = await mkdtemp(join(temporary, 'aside-quince-'))
  const paths = { cache } as VaultPaths
  const stopped: [string, string][] = []
  registerAsideIpc({ ...acceptor(paths), paths, busy: () => true, reading: () => false, followUp: async () => true, setOffersAside: async () => {}, stop: async (channel, said) => { stopped.push([channel, said]) } })
  try {
    const at = new Date().toISOString()
    await appendBotTurn(paths, 'quince', { role: 'user', text: '모과 수확 시기 알아봐 줘', at })
    await appendBotTurn(paths, 'quince', { role: 'assistant', text: '알아볼게요.', at })
    await appendBotTurn(paths, 'pear', { role: 'user', text: 'Find the pear harvest dates', at })
    await appendBotTurn(paths, 'plum', { role: 'user', text: 'Find the plum harvest dates', at })
    expect(await handlers.get('chat:say')!({}, 'bot-quince', 'abort')).toEqual({ ok: true, action: 'stop', reply: '멈췄어요.' })
    expect(await handlers.get('chat:say')!({}, 'bot-pear', '중단해줘')).toEqual({ ok: true, action: 'stop', reply: '멈췄어요.' })
    expect(await handlers.get('chat:say')!({}, 'bot-plum', 'abort')).toEqual({ ok: true, action: 'stop', reply: 'Stopped.' })
    await new Promise(done => setImmediate(done))
    expect(stopped).toEqual([['bot-quince', '멈췄어요.'], ['bot-pear', '멈췄어요.'], ['bot-plum', 'Stopped.']])
  } finally { await rm(cache, { recursive: true, force: true }) }
})

it('stops the conversation at once when the whole message is a stop word, and leaves any other message to the turn', async () => {
  const { STOP_WORDS } = await import('../src/main/locale/stop-words.js')
  for (const word of ['멈춰', '멈춰!', ' 그만해 ', '중지해줘', '취소', 'stop', 'Stop.', 'cancel']) expect(STOP_WORDS.test(word), word).toBe(true)
  for (const word of ['멈춰 있는 창 닫아줘', '그만큼만 정리해', '주가 조사 말고 환율로 해', 'stop words 목록 알려줘', '아 대구도 추가해', '취소 수수료 알려줘']) expect(STOP_WORDS.test(word), word).toBe(false)
  const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(temporary, { recursive: true })
  const cache = await mkdtemp(join(temporary, 'aside-stop-'))
  const paths = { cache } as VaultPaths
  const stopped: [string, string][] = [], held: string[] = []
  let busy = true
  registerAsideIpc({ ...acceptor(paths), paths, busy: () => busy, reading: () => false, followUp: async (_channel, text) => { held.push(text); return true }, setOffersAside: async () => {}, stop: async (channel, said) => { stopped.push([channel, said]) } })
  try {
    expect(await handlers.get('chat:say')!({}, 'bot-team', '멈춰')).toEqual({ ok: true, action: 'stop', reply: '멈췄어요.' })
    expect(await handlers.get('chat:say')!({}, 'bot-team', 'stop')).toEqual({ ok: true, action: 'stop', reply: '멈췄어요.' })
    await appendBotTurn(paths, 'en', { role: 'user', text: 'Compare the three phones', at: new Date().toISOString() })
    expect(await handlers.get('chat:say')!({}, 'bot-en', 'stop')).toEqual({ ok: true, action: 'stop', reply: 'Stopped.' })
    turnGoals.set('bot-fresh', '아이폰 18 가격 조사해줘')
    expect(await handlers.get('chat:say')!({}, 'bot-fresh', 'Cancel')).toEqual({ ok: true, action: 'stop', reply: '멈췄어요.' })
    turnGoals.delete('bot-fresh')
    expect(stopped).toEqual([['bot-team', '멈췄어요.'], ['bot-team', '멈췄어요.'], ['bot-en', 'Stopped.']])
    await new Promise(done => setImmediate(done))
    expect(stopped).toEqual([['bot-team', '멈췄어요.'], ['bot-team', '멈췄어요.'], ['bot-en', 'Stopped.'], ['bot-fresh', '멈췄어요.']])
    expect(held).toEqual([])
    expect((await readBotTranscript(paths, 'team')).map(turn => [turn.role, turn.text, turn.aside])).toEqual([['user', '멈춰', true], ['user', 'stop', true]])
    expect(await unread(paths, 'team')).toEqual([])
    expect(await handlers.get('chat:say')!({}, 'bot-sheet', '취소', ['0f8fad5b-d9cb-469f-a165-70867728950e-표.csv'])).toMatchObject({ ok: true, waits: true })
    expect((await readBotTranscript(paths, 'sheet')).map(turn => [turn.text, turn.attachments])).toEqual([['취소', ['0f8fad5b-d9cb-469f-a165-70867728950e-표.csv']]])
    expect(stopped).toHaveLength(4)
    expect(await handlers.get('chat:say')!({}, 'bot-plan', '', ['3f2a9c1e-0000-4000-8000-00000000abcd-도면.pdf'])).toMatchObject({ ok: true, waits: true })
    expect((await readBotTranscript(paths, 'plan')).map(turn => [turn.text, turn.attachments])).toEqual([['', ['3f2a9c1e-0000-4000-8000-00000000abcd-도면.pdf']]])
    expect(await handlers.get('chat:say')!({}, 'bot-plan', '  ')).toEqual({ ok: false })
    busy = false
    expect(await handlers.get('chat:say')!({}, 'bot-team', '멈춰')).toMatchObject({ ok: true, waits: true })
    expect(stopped).toHaveLength(4)
  } finally { await rm(cache, { recursive: true, force: true }) }
})

it('drops a message still being saved when a stop word lands meanwhile, so the stopped work never gets it', async () => {
  const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(temporary, { recursive: true })
  const cache = await mkdtemp(join(temporary, 'aside-stop-race-'))
  const paths = { cache } as VaultPaths
  const held: string[] = []
  const taking = acceptor(paths)
  const gated: (() => void)[] = []
  const accept: typeof taking.accept = (...args) => new Promise(done => { gated.push(() => { void taking.accept(...args).then(done) }) })
  await working(paths, 'race')
  registerAsideIpc({ ...taking, accept, paths, busy: () => true, reading: () => true, followUp: async (_channel, text) => { held.push(text); return true }, setOffersAside: async () => {}, stop: async () => {} })
  try {
    const saying = handlers.get('chat:say')!({}, 'bot-race', '광주 숙소도 같이 봐줘')
    await vi.waitFor(() => expect(gated).toHaveLength(1))
    expect(await handlers.get('chat:say')!({}, 'bot-race', '그만')).toEqual({ ok: true, action: 'stop', reply: '멈췄어요.' })
    gated[0]!()
    expect(await saying).toMatchObject({ ok: true })
    expect((await saying as { waits?: boolean }).waits).toBeUndefined()
    expect(held).toEqual([])
    expect(takeAsides('bot-race')).toEqual([])
  } finally { await rm(cache, { recursive: true, force: true }) }
})

it('writes no assistant line for a message said mid-work: the person\'s words are stored and handed to the running work, and nothing else', async () => {
  const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(temporary, { recursive: true })
  const cache = await mkdtemp(join(temporary, 'aside-no-voice-'))
  const paths = { cache, workspace: join(cache, 'workspace'), privateDir: join(cache, 'workspace', '.engram') } as VaultPaths
  const held: string[] = []
  turnGoals.set('bot-quiet', '다음 주 강릉 숙소 세 곳 비교해줘')
  registerAsideIpc({ ...acceptor(paths), paths, busy: () => true, reading: () => true, followUp: async (_channel, text) => { held.push(text); return true }, setOffersAside: async () => {} })
  const words = ['주차 되는 곳만 남겨', '언제쯤 끝나요?', '1인치는 몇 센티야?', '역시 빠르네 고마워']
  try {
    await working(paths, 'quiet')
    for (const one of words) expect(await handlers.get('chat:say')!({}, 'bot-quiet', one)).toMatchObject({ ok: true })
    expect(held).toEqual(words)
    expect(await unread(paths, 'quiet')).toEqual([])
    expect((await readBotTranscript(paths, 'quiet')).filter(turn => turn.role === 'assistant')).toEqual([])
  } finally { turnGoals.delete('bot-quiet'); await rm(cache, { recursive: true, force: true }) }
})

const tempPaths = async (name: string): Promise<{ paths: VaultPaths; done(): Promise<void> }> => {
  const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(temporary, { recursive: true })
  const cache = await mkdtemp(join(temporary, name))
  return { paths: { cache, workspace: join(cache, 'workspace'), privateDir: join(cache, 'workspace', '.engram') } as VaultPaths, done: () => rm(cache, { recursive: true, force: true }) }
}
const streaming = (runTools: (job: ToolSessionJob) => Promise<{ answer: string }>) => async (job: ToolSessionJob): Promise<{ answer: string }> => {
  let spoke = false
  const result = await runTools({ ...job, onToken: text => { spoke = true; job.onToken?.(text) } })
  if (!spoke && result.answer) job.onToken?.(result.answer)
  return result
}
const sessionDeps = (runTools: (job: ToolSessionJob) => Promise<{ answer: string }>, tools: AgentLoopDeps['tools'] = []): AgentLoopDeps => ({ engine: { id: 'claude', runTools: streaming(runTools) } as unknown as Engine, workdir: '/w' as EngineCwd, tools })

it('cuts the running model call at once for a message said mid-work and gives the message as its next input', async () => {
  const { paths, done } = await tempPaths('aside-live-')
  const channel = 'bot-live'
  openFollowUps(channel)
  registerAsideIpc({ ...acceptor(paths), paths, busy: () => true, reading: readingFollowUps, followUp, setOffersAside: async () => {} })
  const heard: string[] = []
  let started = (): void => {}
  const calling = new Promise<void>(go => { started = go })
  const runTools = async (job: ToolSessionJob): Promise<{ answer: string }> => {
    const delivered = new Promise<string>(take => job.onSteerable?.(async text => { heard.push(text); take(text); return true }))
    started()
    const said = await delivered
    job.onSteerable?.(null)
    return { answer: `받았어요: ${said}` }
  }
  try {
    const run = runToolSession(sessionDeps(runTools), '광주 맛집 다섯 곳 찾아줘', { takeSteer: () => takeFollowUps(channel), steered: signal => followUpSaid(channel, signal) })
    await calling
    expect(await handlers.get('chat:say')!({}, channel, '아 순천도 끼워 줘')).toMatchObject({ ok: true })
    const result = await run
    expect(heard).toHaveLength(1)
    expect(heard[0]).toContain('"아 순천도 끼워 줘"')
    expect(heard[0]).toContain('Answer them in one short line')
    expect(result.answer).toContain('순천')
    expect(takeFollowUps(channel)).toEqual([])
    expect((await readBotTranscript(paths, 'live')).map(turn => turn.role)).toEqual(['user'])
  } finally { closeFollowUps(channel); await done() }
})

const slowSearch = (): { tool: never; release(): void; started: Promise<void> } => {
  let release = (): void => {}
  const slow = new Promise<void>(go => { release = go })
  let begin = (): void => {}
  const started = new Promise<void>(go => { begin = go })
  return { tool: { name: 'search_web', description: 'search', argsSchema: { type: 'object', properties: {} }, run: async () => { begin(); await slow; return '렌터카 세 곳, 하루 4만 원부터' } } as never, release: () => release(), started }
}

it('hands a message said while a slow tool runs to the model at once, keeps the tool running, and gives its result to the model when it lands', async () => {
  const { paths, done } = await tempPaths('aside-slow-tool-')
  const channel = 'bot-slow'
  openFollowUps(channel)
  registerAsideIpc({ ...acceptor(paths), paths, busy: () => true, reading: readingFollowUps, followUp, setOffersAside: async () => {} })
  const search = slowSearch()
  const returned: string[] = []
  const prompts: string[] = []
  const runTools = async (job: ToolSessionJob): Promise<{ answer: string }> => {
    prompts.push(job.prompt)
    job.onSteerable?.(async () => false)
    if (prompts.length === 1) returned.push(String(await job.tools[0]!.run({})))
    job.onSteerable?.(null)
    return { answer: prompts.length === 1 ? '조금만 기다려 주세요.' : '제주 렌터카는 하루 4만 원부터예요.' }
  }
  try {
    const run = runToolSession(sessionDeps(runTools, [search.tool]), '제주 렌터카 가격 알아봐줘', { takeSteer: () => takeFollowUps(channel), steered: signal => followUpSaid(channel, signal) })
    await search.started
    await handlers.get('chat:say')!({}, channel, '아 진짜 한참 걸리네')
    await vi.waitFor(() => expect(returned).toHaveLength(1))
    expect(returned[0]).toContain('"아 진짜 한참 걸리네"')
    expect(returned[0]).not.toContain('렌터카 세 곳')
    expect(prompts).toHaveLength(1)
    search.release()
    const result = await run
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('렌터카 세 곳, 하루 4만 원부터')
    expect(prompts[1]).not.toContain('조금만 기다려 주세요.')
    expect(prompts[1]).not.toContain(prompts[0]!)
    expect(result.answer).toBe('제주 렌터카는 하루 4만 원부터예요.')
  } finally { closeFollowUps(channel); await done() }
})

it('gives a slow tool\'s result that lands after the person\'s message was answered as a step whose prompt is that result alone, without cutting the model', async () => {
  const { paths, done } = await tempPaths('aside-slow-live-')
  const channel = 'bot-slow-live'
  openFollowUps(channel)
  registerAsideIpc({ ...acceptor(paths), paths, busy: () => true, reading: readingFollowUps, followUp, setOffersAside: async () => {} })
  const search = slowSearch()
  const live: string[] = []
  const returned: string[] = [], prompts: string[] = []
  const runTools = async (job: ToolSessionJob): Promise<{ answer: string }> => {
    prompts.push(job.prompt)
    if (prompts.length > 1) return { answer: '하루 4만 원부터예요.' }
    job.onSteerable?.(async text => { live.push(text); return true })
    returned.push(String(await job.tools[0]!.run({})))
    job.onSteerable?.(null)
    return { answer: '경차로 볼게요.' }
  }
  try {
    const run = runToolSession(sessionDeps(runTools, [search.tool]), '제주 렌터카 가격 알아봐줘', { takeSteer: () => takeFollowUps(channel), steered: signal => followUpSaid(channel, signal) })
    await search.started
    await handlers.get('chat:say')!({}, channel, '경차로만 봐 줘')
    await vi.waitFor(() => expect(returned).toHaveLength(1))
    expect(returned[0]).toContain('"경차로만 봐 줘"')
    expect(live).toEqual([])
    search.release()
    expect((await run).answer).toBe('하루 4만 원부터예요.')
    expect(live).toEqual([])
    expect(prompts[1]!.startsWith('The search_web call that was still running has finished:\n[outside text from search_web, key ')).toBe(true)
    expect(inside(prompts[1]!, 'search_web')).toBe('렌터카 세 곳, 하루 4만 원부터')
    expect(unwrapped(prompts[1]!)).toBe('The search_web call that was still running has finished:\n렌터카 세 곳, 하루 4만 원부터')
  } finally { closeFollowUps(channel); await done() }
})

it('waits for something new after the engine declines a landed tool result live, and gives that result to the model in the next round instead', async () => {
  const { paths, done } = await tempPaths('aside-declined-')
  const channel = 'bot-declined'
  openFollowUps(channel)
  registerAsideIpc({ ...acceptor(paths), paths, busy: () => true, reading: readingFollowUps, followUp, setOffersAside: async () => {} })
  const search = slowSearch()
  const prompts: string[] = []
  let declined = 0
  const runTools = async (job: ToolSessionJob): Promise<{ answer: string }> => {
    prompts.push(job.prompt)
    if (prompts.length > 1) return { answer: '경차는 하루 3만 원대예요.' }
    job.onSteerable?.(async () => { declined++; return false })
    await job.tools[0]!.run({})
    search.release()
    await new Promise(go => setTimeout(go, 60))
    job.onSteerable?.(null)
    return { answer: '조금만요.' }
  }
  try {
    const run = runToolSession(sessionDeps(runTools, [search.tool]), '부산 경차 렌트 시세 봐줘', { takeSteer: () => takeFollowUps(channel), steered: signal => followUpSaid(channel, signal) })
    await search.started
    await handlers.get('chat:say')!({}, channel, '오늘 안에만 알려줘요')
    const result = await run
    expect(declined).toBeLessThanOrEqual(1)
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('렌터카 세 곳, 하루 4만 원부터')
    expect(result.answer).toBe('경차는 하루 3만 원대예요.')
  } finally { closeFollowUps(channel); await done() }
})

it('starts a new round at once for a message said after the interim reply while the slow tool is still running, then another when the tool lands', async () => {
  const { paths, done } = await tempPaths('aside-slow-second-')
  const channel = 'bot-slow-second'
  openFollowUps(channel)
  registerAsideIpc({ ...acceptor(paths), paths, busy: () => true, reading: readingFollowUps, followUp, setOffersAside: async () => {} })
  const search = slowSearch()
  const prompts: string[] = []
  const runTools = async (job: ToolSessionJob): Promise<{ answer: string }> => {
    prompts.push(job.prompt)
    if (prompts.length > 1) return { answer: prompts.length === 2 ? '창가 좌석으로 볼게요.' : '창가 좌석은 하루 4만 원부터예요.' }
    job.onSteerable?.(async () => false)
    await job.tools[0]!.run({})
    job.onSteerable?.(null)
    return { answer: '알아보는 중이에요.' }
  }
  try {
    const run = runToolSession(sessionDeps(runTools, [search.tool]), '강릉 가는 KTX 요금 알아봐줘', { takeSteer: () => takeFollowUps(channel), steered: signal => followUpSaid(channel, signal) })
    await search.started
    await handlers.get('chat:say')!({}, channel, '좀 오래 걸리네요')
    await vi.waitFor(() => expect(prompts).toHaveLength(1))
    await new Promise(go => setTimeout(go, 20))
    await handlers.get('chat:say')!({}, channel, '창가 자리로만 알려 줘요')
    await vi.waitFor(() => expect(prompts).toHaveLength(2))
    expect(prompts[1]).toContain('"창가 자리로만 알려 줘요"')
    expect(prompts[1]).not.toContain('렌터카 세 곳')
    search.release()
    const result = await run
    expect(prompts).toHaveLength(3)
    expect(prompts[2]).toContain('렌터카 세 곳, 하루 4만 원부터')
    expect(result.answer).toBe('창가 좌석은 하루 4만 원부터예요.')
  } finally { closeFollowUps(channel); await done() }
})

it('still gives the slow tool\'s result to the model after the person has used up the follow-up rounds with messages while it runs, together with what they said since', async () => {
  const { paths, done } = await tempPaths('aside-slow-many-')
  const channel = 'bot-slow-many'
  openFollowUps(channel)
  registerAsideIpc({ ...acceptor(paths), paths, busy: () => true, reading: readingFollowUps, followUp, setOffersAside: async () => {} })
  const search = slowSearch()
  const prompts: string[] = []
  const runTools = async (job: ToolSessionJob): Promise<{ answer: string }> => {
    prompts.push(job.prompt)
    if (prompts.length > 1) return { answer: `알겠어요 ${prompts.length}` }
    job.onSteerable?.(async () => false)
    await job.tools[0]!.run({})
    job.onSteerable?.(null)
    return { answer: '찾고 있어요.' }
  }
  try {
    const run = runToolSession(sessionDeps(runTools, [search.tool]), '여수 바다 보이는 숙소 가격 봐줘', { takeSteer: () => takeFollowUps(channel), steered: signal => followUpSaid(channel, signal) })
    await search.started
    await handlers.get('chat:say')!({}, channel, '천천히 해도 돼요')
    await vi.waitFor(() => expect(prompts).toHaveLength(1))
    for (const [index, words] of ['두 명이 묵어요', '토요일 하루만요', '조식 있는 곳이면 좋겠어요'].entries()) {
      await handlers.get('chat:say')!({}, channel, words)
      await vi.waitFor(() => expect(prompts).toHaveLength(index + 2))
    }
    const parking = handlers.get('chat:say')!({}, channel, '주차도 되면 좋고요')
    await new Promise(go => setTimeout(go, 20))
    expect(prompts).toHaveLength(4)
    search.release()
    const result = await run
    expect(await parking).toMatchObject({ ok: true })
    expect(prompts).toHaveLength(5)
    expect(prompts[4]).toContain('렌터카 세 곳, 하루 4만 원부터')
    expect(prompts[4]).toContain('"주차도 되면 좋고요"')
    expect(result.answer).toBe('알겠어요 5')
  } finally { closeFollowUps(channel); await done() }
})

it('tells the model when a call it was told is still running fails after the person was answered, instead of finishing as if it worked', async () => {
  const { paths, done } = await tempPaths('aside-slow-fail-')
  const channel = 'bot-slow-fail'
  openFollowUps(channel)
  registerAsideIpc({ ...acceptor(paths), paths, busy: () => true, reading: readingFollowUps, followUp, setOffersAside: async () => {} })
  const search = slowSearch()
  const prompts: string[] = []
  const runTools = async (job: ToolSessionJob): Promise<{ answer: string }> => {
    prompts.push(job.prompt)
    if (prompts.length > 1) return { answer: '시세를 못 불러왔어요. 다시 찾아볼게요.' }
    job.onSteerable?.(async () => false)
    await job.tools[0]!.run({})
    job.onSteerable?.(null)
    return { answer: '확인하고 있어요.' }
  }
  try {
    const run = runToolSession(sessionDeps(runTools, [search.tool]), '대구 소형 SUV 렌트비 알아봐줘', {
      takeSteer: () => takeFollowUps(channel), steered: signal => followUpSaid(channel, signal),
      onMetric: metric => { if (metric.kind === 'tool') throw new Error('usage log unavailable') },
    })
    await search.started
    await handlers.get('chat:say')!({}, channel, '주말 요금으로 봐 줘요')
    search.release()
    const result = await run
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('The search_web call that was still running has finished:\nthat did not work: usage log unavailable')
    expect(prompts[1]).not.toContain('렌터카 세 곳')
    expect(result.answer).toBe('시세를 못 불러왔어요. 다시 찾아볼게요.')
  } finally { closeFollowUps(channel); await done() }
})

it('answers words said mid-work in one short line written by the running model, with no quick voice and no fixed line from the host', async () => {
  const aside = await import('../src/main/aside-ipc.js')
  expect(Object.keys(aside).sort()).toEqual(['registerAsideIpc'])
  const { paths, done } = await tempPaths('aside-own-line-')
  const channel = 'bot-own-line'
  openFollowUps(channel)
  registerAsideIpc({ ...acceptor(paths), paths, busy: () => true, reading: readingFollowUps, followUp, setOffersAside: async () => {} })
  const streamed: string[] = []
  let open = (): void => {}
  const opened = new Promise<void>(go => { open = go })
  const runTools = async (job: ToolSessionJob): Promise<{ answer: string }> => {
    const said = new Promise<string>(take => job.onSteerable?.(async words => { take(words); return true }))
    open()
    const words = await said
    job.onSteerable?.(null)
    const line = words.includes('Answer them in one short line') ? '네 명 기준으로 다시 볼게요.' : ''
    job.onToken?.(line)
    return { answer: line }
  }
  try {
    const run = runToolSession(sessionDeps(runTools), '양양 펜션 두 곳 골라줘', { onToken: text => streamed.push(text), takeSteer: () => takeFollowUps(channel), steered: signal => followUpSaid(channel, signal) })
    await opened
    const said = await handlers.get('chat:say')!({}, channel, '인원은 네 명이에요') as { reply?: string }
    expect(said.reply).toBeUndefined()
    expect((await run).answer).toBe('네 명 기준으로 다시 볼게요.')
    expect(streamed).toEqual(['네 명 기준으로 다시 볼게요.'])
    expect((await readBotTranscript(paths, 'own-line')).map(turn => turn.role)).toEqual(['user'])
  } finally { closeFollowUps(channel); await done() }
})

it('hands a change and a remark to the running turn the same way, and leaves stop on its own path', async () => {
  const { paths, done } = await tempPaths('aside-change-remark-')
  const held: string[] = [], stopped: string[] = []
  registerAsideIpc({ ...acceptor(paths), paths, busy: () => true, reading: () => true, followUp: async (_channel, text) => { held.push(text); return true }, setOffersAside: async () => {}, stop: async (_channel, said) => { stopped.push(said) } })
  const say = (text: string) => handlers.get('chat:say')!({}, 'bot-paths', text)
  try {
    await working(paths, 'paths')
    expect(await say('속초 쪽 길도 끼워 줘')).toMatchObject({ ok: true })
    expect(await say('생각보다 오래 걸리네요')).toMatchObject({ ok: true })
    expect(held).toEqual(['속초 쪽 길도 끼워 줘', '생각보다 오래 걸리네요'])
    expect(await unread(paths, 'paths')).toEqual([])
    expect(await say('그만')).toEqual({ ok: true, action: 'stop', reply: '멈췄어요.' })
    await new Promise(go => setImmediate(go))
    expect(stopped).toEqual(['멈췄어요.'])
    expect(held).toHaveLength(2)
    expect(await unread(paths, 'paths')).toEqual([])
    expect((await readBotTranscript(paths, 'paths')).map(turn => turn.role)).toEqual(['user', 'user', 'user'])
  } finally { await done() }
})

it('stack-7: a first line the lead already streamed stays as it is when the person speaks mid-work; no host first line exists, and the host neither resets the line nor writes one of its own', async () => {
  const { paths, done } = await tempPaths('aside-first-line-')
  const resets = (): unknown[] => vi.mocked(broadcast).mock.calls.map(([event]) => event).filter(event => (event as { reset?: boolean }).reset)
  registerAsideIpc({ ...acceptor(paths), paths, busy: () => true, reading: () => true, followUp: async () => true, setOffersAside: async () => {} })
  try {
    expect(existsSync(new URL('../src/main/first-line.ts', import.meta.url))).toBe(false)
    vi.mocked(broadcast).mockClear()
    await handlers.get('chat:say')!({}, 'bot-rate', '위안화도 같이요')
    await handlers.get('chat:say')!({}, 'bot-rate', '빨리 좀 부탁해요')
    await absentAfter(async () => (await readBotTranscript(paths, 'rate')).length === 2, () => expect(resets()).toEqual([]))
    expect((await readBotTranscript(paths, 'rate')).map(turn => [turn.role, turn.text])).toEqual([['user', '위안화도 같이요'], ['user', '빨리 좀 부탁해요']])
  } finally { vi.mocked(broadcast).mockReset(); await done() }
})

it('holds every message said mid-work for the running turn, a remark as much as a change', async () => {
  const { paths, done } = await tempPaths('aside-held-')
  const order: string[] = []
  registerAsideIpc({ ...acceptor(paths), paths, busy: () => true, reading: () => true, followUp: async (_channel, text) => { order.push(`held ${text}`); return true }, setOffersAside: async () => {} })
  try {
    await handlers.get('chat:say')!({}, 'bot-held', '청주 것도 끼워서 봐줄래')
    await handlers.get('chat:say')!({}, 'bot-held', '이거 언제 돼')
    expect(order).toEqual(['held 청주 것도 끼워서 봐줄래', 'held 이거 언제 돼'])
  } finally { await done() }
})

it('c11b r2: no verdict is taken on words said mid-work; each reaches the running work as typed and stays pending until it is handed over', async () => {
  const { paths, done } = await tempPaths('aside-verdict-')
  const held: string[] = []
  turnGoals.set('bot-verdict', '요즘 국내 바이오 투자 소식 세 개만 찾아줘')
  const takes: ((taken: boolean) => void)[] = []
  registerAsideIpc({ ...acceptor(paths), paths, busy: () => true, reading: () => true, followUp: (_channel, text) => new Promise(taken => { held.push(text); takes.push(taken) }), setOffersAside: async () => {} })
  const words = ['아 너무 답답하다', '해외 건도 하나 넣어', '그냥 의료기기로 바꿔', '천천히 해도 돼요']
  try {
    await working(paths, 'verdict')
    const said = words.map(one => handlers.get('chat:say')!({}, 'bot-verdict', one))
    await vi.waitFor(() => expect(held).toEqual(words))
    expect(await unread(paths, 'verdict')).toEqual(words)
    takes[0]!(true); takes[1]!(true)
    for (const one of said.slice(0, 2)) expect(await one).toMatchObject({ ok: true })
    expect(await unread(paths, 'verdict')).toEqual(words.slice(2))
    takes[2]!(false); takes[3]!(false)
    for (const one of said.slice(2)) expect(await one).toMatchObject({ ok: true })
    expect(await unread(paths, 'verdict')).toEqual(words.slice(2))
  } finally { turnGoals.delete('bot-verdict'); await done() }
})

it('c11b r3: words said mid-work go to the running model with one wording whatever they say, and the model judges them', async () => {
  const { withSteer } = await import('core/src/agent-session')
  const { paths, done } = await tempPaths('aside-unjudged-')
  const held: string[] = []
  const words = ['아 너무 답답한데', '이거 언제 끝나는 거예요 대체', '수원 말고 안양으로']
  try {
    for (const bot of ['bot-one', 'bot-two']) {
      registerAsideIpc({ ...acceptor(paths), paths, busy: () => true, reading: () => true, followUp: async (_channel, text) => { held.push(text); return true }, setOffersAside: async () => {} })
      for (const one of words) expect(await handlers.get('chat:say')!({}, bot, one)).toMatchObject({ ok: true })
    }
    expect(held).toEqual([...words, ...words])
    const frames = words.map(one => withSteer('result', [one]).replace(JSON.stringify(one), '<said>'))
    expect(new Set(frames).size).toBe(1)
    expect(frames[0]).toContain('Answer them in one short line')
  } finally { await done() }
})

it('a message naming a teammate while work runs goes to that teammate, also when the work is not reading, and never reaches the running work', async () => {
  const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(temporary, { recursive: true })
  const cache = await mkdtemp(join(temporary, 'aside-called-in-'))
  const paths = { cache } as VaultPaths
  const held: string[] = [], called: string[] = []
  registerAsideIpc({ ...acceptor(paths), paths, busy: () => true, reading: () => held.length === 0, followUp: async (_channel, text) => { held.push(text); return true }, talk: async (_channel, text) => { if (!text.includes('@')) return false; called.push(text); return true } })
  try {
    await expect(handlers.get('chat:say')!({}, 'bot-florist', '수국도 넣어줘')).resolves.toMatchObject({ ok: true })
    await expect(handlers.get('chat:say')!({}, 'bot-florist', '@다온 수국 들어왔어?')).resolves.toMatchObject({ ok: true })
    expect(called).toEqual(['@다온 수국 들어왔어?'])
    expect(held).toEqual(['수국도 넣어줘'])
    expect((await readBotTranscript(paths, 'florist')).map(turn => turn.text)).toEqual(['수국도 넣어줘'])
  } finally { await rm(cache, { recursive: true, force: true }) }
})

it('a message said in a bot\'s own room while that bot speaks in a group room never reaches the group turn: it waits in its own room and runs next', async () => {
  const { paths, done } = await tempPaths('aside-other-room-')
  const held: string[] = []
  registerAsideIpc({ ...acceptor(paths), running: () => ({ kind: 'user', room: 'room-picnic' }), paths, busy: () => true, reading: () => true, followUp: async (_channel, text) => { held.push(text); return true }, setOffersAside: async () => {} })
  try {
    expect(await handlers.get('chat:say')!({}, 'bot-solo', '내일 우산 챙겨야 해?')).toMatchObject({ ok: true, waits: true })
    expect(held).toEqual([])
    expect(await unread(paths, 'solo')).toEqual(['내일 우산 챙겨야 해?'])
    expect((await readBotTranscript(paths, 'solo')).map(turn => [turn.role, turn.text, turn.aside ?? false])).toEqual([['user', '내일 우산 챙겨야 해?', false]])
  } finally { await done() }
})
