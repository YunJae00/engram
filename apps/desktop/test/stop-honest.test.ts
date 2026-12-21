import { beforeEach, describe, expect, it, vi } from 'vitest'
import { chmod } from 'node:fs/promises'
import { join } from 'node:path'
vi.mock('../src/main/engine-health.js', () => ({ broadcast: () => undefined, tapBroadcast: () => undefined }))
import { appendBotTurn, createTask, listTasks, readBotTranscript, updateTask, type AgentTool } from 'core'
import { type TurnKit } from '../src/main/team-runner.js'
import { teamRunner } from './peer-room.js'
import { stopper } from '../src/main/turn-stop.js'
import { setup } from './task-runner-fixture.js'
import { botChannel, createBotThreads } from '../src/renderer/src/lib/botThreads.js'
import { threadT } from '../src/renderer/src/lib/threadLang.js'
import { drawnBubbles } from '../src/renderer/src/markdown.js'
import { lineOf } from '../../../packages/core/src/list-rows.js'
import { SPEAK_RULE } from '../../../packages/core/src/prompt.js'
import { judged, JUDGED, openRuleLines } from '../../../packages/core/test/rules.js'
import { fakeClock } from './helpers/fake-clock.js'

beforeEach(() => { fakeClock() })

const BOT = 'bot-stop-1'
const channel = botChannel(BOT)

const streaming = (ask: string, partial: string) => {
  const store = createBotThreads(BOT)
  store.begin(BOT, ask)
  if (partial) store.handleEvent({ type: 'chat:token', channel, text: partial })
  return store
}

describe('stopping an answer', () => {
  it('keeps a cut answer as it was shown, as an ordinary row, and adds the thread-language stopped line', () => {
    expect(threadT('ko')('bubble.stopped')).toBe('멈췄어요.')
    expect(threadT('en')('bubble.stopped')).toBe('Stopped.')
    const store = streaming('정리해줘', '회의 안건을 정리했어요')
    expect(store.stop(BOT, 'x', threadT('ko')('bubble.stopped'))).toBe('멈췄어요.')
    const messages = store.thread(BOT).messages
    expect(messages.map(m => m.text)).toEqual(['정리해줘', '회의 안건을 정리했어요', '멈췄어요.'])
    expect(messages[1]).toEqual({ role: 'assistant', text: '회의 안건을 정리했어요', streaming: false, at: expect.any(String) })
    expect(messages[2]).toEqual({ role: 'assistant', text: '멈췄어요.', at: expect.any(String) })
    expect(messages.some(m => m.streaming)).toBe(false)
  })

  it('stack-18 (T3): a stop said under an answer already shown is answered under the person\'s words, not above them', () => {
    const store = streaming('부산 대구 광주 미세먼지 각각 알아봐', '셋 나눠서 볼게요.')
    store.noteUser(BOT, '그만해')
    expect(store.stop(BOT, 'x', '멈췄어요.')).toBe('멈췄어요.')
    expect(store.thread(BOT).messages.map(m => m.text)).toEqual(['부산 대구 광주 미세먼지 각각 알아봐', '셋 나눠서 볼게요.', '그만해', '멈췄어요.'])
  })

  it('shows the stopped text in an empty bubble', () => {
    const store = streaming('Tidy', '')
    expect(store.stop(BOT, 'Stopped.', 'Stopped.')).toBe('Stopped.')
    expect(store.thread(BOT).messages.map(m => m.text)).toEqual(['Tidy', 'Stopped.'])
  })

  it('draws a stopped or unfinished answer as its own words, with no carry-on reply under it', () => {
    expect(drawnBubbles({ text: '멈췄어요.' }, 'ko')).toEqual(['멈췄어요.'])
    expect(drawnBubbles({ text: '한 일: 없음\n답을 마치지 못하고 끝났어요.\n다음: …' }, 'ko').join('\n')).not.toContain('이어서 해줘')
    expect(drawnBubbles({ text: 'Stopped.' }, 'en')).toEqual(['Stopped.'])
    expect(drawnBubbles({ text: 'Stopped here. Done so far: read' }, 'en')).toEqual(['Stopped here. Done so far: read'])
    expect(drawnBubbles({ text: '회의 안건을 정리했어요' }, 'ko')).toEqual(['회의 안건을 정리했어요'])
  })
})

describe('stop with three teammates working', () => {
  it('aborts every part, stores the one stop line within 3 s, marks nothing failed, raises no banner and posts nothing after', async () => {
    const t = await setup(async () => undefined)
    const ask = '남산, 북악산, 인왕산 야간 산책로 개방 여부'
    const task = await createTask(t.paths, ask, 'b1')
    await updateTask(t.paths, task.id, current => { current.state = 'running'; current.turns = 1 })
    const signals: AbortSignal[] = []
    const reported: string[] = []
    const team = teamRunner({ paths: t.paths, askFor: () => undefined, waitingForPerson: () => false, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, run: async (_deps, _prompt, options = {}) => new Promise((_resolve, reject) => { signals.push(options.signal!); options.signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true }) }) })
    team.reportTo((channel, id) => { reported.push(`${channel} ${id}`) })
    const kit: TurnKit = { engine: {} as TurnKit['engine'], workdir: {} as TurnKit['workdir'], guided: false, said: () => '', toolsFor: async lane => team.tools(lane, kit, () => undefined) }
    const tool = (name: string): AgentTool => team.tools('bot-b1', kit, () => undefined).find(one => one.name === name)!
    const room = stopper(t.paths, { ends: () => [], channels: () => [], goal: () => ask, abort: () => undefined, halt: channel => team.stop(channel) })
    await appendBotTurn(t.paths, 'b1', { role: 'user', text: ask, at: new Date().toISOString() })
    await tool('assign').run({ ask, parts: ['남산', '북악산', '인왕산'].map(who => ({ who, brief: `${who} 야간 산책로가 지금 열려 있는지 알아봐줘`, make: true })) }, { task: '' })
    await vi.waitFor(() => expect(signals).toHaveLength(3))
    await appendBotTurn(t.paths, 'b1', { role: 'user', text: '그만', at: new Date().toISOString() })
    const at = performance.now()
    await room('bot-b1')
    const stoppedIn = performance.now() - at
    const transcript = (await readBotTranscript(t.paths, 'b1')).filter(turn => !turn.sent).map(turn => turn.text)
    expect(stoppedIn).toBeLessThan(3_000)
    expect(signals.every(signal => signal.aborted)).toBe(true)
    expect(transcript).toEqual([ask, '그만', '멈췄어요.'])
    const after = (await listTasks(t.paths)).find(current => current.id === task.id)!
    expect(after.state).not.toBe('failed')
    expect(after.team!.members.map(member => member.state)).toEqual(['released', 'released', 'released'])
    await team.turnEnded('bot-b1')
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(reported).toEqual([])
    expect(t.events.filter(event => event.type === 'chat:error')).toEqual([])
    expect((await readBotTranscript(t.paths, 'b1')).filter(turn => !turn.sent).map(turn => turn.text)).toEqual(transcript)
    expect((await readBotTranscript(t.paths, 'b1')).filter(turn => turn.sent)).toHaveLength(3)
  })
})

describe('a stop line the thread could not keep', () => {
  it('is posted once at the next launch and the stopped job stays stopped', async () => {
    const t = await setup(async () => undefined)
    const ask = '아파트 분리수거 요일표 만들어줘'
    const task = await createTask(t.paths, ask, 'b2')
    await updateTask(t.paths, task.id, current => { current.state = 'running'; current.turns = 1 })
    await appendBotTurn(t.paths, 'b2', { role: 'user', text: ask, at: new Date().toISOString() })
    const file = join(t.paths.cache, 'bot-chats', 'b2.jsonl')
    await chmod(file, 0o444)
    const room = stopper(t.paths, { ends: () => [], channels: () => [], goal: () => ask, abort: () => undefined, halt: channel => t.runner.stopChannel(channel) })
    await room('bot-b2')
    await chmod(file, 0o644)
    expect((await readBotTranscript(t.paths, 'b2')).map(turn => turn.text)).toEqual([ask])
    const next = await setup(async () => undefined, undefined, t.paths)
    await next.runner.resume()
    await next.runner.resume()
    expect(next.delivered).toEqual(['멈췄어요.'])
    expect(next.sent).toEqual([])
    expect((await listTasks(next.paths))[0]).toMatchObject({ state: 'stopped' })
  })

  it('is kept once and posted once when the room had several live jobs at the stop', async () => {
    const t = await setup(async () => undefined)
    const ask = '시험 작업 하나'
    for (const goal of [ask, '시험 작업 둘', '시험 작업 셋']) {
      const task = await createTask(t.paths, goal, 'b4')
      await updateTask(t.paths, task.id, current => { current.state = 'running'; current.turns = 1 })
    }
    await appendBotTurn(t.paths, 'b4', { role: 'user', text: ask, at: new Date().toISOString() })
    const file = join(t.paths.cache, 'bot-chats', 'b4.jsonl')
    await chmod(file, 0o444)
    const room = stopper(t.paths, { ends: () => [], channels: () => [], goal: () => ask, abort: () => undefined, halt: channel => t.runner.stopChannel(channel) })
    await room('bot-b4')
    await chmod(file, 0o644)
    expect((await listTasks(t.paths)).filter(task => task.unshown !== undefined)).toHaveLength(1)
    const next = await setup(async () => undefined, undefined, t.paths)
    await next.runner.resume()
    await next.runner.resume()
    expect(next.delivered).toEqual(['멈췄어요.'])
    expect((await listTasks(next.paths)).map(task => task.state)).toEqual(['stopped', 'stopped', 'stopped'])
  })

  it('is posted once per room at launch even when several stopped jobs of that room still hold it', async () => {
    const t = await setup(async () => undefined)
    for (const [bot, goal] of [['b5', '시험 작업 넷'], ['b5', '시험 작업 다섯'], ['b6', 'Test job six']]) {
      const task = await createTask(t.paths, goal, bot)
      await updateTask(t.paths, task.id, current => { current.state = 'stopped'; current.unshown = bot === 'b5' ? '멈췄어요.' : 'Stopped.' })
    }
    const next = await setup(async () => undefined, undefined, t.paths)
    await next.runner.resume()
    await next.runner.resume()
    expect(next.delivered.sort()).toEqual(['Stopped.', '멈췄어요.'])
    expect((await listTasks(next.paths)).filter(task => task.unshown !== undefined)).toEqual([])
  })
})

describe('a turn that ends the moment it is aborted', () => {
  it.each([['returns nothing', (end: { ok: () => void }) => end.ok()], ['throws', (end: { fail: () => void }) => end.fail()]] as const)('%s after an answer and still closes the job as stopped, with no banner, because the room is halted before the abort lands', async (_how, finish) => {
    const order: string[] = []
    const end: { ok: () => void; fail: () => void } = { ok: () => undefined, fail: () => undefined }
    const ask = '주간 장보기 목록 만들고 가격 한 번 더 확인해줘'
    const t = await setup(async (_request, turn) => {
      if (turn === 1) return { answer: '장보기 목록 만들었어요.', asked: false, unfinished: true, unfinishedReason: 'Prices not checked', steps: 1 }
      return new Promise((resolve, reject) => { end.ok = () => resolve(undefined); end.fail = () => reject(new Error('This operation was aborted')) })
    })
    await appendBotTurn(t.paths, 'b3', { role: 'user', text: ask, at: new Date().toISOString() })
    const started = t.chat(ask, 'b3')
    await vi.waitFor(() => expect(t.sent).toHaveLength(2))
    const room = stopper(t.paths, {
      ends: () => [started.catch(() => undefined)],
      channels: () => [],
      goal: () => ask,
      abort: () => { order.push('abort'); finish(end as never) },
      halt: channel => { order.push('halt'); return t.runner.stopChannel(channel) },
    })
    await room('bot-b3')
    await started.catch(() => undefined)
    expect(order).toEqual(['halt', 'abort'])
    expect((await listTasks(t.paths))[0]).toMatchObject({ state: 'stopped' })
    expect(t.events.filter(e => e.type === 'chat:error')).toEqual([])
  })
})

describe('the stored stop line', () => {
  it('is the fixed line in the thread language, never the step the bot was on, whatever reaches the stop', async () => {
    const t = await setup(async () => undefined)
    const ask = '동네 꽃집 영업시간 찾아줘'
    await appendBotTurn(t.paths, 'bot-1', { role: 'user', text: ask, at: new Date().toISOString() })
    const stop = stopper(t.paths, { ends: () => [Promise.resolve()], channels: () => [], goal: () => ask, abort: () => undefined, halt: async () => undefined }) as (...args: unknown[]) => Promise<void>
    await stop('bot-bot-1', '여기까지 했어요: “꽃집” 검색하는 중')
    expect((await readBotTranscript(t.paths, 'bot-1')).filter(turn => turn.role === 'assistant').map(turn => turn.text)).toEqual(['멈췄어요.'])
  })
})

describe('list row line', () => {
  it('turns a markdown answer into one plain line with no table, heading, bold or link markup', () => {
    const text = '정리했어요.\n\n---\n## 안건\n| 번호 | 안건 |\n|---|---|\n| 1 | 예산 |\n- 메모 **굵게** [링크](https://x.y)'
    expect(lineOf(text)).toBe('정리했어요.')
    expect(lineOf(text.split('\n').slice(3).join('\n'))).toBe('안건')
    expect(lineOf('| 번호 | 안건 |\n|---|---|')).toBe('번호 안건')
    expect(lineOf('- 메모 **굵게** [링크](https://x.y)')).toBe('메모 굵게 링크')
    const flat = lineOf(text.replace(/\s+/g, ' '))
    expect(flat).not.toMatch(/[|*]|\]\(/)
    expect(flat).toContain('번호 안건')
  })
})

describe('voice', () => {
  it('drafts self-contained asks without a notes lookup', () => {
    expect(judged(SPEAK_RULE, openRuleLines().join('\n'))).toEqual(JUDGED)
    expect(openRuleLines().join('\n').split(SPEAK_RULE)).toHaveLength(2)
    expect(SPEAK_RULE).not.toContain('지난번')
  })
})
