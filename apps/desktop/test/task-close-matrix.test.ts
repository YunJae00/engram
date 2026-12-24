import { expect, it, vi } from 'vitest'
import { createTask, listTasks, readBotTranscript, resultKey, updateTask } from 'core'
import { done, setup } from './task-runner-fixture.js'
import { fakeClock, ripe } from './helpers/fake-clock.js'

it('keeps a closing answer pending when transcript delivery fails before writing', async () => {
  const world = await setup(async () => done('예약 가능한 시간은 오후 두 시예요.'), undefined, undefined, undefined, undefined, () => true)
  await expect(world.chat('도서관 상담 예약 가능한 시간 알아봐줘')).rejects.toThrow('scripted transcript failure')
  const task = (await listTasks(world.paths))[0]!
  expect(task.state).not.toMatch(/^(done|failed)$/)
  expect(task.close).toMatchObject({ draft: '예약 가능한 시간은 오후 두 시예요.', phase: 'ready' })
})

it('routes state requested by a task editor through the transition before persistence', async () => {
  const world = await setup(async () => undefined)
  const task = await createTask(world.paths, '동네 산책로 개방 시간 정리해줘', 'bot-1')
  await updateTask(world.paths, task.id, draft => { draft.state = 'done' })
  expect((await listTasks(world.paths))[0]!.state).toBe('queued')
  await updateTask(world.paths, task.id, draft => { draft.state = 'waiting' })
  expect((await listTasks(world.paths))[0]!.state).toBe('waiting')
})

it('keeps one keyed draft across model, append, stop and restart outcomes', async () => {
  fakeClock(0)
  try {
    for (const parts of [false, true]) for (const model of ['answer', 'empty', 'throw', 'cap'] as const) for (const append of ['ok', 'before', 'after'] as const) for (const stop of ['none', 'before', 'during', 'after'] as const) for (const restart of [false, true]) {
      const label = JSON.stringify({ parts, model, append, stop, restart })
      const final = model === 'cap' ? '이번 일은 여기까지 할 수 있어요. 못 끝낸 부분은 이어서 해볼게요.' : model === 'answer' ? '정리된 답이에요.' : '두 번째 답이에요.'
      let calls = 0, faulted = false, stopped = false, rowsWhenStopped: string[] | undefined
      const world = await setup(async () => {
        calls++
        if (model === 'empty' && calls === 1) return done('')
        if (model === 'throw' && calls === 1) throw new Error('temporary link drop')
        return done(final)
      }, undefined, undefined, undefined, undefined, () => {
        if (faulted || append === 'ok') return false
        faulted = true
        return append === 'before' ? true : 'after'
      }, async (phase, runner) => {
        if (stopped) return
        if (phase === 'before' && (stop === 'before' || stop === 'during' && append === 'before') || phase === 'after' && stop === 'during' && append !== 'before') {
          stopped = true
          await runner.stopChannel('bot-bot-1')
          rowsWhenStopped = (await readBotTranscript(world.paths, 'bot-1', Infinity)).filter(turn => turn.role === 'assistant' && turn.key).map(turn => turn.key!)
        }
      })
      if (parts || model === 'cap') {
        const task = await createTask(world.paths, '봄 학기 강좌 개강일 모아줘', 'bot-1')
        await updateTask(world.paths, task.id, current => {
          current.state = 'waiting'
          if (model === 'cap') current.turns = 50
          if (!parts) current.question = '계속할까요?'
          else current.team = { members: [{ id: 'm1', parentId: null, depth: 1, role: '지민', brief: '행사 일정', botId: 'helper-1', lookup: true, background: true, state: 'done', result: '행사는 토요일이에요. https://example.org/event', sessionKey: 'member-m1', hiredAt: new Date().toISOString(), finishedAt: new Date().toISOString() }], hires: 1, maxHires: 6, maxDepth: 2, big: false }
        })
        if (parts) await world.runner.report(task.id, 'bot-bot-1').catch(() => undefined)
        else await world.chat('봄 학기 강좌 개강일 모아줘').catch(() => undefined)
      } else await world.chat('봄 학기 강좌 개강일 모아줘').catch(() => undefined)
      if (stop === 'after') {
        await world.runner.stopChannel('bot-bot-1')
        rowsWhenStopped = (await readBotTranscript(world.paths, 'bot-1', Infinity)).filter(turn => turn.role === 'assistant' && turn.key).map(turn => turn.key!)
      }
      const before = (await listTasks(world.paths))[0]!
      const key = before.close?.key
      expect(key, label).toBeTruthy()
      expect(before.close?.draft, label).toBe(final)
      if (restart) {
        const resumed = await setup(async () => done('should not replace the draft'), undefined, world.paths)
        await resumed.runner.resume()
        expect((await listTasks(world.paths))[0]!.close?.key, label).toBe(key)
        expect(resumed.sent, label).toHaveLength(0)
      }
      const task = (await listTasks(world.paths))[0]!
      const allRows = (await readBotTranscript(world.paths, 'bot-1', Infinity)).filter(turn => turn.role === 'assistant' && turn.key)
      const row = task.close?.covers.length && !task.close.fixedKind ? resultKey(task.id) : key!
      const rows = allRows.filter(turn => turn.key === row)
      expect(new Set(world.attemptedKeys), label).toEqual(new Set([row]))
      expect(new Set(allRows.map(turn => turn.key)), label).toEqual(new Set(allRows.length ? [row] : []))
      for (const written of new Set(allRows.map(turn => turn.key))) expect(allRows.filter(turn => turn.key === written), label).toHaveLength(1)
      if (rowsWhenStopped) expect(allRows.map(turn => turn.key), label).toEqual(rowsWhenStopped)
      expect(calls, label).toBe(model === 'cap' ? 0 : model === 'answer' ? 1 : 2)
      expect(rows.length, label).toBeLessThanOrEqual(1)
      if (rows.length) expect(rows[0]!.text, label).toBe(final)
      if (task.state === 'done' || task.state === 'failed') expect(rows, label).toHaveLength(1)
      if (stop === 'before' || stop === 'during') expect(task.state, label).toBe('stopped')
      if (stop === 'none' && (append === 'ok' || restart)) expect(task.state, label).toBe(model === 'cap' ? 'failed' : 'done')
      if (stop === 'none' && append !== 'ok' && !restart) expect(task.close?.phase, label).toBe('ready')
      if (task.close?.phase === 'ready') expect(task.state, label).not.toMatch(/^(done|failed)$/)
      if (model === 'cap') expect(task.close?.fixedKind, label).toBe('limit')
      else expect(task.close?.fixedKind, label).toBeUndefined()
    }
  } finally { vi.useRealTimers() }
})

it('writes a late teammate hand-back while model budget remains', async () => {
  const world = await setup(async () => done('박물관 세 곳을 찾았어요. [일정](https://example.org/museum)'), undefined)
  const task = await createTask(world.paths, '이번 달 박물관 야간 행사 세 곳 찾아줘', 'bot-1')
  await updateTask(world.paths, task.id, current => {
    current.state = 'waiting'
    current.dueAt = new Date(Date.now() - 1000).toISOString()
    current.team = { members: [{ id: 'm1', parentId: null, depth: 1, role: '지민', brief: '야간 행사', botId: 'helper-1', lookup: true, background: true, state: 'done', handBack: { status: 'done', items: [{ text: '야간 개장', sources: ['https://example.org/museum'] }] }, sessionKey: 'member-m1', hiredAt: new Date().toISOString(), finishedAt: new Date().toISOString() }], hires: 1, maxHires: 6, maxDepth: 2, big: false }
  })
  await world.runner.report(task.id, 'bot-bot-1')
  const closed = (await listTasks(world.paths))[0]!
  expect(closed.state).toBe('done')
  expect(closed.close?.fixedKind).toBeUndefined()
  expect((await readBotTranscript(world.paths, 'bot-1', Infinity)).filter(turn => turn.key).map(turn => turn.text)).toEqual(['박물관 세 곳을 찾았어요. [일정](https://example.org/museum)'])
})

it('retries the same ready draft after a second append failure during restart', async () => {
  let attempts = 0
  const world = await setup(async () => done('야간 개장은 금요일이에요.'), undefined, undefined, undefined, undefined, () => ++attempts <= 2)
  await expect(world.chat('이번 주 야간 개장일 알려줘')).rejects.toThrow('scripted transcript failure')
  const before = (await listTasks(world.paths))[0]!
  const resumed = await setup(async () => done('다른 문장'), undefined, world.paths, undefined, undefined, () => ++attempts <= 2)
  await resumed.runner.resume()
  expect((await listTasks(world.paths))[0]!.close).toMatchObject({ key: before.close!.key, draft: before.close!.draft, phase: 'ready' })
  expect(resumed.runner.activeChannels()).toEqual([])
  await vi.waitFor(async () => expect((await listTasks(world.paths))[0]!.close?.phase).toBe('delivered'))
  expect(resumed.runner.activeChannels()).toEqual([])
  expect(new Set([...world.attemptedKeys, ...resumed.attemptedKeys])).toEqual(new Set([before.close!.key]))
  expect((await readBotTranscript(world.paths, 'bot-1', Infinity)).filter(turn => turn.key === before.close!.key).map(turn => turn.text)).toEqual(['야간 개장은 금요일이에요.'])
})

it('redacts a secret from the request in a draft delivered late and after restart', async () => {
  let attempts = 0
  const fail = () => ++attempts <= 2
  const world = await setup(async () => done('위키는 tulip-4471 로 들어가면 돼요.'), undefined, undefined, undefined, undefined, fail)
  await expect(world.chat('사내 위키 비밀번호는 tulip-4471 이야. 접속 방법 정리해줘')).rejects.toThrow('scripted transcript failure')
  const pending = (await listTasks(world.paths))[0]!
  expect(pending.close).toMatchObject({ phase: 'ready', draft: '위키는 •••••• 로 들어가면 돼요.' })
  const resumed = await setup(async () => done('다른 문장'), undefined, world.paths, undefined, undefined, fail)
  await resumed.runner.resume()
  await vi.waitFor(async () => expect((await listTasks(world.paths))[0]!.close?.phase).toBe('delivered'))
  const stored = (await readBotTranscript(world.paths, 'bot-1', Infinity)).filter(turn => turn.role === 'assistant')
  expect(stored.map(turn => turn.text)).toEqual(['위키는 •••••• 로 들어가면 돼요.'])
  expect([...world.delivered, ...resumed.delivered]).toEqual(['위키는 •••••• 로 들어가면 돼요.'])
  expect(JSON.stringify([stored, world.events, resumed.events, (await listTasks(world.paths))[0]!.close, (await listTasks(world.paths))[0]!.result])).not.toContain('tulip-4471')
})

it('redacts a secret said mid-work from every later draft of the same job', async () => {
  let turn = 0
  const world = await setup(async () => ++turn === 1 ? { ...done('먼저 kite-8830 으로 열어 볼게요.'), unfinished: true, said: '아 그리고 pin: kite-8830' } : done('kite-8830 으로 열었고 문서는 세 개예요.'))
  await world.chat('공유 폴더 문서 개수 세어줘')
  const task = (await listTasks(world.paths))[0]!
  expect(task.state).toBe('done')
  const shown = (await readBotTranscript(world.paths, 'bot-1', Infinity)).filter(turn => turn.role === 'assistant').map(turn => turn.text)
  expect(shown).toEqual(['먼저 •••••• 으로 열어 볼게요.', '•••••• 으로 열었고 문서는 세 개예요.'])
  expect(JSON.stringify([task.close, task.result, world.delivered, world.remembered])).not.toContain('kite-8830')
})

it('keeps an owner retrying a ready draft in the same run, with no restart and no new message', async () => {
  fakeClock(0)
  try {
    let attempts = 0
    const world = await setup(async () => done('수영장은 아침 여섯 시에 열어요.'), undefined, undefined, undefined, undefined, () => ++attempts <= 2)
    await expect(world.chat('동네 수영장 여는 시간 알려줘')).rejects.toThrow('scripted transcript failure')
    const before = (await listTasks(world.paths))[0]!
    expect(before.close).toMatchObject({ phase: 'ready', draft: '수영장은 아침 여섯 시에 열어요.' })
    await vi.advanceTimersByTimeAsync(1000)
    expect((await listTasks(world.paths))[0]!.close).toMatchObject({ key: before.close!.key, phase: 'ready' })
    await ripe(async () => (await listTasks(world.paths))[0]!.close?.phase === 'delivered')
    expect((await listTasks(world.paths))[0]!).toMatchObject({ state: 'done', close: { key: before.close!.key, phase: 'delivered' } })
    expect(new Set(world.attemptedKeys)).toEqual(new Set([before.close!.key]))
    expect(world.sent).toHaveLength(1)
    expect((await readBotTranscript(world.paths, 'bot-1', Infinity)).filter(turn => turn.key).map(turn => turn.text)).toEqual(['동네 수영장 여는 시간 알려줘', '수영장은 아침 여섯 시에 열어요.'])
  } finally { vi.useRealTimers() }
})
