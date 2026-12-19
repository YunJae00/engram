import { describe, expect, it, vi } from 'vitest'
import { appendBotTurn, AuthError, createTask, EMPTY_REPLY, listTasks, readBotTranscript, TASK_MAX_TURNS, TASK_TOKEN_BUDGET, updateTask } from 'core'
import { done, setup } from './task-runner-fixture.js'
import { taskLimitMessage } from '../src/main/task-closing.js'

const texts = (events: { type: string }[], type: string) => events.filter(e => e.type === type).map(e => (e as { text?: string; message?: string }).text ?? (e as { message?: string }).message ?? '')
const assistant = async (paths: Parameters<typeof readBotTranscript>[0]) => (await readBotTranscript(paths, 'bot-1')).filter(turn => turn.role === 'assistant')

describe('a task that ends without the model answering', () => {
  it('keeps a partial budget answer without a host limit line when no further call fits', async () => {
    const t = await setup(async () => ({ ...done('창고 재고는 세 곳 중 두 곳까지 확인했어요.'), tokensUsed: TASK_TOKEN_BUDGET, budgetExhausted: true }))
    await appendBotTurn(t.paths, 'bot-1', { role: 'user', text: '창고 세 곳 재고 맞춰봐', at: new Date().toISOString() })
    await t.chat('창고 세 곳 재고 맞춰봐')
    await t.settle('done')
    expect(texts(t.events, 'chat:error')).toEqual([])
    expect(t.delivered).toEqual(['창고 재고는 세 곳 중 두 곳까지 확인했어요.'])
    expect((await assistant(t.paths)).map(turn => turn.text)).toEqual(t.delivered)
  })

  it('shows and stores the task limit line once, in the thread language, when no model call fits', async () => {
    for (const [asked, line] of [['이 순서로 진행해', taskLimitMessage(true)], ['Go in this order', taskLimitMessage(false)]] as const) {
      const t = await setup(async () => done('never'))
      const task = await createTask(t.paths, asked, 'bot-1')
      await updateTask(t.paths, task.id, x => { x.state = 'waiting'; x.question = 'Which?'; x.turns = TASK_MAX_TURNS })
      await appendBotTurn(t.paths, 'bot-1', { role: 'user', text: asked, at: new Date().toISOString() })
      await t.chat(asked)
      expect(t.sent).toHaveLength(0)
      expect((await listTasks(t.paths)).at(-1)!.state).toBe('failed')
      expect(texts(t.events, 'chat:error')).toEqual([])
      expect(texts(t.events, 'chat:done')).toEqual([line])
      expect((await assistant(t.paths)).map(turn => turn.text)).toEqual([line])
    }
  })

  it('a model call that throws is tried once more, then stored as one failed row of its kind and never as the task limit line', async () => {
    const t = await setup(async () => { throw new Error('Upstream gateway closed the stream') })
    await appendBotTurn(t.paths, 'bot-1', { role: 'user', text: '택배 송장 번호 모아줘', at: new Date().toISOString() })
    await t.chat('택배 송장 번호 모아줘')
    expect(t.sent).toHaveLength(2)
    expect(texts(t.events, 'chat:error')).toEqual(['Upstream gateway closed the stream'])
    expect(texts(t.events, 'chat:done')).toEqual([])
    expect(await assistant(t.paths)).toMatchObject([{ text: 'Upstream gateway closed the stream', error: true }])
    expect((await listTasks(t.paths)).at(-1)!.state).toBe('failed')
  })

  it('a trusted sign-in error ends the task with the sign-in line in the thread language', async () => {
    const t = await setup(async () => { throw new AuthError() })
    await appendBotTurn(t.paths, 'bot-1', { role: 'user', text: '주간 회의 안건 뽑아줘', at: new Date().toISOString() })
    await t.chat('주간 회의 안건 뽑아줘')
    expect(texts(t.events, 'chat:error')).toEqual([])
    expect((await assistant(t.paths)).map(turn => turn.text)).toEqual([expect.stringMatching(/^AI가 아직 연결되지 않았어요/)])
  })

  it('while signed out, three messages in a row store the sign-in line once; after an answer comes back, the next outage writes it once more', async () => {
    let signedIn = false
    const t = await setup(async () => { if (!signedIn) throw new AuthError(); return done('화분 세 개 모두 물 줬어요.') })
    const ask = async (text: string, state: string) => {
      await appendBotTurn(t.paths, 'bot-1', { role: 'user', text, at: new Date().toISOString() })
      await t.chat(text)
      await t.settle(state)
    }
    for (const text of ['베란다 화분 물 줬는지 봐 줘', '흙 마른 것도 같이', '아직이야?']) await ask(text, 'failed')
    const line = expect.stringMatching(/^AI가 아직 연결되지 않았어요/)
    expect((await assistant(t.paths)).map(turn => turn.text)).toEqual([line])
    signedIn = true
    await ask('이제 다시 봐 줘', 'done')
    signedIn = false
    for (const text of ['내일 아침에도 볼까', '응 부탁해']) await ask(text, 'failed')
    const rows = (await readBotTranscript(t.paths, 'bot-1')).map(turn => turn.role === 'user' ? `나: ${turn.text}` : turn.text)
    expect(rows).toEqual(['나: 베란다 화분 물 줬는지 봐 줘', line, '나: 흙 마른 것도 같이', '나: 아직이야?', '나: 이제 다시 봐 줘', '화분 세 개 모두 물 줬어요.', '나: 내일 아침에도 볼까', line, '나: 응 부탁해'])
    expect(texts(t.events, 'chat:error')).toEqual([])
  })

  it('asks once more after an empty answer, and a second empty one is one stored failed row, never the task limit line', async () => {
    const t = await setup(async () => done(''))
    await appendBotTurn(t.paths, 'bot-1', { role: 'user', text: '출장비 영수증 합쳐줘', at: new Date().toISOString() })
    await t.chat('출장비 영수증 합쳐줘')
    await t.settle('failed')
    expect(t.sent).toHaveLength(2)
    expect(texts(t.events, 'chat:error')).toHaveLength(1)
    expect(texts(t.events, 'chat:done')).toEqual([])
    expect(await assistant(t.paths)).toMatchObject([{ text: EMPTY_REPLY, error: true, errorKind: 'crash' }])
    await t.runner.resume()
    expect(await assistant(t.paths)).toHaveLength(1)
    expect(t.sent).toHaveLength(2)
  })

  it('an error before another task starts adds no fake host line', async () => {
    const t = await setup(async () => done('never'))
    const task = await createTask(t.paths, '다른 작업', 'bot-1')
    await updateTask(t.paths, task.id, x => { x.state = 'running' })
    await appendBotTurn(t.paths, 'bot-1', { role: 'user', text: '회의실 예약 바꿔줘', at: new Date().toISOString() })
    await expect(t.runner.chat({ engineId: '', botId: 'bot-1', channel: 'bot-other', message: '회의실 예약 바꿔줘', history: [] })).rejects.toThrow('The conversation channel does not match.')
    expect(t.sent).toEqual([])
    expect(texts(t.events, 'chat:error')).toEqual([])
    expect((await assistant(t.paths)).map(turn => turn.text)).toEqual([])
    expect((await listTasks(t.paths))[0]!.state).toBe('running')
  })

  it('after a restart the task carries on with a keyed answer and no host line', async () => {
    const t = await setup(async () => done('이어서 마쳤어요'))
    const task = await createTask(t.paths, '분기 실적표 정리', 'bot-1')
    await updateTask(t.paths, task.id, x => { x.state = 'running' })
    await t.runner.resume()
    await vi.waitFor(async () => expect((await listTasks(t.paths)).find(one => one.id === task.id)!.state).toBe('done'))
    expect((await listTasks(t.paths)).find(one => one.id === task.id)!.question).toBeUndefined()
    expect((await assistant(t.paths)).map(turn => turn.text)).toEqual(['이어서 마쳤어요'])
    expect(t.learned).toEqual([])
    expect(t.sent).toHaveLength(1)
  })

  it('an errored model outcome, whose turn stored its own failed row, is tried once more and then fails with no host line', async () => {
    const t = await setup(async () => ({ answer: '', asked: false, unfinished: true, steps: 0, errored: 'API Error: 400 does not support this model' }))
    await t.chat('회의록 정리해줘')
    const task = await t.settle('failed')
    expect(t.sent).toHaveLength(2)
    expect(task.close?.fixedKind).toBeUndefined()
    expect(texts(t.events, 'chat:error')).toEqual([])
    expect(texts(t.events, 'chat:done')).toEqual([])
    expect(await assistant(t.paths)).toEqual([])
  })
})
