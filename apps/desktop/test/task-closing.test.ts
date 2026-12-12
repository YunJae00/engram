import { describe, expect, it, vi } from 'vitest'
import { appendBotTurn, createTask, listTasks, readBotTranscript, TASK_MAX_TURNS, TASK_TOKEN_BUDGET, updateTask } from 'core'
import { done, setup } from './task-runner-fixture.js'
import { noticeText } from '../src/main/task-notify.js'

const texts = (events: { type: string }[], type: string) => events.filter(e => e.type === type).map(e => (e as { text?: string; message?: string }).text ?? (e as { message?: string }).message ?? '')
const assistant = async (paths: Parameters<typeof readBotTranscript>[0]) => (await readBotTranscript(paths, 'bot-1')).filter(turn => turn.role === 'assistant')

describe('a task that ends without the model answering', () => {
  it('stores no host closing after a budget stop whose answer was already delivered, and shows no limit line after it', async () => {
    const t = await setup(async () => ({ ...done('창고 재고는 세 곳 중 두 곳까지 확인했어요.'), tokensUsed: TASK_TOKEN_BUDGET, budgetExhausted: true }))
    await appendBotTurn(t.paths, 'bot-1', { role: 'user', text: '창고 세 곳 재고 맞춰봐', at: new Date().toISOString() })
    await t.chat('창고 세 곳 재고 맞춰봐')
    await t.settle('failed')
    expect(texts(t.events, 'chat:error')).toEqual([])
    expect(t.delivered).toEqual(['창고 재고는 세 곳 중 두 곳까지 확인했어요.'])
    expect(await assistant(t.paths)).toEqual([])
  })

  it('shows and stores a plain closing once, in the thread language, when the task is over its limit before a model runs', async () => {
    for (const [asked, line] of [['이 순서로 진행해', '일을 마무리하지 못했어요.'], ['Go in this order', 'I could not finish the work.']] as const) {
      const t = await setup(async (_request, _turn, extra) => done(extra?.closing ? line : 'never'))
      const task = await createTask(t.paths, asked, 'bot-1')
      await updateTask(t.paths, task.id, x => { x.state = 'waiting'; x.question = 'Which?'; x.turns = TASK_MAX_TURNS })
      await appendBotTurn(t.paths, 'bot-1', { role: 'user', text: asked, at: new Date().toISOString() })
      await t.chat(asked)
      expect(t.sent.map(one => one.extra?.closing)).toEqual([true])
      expect((await listTasks(t.paths)).at(-1)!.state).toBe('failed')
      expect(texts(t.events, 'chat:error')).toEqual([])
      expect(texts(t.events, 'chat:done')).toEqual([line])
      expect((await assistant(t.paths)).map(turn => turn.text)).toEqual([line])
    }
  })

  it('a Korean thread whose engine throws an English error closes in Korean, never with the raw error', async () => {
    const t = await setup(async (_request, _turn, extra) => { if (extra?.closing) return done('송장 번호를 모으지 못했어요.'); throw new Error('Upstream gateway closed the stream') })
    await appendBotTurn(t.paths, 'bot-1', { role: 'user', text: '택배 송장 번호 모아줘', at: new Date().toISOString() })
    await expect(t.chat('택배 송장 번호 모아줘')).rejects.toThrow('Upstream gateway')
    const shown = texts(t.events, 'chat:done')
    expect(shown).toEqual(['송장 번호를 모으지 못했어요.'])
    expect(texts(t.events, 'chat:error')).toEqual([])
    expect(shown.join('')).not.toMatch(/[A-Za-z]{4,}/)
    expect((await assistant(t.paths)).map(turn => turn.text)).toEqual(shown)
    expect((await listTasks(t.paths)).at(-1)!.state).toBe('failed')
  })

  it('a sign-in error ends the task with the sign-in line in the thread language', async () => {
    const t = await setup(async () => { throw new Error('401 Unauthorized: invalid api key') })
    await appendBotTurn(t.paths, 'bot-1', { role: 'user', text: '주간 회의 안건 뽑아줘', at: new Date().toISOString() })
    await expect(t.chat('주간 회의 안건 뽑아줘')).rejects.toThrow('Unauthorized')
    expect(texts(t.events, 'chat:error')).toEqual([expect.stringMatching(/^AI가 아직 연결되지 않았어요/)])
    expect((await assistant(t.paths)).map(turn => turn.text)).toEqual(texts(t.events, 'chat:error'))
  })

  it('shows and stores a plain closing, never an empty bubble, when a turn ends with no text at all', async () => {
    const t = await setup(async (_request, _turn, extra) => done(extra?.closing ? '영수증을 합치지 못했어요.' : ''))
    await appendBotTurn(t.paths, 'bot-1', { role: 'user', text: '출장비 영수증 합쳐줘', at: new Date().toISOString() })
    await t.chat('출장비 영수증 합쳐줘')
    await t.settle('failed')
    expect(texts(t.events, 'chat:error')).toEqual([])
    expect(texts(t.events, 'chat:done')).toEqual(['영수증을 합치지 못했어요.'])
    expect((await assistant(t.paths)).map(turn => turn.text)).toEqual(texts(t.events, 'chat:done'))
    await t.runner.resume()
    expect((await assistant(t.paths)).map(turn => turn.text)).toEqual(texts(t.events, 'chat:done'))
  })

  it('an error raised before the task exists shows a plain Korean closing, not the English host error', async () => {
    const t = await setup(async (_request, _turn, extra) => done(extra?.closing ? '회의실 예약을 바꾸지 못했어요.' : 'never'))
    const task = await createTask(t.paths, '다른 작업', 'bot-1')
    await updateTask(t.paths, task.id, x => { x.state = 'running' })
    await appendBotTurn(t.paths, 'bot-1', { role: 'user', text: '회의실 예약 바꿔줘', at: new Date().toISOString() })
    await expect(t.chat('회의실 예약 바꿔줘')).rejects.toThrow('still working')
    expect(texts(t.events, 'chat:error')).toEqual([])
    expect(texts(t.events, 'chat:done')).toEqual(['회의실 예약을 바꾸지 못했어요.'])
    expect((await assistant(t.paths)).map(turn => turn.text)).toEqual(texts(t.events, 'chat:done'))
  })

  it('after a restart the task carries on by itself with no host question and no host line, and nothing is learned', async () => {
    const t = await setup(async () => done('이어서 마쳤어요'))
    const task = await createTask(t.paths, '분기 실적표 정리', 'bot-1')
    await updateTask(t.paths, task.id, x => { x.state = 'running' })
    await t.runner.resume()
    await vi.waitFor(async () => expect((await listTasks(t.paths)).find(one => one.id === task.id)!.state).toBe('done'))
    expect((await listTasks(t.paths)).find(one => one.id === task.id)!.question).toBeUndefined()
    expect(await assistant(t.paths)).toEqual([])
    expect(t.learned).toEqual([])
    expect(t.sent).toHaveLength(1)
  })

  it('a provider error the thread already shows ends the task with nothing more from the host', async () => {
    const t = await setup(async () => ({ answer: '', asked: false, unfinished: true, steps: 0, errored: 'API Error: 400 does not support this model' }))
    await t.chat('회의록 정리해줘')
    const task = await t.settle('failed')
    expect(task.log.at(-1)!.line).toBe('Failed: API Error: 400 does not support this model')
    expect(texts(t.events, 'chat:done')).toEqual([])
    expect(await readBotTranscript(t.paths, 'bot-1')).toEqual([])
  })

  it('picks the notice language from the latest person message', () => {
    expect(noticeText({ state: 'done', goal: 'Prepare the report', approvals: [] }, [{ role: 'user', text: '보고서 정리해줘' }])[0]).toBe('Openus: 다 했어요')
    expect(noticeText({ state: 'done', goal: '보고서 정리', approvals: [] }, [{ role: 'user', text: '보고서' }, { role: 'user', text: 'Now in English' }])[0]).toBe('Openus: Done')
    expect(noticeText({ state: 'failed', goal: '보고서 정리', approvals: [] })[0]).toBe('Openus: 멈췄어요')
  })
})
