import { readdir, readFile } from 'node:fs/promises'
import { expect, it, vi } from 'vitest'
import { createTask, findPlaybook, listTasks, TASK_MAX_TURNS, updateTask } from 'core'
import type { TurnOutcome } from '../src/main/task-runner.js'
import { cards, command, done, setup, pressed, readback } from './task-runner-fixture.js'
import { fakeClockEach } from './helpers/fake-clock.js'
import { backLine } from '../src/main/locale/back-line.js'

fakeClockEach()

it('does not add a check turn to an answer that changed nothing', async () => {
  const t = await setup(async () => ({ ...done('Read three pages', 3), trail: [{ tool: 'open_page', args: { url: 'https://docs.example' }, observation: 'opened' }, { tool: 'press', args: { target: 'Submit' }, observation: '"Submit" was not pressed: it waits' }] }))
  await t.chat('Summarize the docs')
  expect((await t.settle('done')).turns).toBe(1)
})

it.each([
  ['2026-11-08T20:40:00.000Z', '2026-11-09'],
  ['2026-11-08T16:59:10.588Z', '2026-11-09'],
  ['2026-11-08T14:59:59.999Z', '2026-11-08'],
])('files the finished-task capture under the local Asia/Seoul day, not the UTC day (%s)', async (now, day) => {
  const zone = process.env.TZ
  process.env.TZ = 'Asia/Seoul'; vi.useFakeTimers({ toFake: ['Date'], now: new Date(now) })
  try {
    const t = await setup(async () => done('Saved the file', 3))
    await t.chat('파일로 저장해줘'); expect((await t.settle('done')).updatedAt).toBe(now)
    const [file] = await vi.waitFor(async () => { const names = await readdir(t.paths.inbox); expect(names).toHaveLength(1); return names })
    expect((await readFile(`${t.paths.inbox}/${file}`, 'utf8')).split('\n')[0]).toBe(`Task finished ${day}: 파일로 저장해줘`)
  } finally { vi.useRealTimers(); if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone }
})

it('starts a similar request from where it began last time and the steps that worked, and counts how often', async () => {
  const t = await setup(async () => ({ ...done('Filed', 4), trail: [
    { tool: 'open_page', args: { url: 'https://expenses.example/new' }, observation: 'opened' },
    { tool: 'type_text', args: { target: 'Amount' }, observation: 'typed' },
    pressed('Attach receipt'),
    pressed('Submit'),
  ] }))
  await t.chat('File the taxi receipt as an expense')
  await t.settle('done')
  expect(t.sent[0]!.extra?.context).toBeUndefined()
  await vi.waitFor(async () => expect(await findPlaybook(t.paths, 'File the hotel receipt as an expense')).toBeDefined())
  await t.chat('File the hotel receipt as an expense')
  await vi.waitFor(async () => expect((await listTasks(t.paths)).map(x => x.state)).toEqual(['done', 'done']))
  const context = t.sent[1]!.extra?.context ?? ''
  expect(context).toContain('A similar task was finished')
  expect(context).toContain('Started from: https://expenses.example/new')
  expect(context).toContain('- press: Submit')
  expect(t.sent[1]!.request.message).toBe('File the hotel receipt as an expense')
  await vi.waitFor(async () => expect((await findPlaybook(t.paths, 'File the train receipt as an expense'))?.count).toBe(2))
  await t.chat('File the train receipt as an expense')
  await vi.waitFor(async () => expect((await listTasks(t.paths)).map(x => x.state)).toEqual(['done', 'done', 'done']))
  const detailed = t.sent[2]!.extra?.context ?? ''
  expect(detailed).toContain('finished 2 times')
  expect(detailed).toContain('- press: Submit')
})

it('restores a running task from disk and continues it by itself with one lead step, asking the person nothing', async () => {
  const t = await setup(async () => readback('Verified after restart'))
  const task = await createTask(t.paths, 'Check saved supplier', 'bot-1')
  await updateTask(t.paths, task.id, x => { x.state = 'running'; x.turns = 1; x.result = 'Saved supplier' })
  await t.runner.resume()
  expect((await t.settle('done')).result).toBe('Verified after restart')
  expect(t.sent).toHaveLength(1)
  expect(t.sent[0]!.request.message).toContain('The delegated task, verbatim:\nCheck saved supplier')
  expect((await t.settle('done')).question).toBeUndefined()
})

it('waits when consecutive unfinished turns report the same reason', async () => {
  const t = await setup(async () => ({ ...done('Half done', 4), unfinished: true }))
  await t.chat('Reconcile the invoices')
  const task = await t.settle('waiting')
  expect(task.turns).toBe(2)
  expect(task.result).toBe('Half done')
  expect(t.sent).toHaveLength(2)
  expect(t.remembered).toEqual([])
})

it('keeps a quick answer out of the notes, and takes the next message as the answer to a question', async () => {
  const t = await setup(async (_r, turn) => turn === 1 ? done('Paris') : turn === 2 ? { answer: 'Which quarter?', asked: true, unfinished: false, steps: 1 } : done('Sent the Q3 draft', 5))
  await t.chat('Capital of France?')
  await t.settle('done')
  expect(t.remembered).toEqual([])
  await t.chat('Prepare the quarterly numbers')
  expect((await t.settle('waiting')).question).toBe('Which quarter?')
  await t.chat('Calendar Q3')
  const task = await t.settle('done')
  expect(task.goal).toBe('Prepare the quarterly numbers')
  expect(t.sent[2]!.request.message).toBe('Calendar Q3')
  expect(t.sent[2]!.extra?.context).toContain('The task, verbatim:\nPrepare the quarterly numbers')
  expect(t.learned).toEqual([['Which quarter?', 'Calendar Q3']])
  expect((await listTasks(t.paths)).map((x) => x.state)).toEqual(['done', 'done'])
})

it.each(['approve', 'approve-task'])('lets a card be answered with %s while the turn runs', async answer => {
  const t = await setup(async (request, _turn, _extra, runner) => {
    const ask = runner.askFor(request.channel!, async () => 'approve', 5000)!
    return done(`commands: ${await ask({ words: 'Run commands in this bot\'s work folder', url: 'file:///C:/work' })}`)
  })
  const running = t.chat('Summarise the workbook')
  const waiting = await vi.waitFor(async () => {
    const task = (await listTasks(t.paths)).at(-1)!
    expect(task?.approvals).toHaveLength(1)
    return task
  }, { timeout: 5000 })
  await t.call('tasks:decide', waiting.id, waiting.approvals[0]!.id, answer)
  await running
  const task = await t.settle('done')
  expect(task.result).toBe('commands: approve')
  expect(task.approvals.map((a) => [a.answer, a.settled])).toEqual([[answer, true]])
  expect(t.sent).toHaveLength(1)
})

it('stops a turn in which the person declined a card instead of continuing it', async () => {
  const t = await setup(async (request, turn, _extra, runner) => {
    if (turn > 1) return done('Next turn asked again')
    const verdict = await runner.askFor(request.channel!, async () => 'approve', 5000)!({ words: 'Run this command? pwd && ls', url: 'file:///C:/work#abc' })
    return { ...done(`command: ${verdict}`, 2), unfinished: true }
  })
  const running = t.chat('Make the docx')
  const card = await vi.waitFor(async () => {
    const task = (await listTasks(t.paths)).at(-1)!
    expect(task?.approvals).toHaveLength(1)
    return task
  }, { timeout: 5000 })
  await t.call('tasks:decide', card.id, card.approvals[0]!.id, 'decline')
  await running
  const task = await t.settle('waiting')
  expect(task.result).toBe('command: cancel')
  expect(t.sent).toHaveLength(1)
  expect(task.log.at(-1)?.line).toContain('declined a command')
  await t.chat('Do it without commands')
  expect((await t.settle('done')).result).toBe('Next turn asked again')
})

it('leaves committing presses for the person, one per page, and makes exactly the approved ones', async () => {
  const verdicts: string[] = []
  const t = await setup(async (request, turn, _extra, runner) => {
    const ask = runner.askFor(request.channel!, async () => 'approve', 0)!
    for (const n of [1, 2]) verdicts.push(await ask({ words: 'Place on hold', url: `https://portal.example/invoices/${n}` }))
    return done(turn === 1 ? 'Everything else done' : 'Hold placed', 6)
  })
  await t.chat('Hold the duplicate invoices')
  const waiting = await t.settle('waiting')
  expect(waiting.approvals.map((a) => a.url)).toEqual(['https://portal.example/invoices/1', 'https://portal.example/invoices/2'])
  await t.call('tasks:decide', waiting.id, waiting.approvals[0]!.id, 'approve')
  await t.call('tasks:decide', waiting.id, waiting.approvals[1]!.id, 'decline')
  await t.settle('done')
  expect(verdicts).toEqual(['later', 'later', 'approve', 'cancel'])
  expect(t.sent[1]!.request.message).toContain('Approved: "Place on hold" on portal.example (https://portal.example/invoices/1)')
  expect(t.sent[1]!.extra).toMatchObject({ quiet: true })
  expect(t.sent[1]!.extra?.waits).toBeUndefined()
})

it('refuses a second message while the work runs, stops on request, and continues interrupted work after a restart', async () => {
  let release!: () => void
  const t = await setup((_r, turn) => turn === 1 ? new Promise<TurnOutcome>((resolve) => { release = () => resolve(done('late')) }) : Promise.resolve(done('Resumed and finished')))
  const first = t.chat('Long job')
  await t.settle('running')
  await expect(t.chat('Another thing')).rejects.toThrow('still working')
  await t.runner.stopChannel('bot-bot-1')
  release()
  await first
  expect((await t.settle('stopped')).result).toBeUndefined()
  const task = await createTask(t.paths, 'Tidy the shared drive', 'bot-z')
  await updateTask(t.paths, task.id, (x) => { x.state = 'running'; x.turns = 1 })
  await t.runner.resume()
  await vi.waitFor(async () => expect((await listTasks(t.paths)).find((x) => x.id === task.id)).toMatchObject({ state: 'done', result: 'Resumed and finished' }))
  expect(t.sent).toHaveLength(2)
})

it('claims a channel before disk awaits and does not dispatch after an early Stop', async () => {
  const t = await setup(async () => done('Unexpected'))
  const first = t.chat('One job')
  await expect(t.chat('Two jobs')).rejects.toThrow('still working')
  await t.runner.stopChannel('bot-bot-1')
  await first
  expect(t.sent).toHaveLength(0)
  expect((await listTasks(t.paths))[0]!.state).toBe('stopped')
})

it('marks a rejected first send failed so the conversation is not stuck running', async () => {
  const t = await setup(async () => { throw new Error('Provider unavailable') })
  await expect(t.chat('One job')).rejects.toThrow('Provider unavailable')
  expect((await listTasks(t.paths))[0]!.state).toBe('failed')
  await expect(t.chat('Try a different job')).rejects.toThrow('Provider unavailable')
  expect((await listTasks(t.paths)).map(task => task.state)).toEqual(['failed', 'failed'])
  expect(t.sent).toHaveLength(4)
  expect(t.sent.filter(one => one.extra?.closing)).toHaveLength(2)
})

it('consumes duplicate decisions once and reconfirms a deferred action on the live page', async () => {
  const confirm = vi.fn(async () => 'cancel' as const)
  const verdicts: string[] = []
  const t = await setup(async (request, _turn, _extra, runner) => {
    verdicts.push(await runner.askFor(request.channel!, confirm, 0)!({ words: 'Send', url: 'https://example.test/draft' }))
    return done('Draft prepared', 1)
  })
  await t.chat('Prepare a draft')
  const waiting = await t.settle('waiting')
  await Promise.all([1, 2, 3].map(() => t.call('tasks:decide', waiting.id, waiting.approvals[0]!.id, 'approve')))
  await t.settle('done')
  expect(t.sent).toHaveLength(2)
  expect(confirm).toHaveBeenCalledTimes(1)
  expect(verdicts).toEqual(['later', 'cancel'])
})

it('does not exceed the call ceiling when continuing after a question', async () => {
  const t = await setup(async () => done('Unexpected'))
  const task = await createTask(t.paths, 'Long job', 'bot-1')
  await updateTask(t.paths, task.id, x => { x.state = 'waiting'; x.question = 'Continue?'; x.turns = TASK_MAX_TURNS })
  await t.chat('Continue')
  expect(t.sent).toHaveLength(0)
  expect((await listTasks(t.paths))[0]).toMatchObject({ state: 'failed', turns: TASK_MAX_TURNS })
  expect(t.delivered).toEqual(['AI usage limit reached. I can pick this up again in a while.'])
})

it('continues unfinished work despite an offered alternative, then waits on a repeated reason', async () => {
  const t = await setup(async () => ({ ...done('PageOne에서 연차 화면을 찾지 못했어요.', 4), unfinished: true }), channel => channel === 'bot-bot-1')
  await t.chat('Workday에서 연차 확인해줘')
  const task = await t.settle('waiting')
  expect(task.turns).toBe(2)
  expect(t.sent).toHaveLength(2)
  expect(task.log.some(entry => entry.line === 'Continuing unfinished work (1/3)')).toBe(true)
  expect(t.remembered).toEqual([])
})

it('keeps a running approval card past two minutes and resumes the same turn', async () => {
  let settled = false
  const t = await setup(async (request, _turn, _extra, runner) => {
    const result = await runner.askFor(request.channel!, async () => 'approve')!({ words: 'Send', url: 'https://example.test/draft' })
    settled = true
    return done(result)
  })
  const running = t.chat('Send the draft')
  const waiting = await vi.waitFor(async () => {
    const task = (await listTasks(t.paths)).at(-1)!
    expect(task?.approvals).toHaveLength(1)
    return task
  })
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 180_000)
  try {
    await new Promise(resolve => setTimeout(resolve, 1100))
    expect(settled).toBe(false)
    expect((await listTasks(t.paths)).at(-1)!.approvals[0]!.answer).toBeUndefined()
    await t.call('tasks:decide', waiting.id, waiting.approvals[0]!.id, 'approve')
    await running
    expect((await t.settle('done')).result).toBe('approve')
  } finally { clock.mockRestore() }
})


it.each(['empty', 'throw'])('keeps user Stop authoritative when cancellation returns %s', async mode => {
  const t = await setup(async () => {
    await new Promise<void>(resolve => { t.aborted.resolve = resolve })
    if (mode === 'throw') throw new Error('Cancelled')
    return undefined
  })
  const running = t.chat('Read a delayed page')
  await vi.waitFor(() => expect(t.aborted.resolve).toBeDefined())
  await t.runner.stopChannel('bot-bot-1')
  await running
  expect((await t.settle('stopped')).log.at(-1)?.line).toBe('Stopped by you')
  expect(t.events.some(event => event.type === 'chat:error')).toBe(false)
  expect(t.notified.some(line => line.startsWith('failed:'))).toBe(false)
})

it('reuses an explicit task approval for matching url and words while reconfirming each action', async () => {
  const confirm = vi.fn(async () => 'approve' as const)
  const verdicts: string[] = []
  const t = await setup(async (request, turn, _extra, runner) => {
    const ask = runner.askFor(request.channel!, confirm, 0)!
    verdicts.push(await ask({ words: 'Submit', url: 'https://report.test/time' }))
    if (turn > 1) verdicts.push(await ask({ words: 'Submit', url: 'https://report.test/time' }))
    return done('Submitted entries')
  })
  await t.chat('Submit the time entries')
  const waiting = await t.settle('waiting')
  await t.call('tasks:decide', waiting.id, waiting.approvals[0]!.id, 'approve-task')
  const finished = await t.settle('done')
  expect(finished.approvals).toHaveLength(1)
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(verdicts).toEqual(['later', 'approve', 'approve'])
  await t.chat('Submit another report')
  expect((await t.settle('waiting')).approvals).toHaveLength(1)
  expect(confirm).toHaveBeenCalledTimes(2)
})

it('waits after a blocked collection result without rereading the barrier', async () => {
  const t = await setup(async () => ({ ...done('Sign in to continue.'), asked: true }))
  await t.chat('Read the report')
  const task = await t.settle('waiting')
  expect(task.question).toBe('Sign in to continue.')
  expect(task.turns).toBe(1)
  expect(t.sent).toHaveLength(1)
})

it.each(['approve', 'approve-task'] as const)('reuses %s for the same app control and input, then asks for changed input', async answer => {
  const confirm = vi.fn(async () => 'approve' as const)
  const verdicts: string[] = []
  const target = { words: 'Allow Send', url: 'engram://app/Claude#Send', scope: 'original-draft-hash' }
  const t = await setup(async (request, turn, _extra, runner) => {
    const ask = runner.askFor(request.channel!, confirm, 0)!
    verdicts.push(await ask(target))
    if (turn > 1) {
      verdicts.push(await ask(target))
      verdicts.push(await ask({ ...target, scope: 'changed-draft-hash' }))
    }
    return done('Checked approval scope')
  })
  await t.chat('Send the quiet draft')
  const waiting = await t.settle('waiting')
  await t.call('tasks:decide', waiting.id, waiting.approvals[0]!.id, answer)
  const changed = await t.settle('waiting')
  expect(changed.approvals).toHaveLength(2)
  expect(changed.approvals[0]!.answer).toBe(answer)
  expect(changed.approvals[1]!.answer).toBeUndefined()
  expect(verdicts).toEqual(['later', 'approve', 'approve', 'later'])
  expect(confirm).toHaveBeenCalledTimes(2)
  await t.runner.stopChannel('bot-bot-1')
})

it.each(['approve', 'approve-task'] as const)('finishes matching app retries with one %s card', async answer => {
  const confirm = vi.fn(async () => 'approve' as const)
  const target = { words: 'Allow Send', url: 'engram://app/Claude#Send', scope: 'same-private-draft' }
  const t = await setup(async (request, turn, _extra, runner) => {
    const ask = runner.askFor(request.channel!, confirm, 0)!
    if (await ask(target) === 'later') return done('Waiting')
    expect(await ask(target)).toBe('approve')
    return done(`Approved on turn ${turn}`)
  })
  await t.chat('Send the draft once')
  const waiting = await t.settle('waiting')
  await t.call('tasks:decide', waiting.id, waiting.approvals[0]!.id, answer)
  expect((await t.settle('done')).approvals).toHaveLength(1)
  expect(confirm).toHaveBeenCalledTimes(2)
  await t.chat('Start a different send task')
  expect((await t.settle('waiting')).approvals).toHaveLength(1)
  expect(confirm).toHaveBeenCalledTimes(2)
  await t.runner.stopChannel('bot-bot-1')
})

it.each(['approve', 'approve-task'] as const)('bounds app %s to its turn or task across continuations', async answer => {
  const target = { words: 'Allow Send', url: 'engram://app/Claude#Send', scope: 'same-draft' }
  const t = await setup(async (request, turn, _extra, runner) => {
    const ask = runner.askFor(request.channel!, async () => 'approve', 0)!
    if (await ask(target) === 'later') return done('Waiting for approval')
    if (turn === 2) return { ...done('Continue checking'), unfinished: true }
    return done('Checked')
  })
  await t.chat('Check the send across turns')
  const waiting = await t.settle('waiting')
  await t.call('tasks:decide', waiting.id, waiting.approvals[0]!.id, answer)
  const result = await t.settle(answer === 'approve' ? 'waiting' : 'done')
  expect(result.approvals).toHaveLength(answer === 'approve' ? 2 : 1)
  if (answer === 'approve') await t.runner.stopChannel('bot-bot-1')
})

it.each([['approve-task', 'sequential'], ['approve-task', 'together'], ['approve-task', 'deferred'], ['approve', 'sequential'], ['approve', 'together'], ['approve', 'deferred']] as const)('after %s, a different command in a %s task asks once per kind', async (answer, mode) => {
  const confirm = vi.fn(async () => 'approve' as const)
  const t = await setup(async (request, _turn, _extra, runner) => {
    const ask = runner.askFor(request.channel!, confirm, mode === 'deferred' ? 0 : 5000)!
    return done((mode === 'sequential' ? [await ask(command('pwd')), await ask(command('ls'))] : await Promise.all([ask(command('pwd')), ask(command('ls'))])).join(' '))
  })
  const running = t.chat('Retitle the Word file')
  const first = await cards(t.paths, 1)
  await new Promise(resolve => setTimeout(resolve, 1100))
  expect((await listTasks(t.paths)).at(-1)!.approvals).toHaveLength(1)
  await t.call('tasks:decide', first.id, first.approvals[0]!.id, answer)
  if (answer === 'approve') { const second = await cards(t.paths, 2); await t.call('tasks:decide', second.id, second.approvals[1]!.id, 'approve') }
  await running
  const task = await t.settle('done')
  expect([task.result, task.approvals.length, confirm.mock.calls.length]).toEqual(['approve approve', answer === 'approve-task' ? 1 : 2, 2])
  const next = t.chat('Retitle another file')
  await cards(t.paths, 1, task.id)
  await t.runner.stopChannel('bot-bot-1').then(() => next)
}, 15000)

it('keeps a saved decline and a saved task allowance after a restart', async () => {
  const confirm = vi.fn(async () => 'approve' as const)
  const t = await setup(async (request, _turn, _extra, runner) => {
    const ask = runner.askFor(request.channel!, confirm, 0)!
    return done([await ask(command('rm -rf out')), await ask(command('pwd'))].join(' '))
  })
  const saved = await createTask(t.paths, 'Retitle the Word file', 'bot-1'), at = new Date().toISOString()
  await updateTask(t.paths, saved.id, x => {
    x.state = 'waiting'; x.question = 'Continue?'
    x.approvals = [{ id: 'a-1', ...command('rm -rf out'), host: '', at, answer: 'decline', settled: true }, { id: 'a-2', ...command('ls'), host: '', at, answer: 'approve-task', settled: true }]
  })
  const task = await t.chat('Continue').then(() => t.settle('done'))
  expect([task.result, confirm.mock.calls.length, task.approvals.length]).toEqual(['cancel approve', 1, 2])
})

it('scopes a command allowance to its file host and sandbox side, not its folder', async () => {
  const t = await setup(async (request, turn, _extra, runner) => {
    const ask = runner.askFor(request.channel!, async () => 'approve', 0)!
    const asks = turn === 1 ? [command('pwd')] : [command('pwd'), command('ls', 'file:///tmp/other'), command('ls', 'file://server/tmp/work'), { words: 'Allow commands for this bot?', url: 'file:///tmp/work' }]
    const verdicts: string[] = []
    for (const one of asks) verdicts.push(await ask(one))
    return done(verdicts.join(' '))
  })
  const waiting = await t.chat('Retitle the Word file').then(() => t.settle('waiting'))
  await t.call('tasks:decide', waiting.id, waiting.approvals[0]!.id, 'approve-task')
  await vi.waitFor(async () => expect((await listTasks(t.paths)).at(-1)!.result).toBe('approve approve later later'), { timeout: 5000 })
  const after = await t.settle('waiting')
  expect(after.approvals.slice(1).map(a => a.url)).toEqual([command('ls', 'file://server/tmp/work').url, 'file:///tmp/work'])
  await t.runner.stopChannel('bot-bot-1')
})

it.each(['approve-task', 'approve'] as const)('after %s on a member\'s read card, the same file read by another member or a later step asks again only when it was allowed once', async answer => {
  const read = (who: string, file = 'memo.txt') => ({ words: `${who}Read this file?\n/tmp/work/${file}`, url: `file:///tmp/work/${file}#read` })
  const t = await setup(async (request, turn, _extra, runner) => {
    const ask = runner.askFor(request.channel!, async () => 'approve', 0)!
    const asks = turn === 1 ? [read('Legal lead: ')] : request.message === 'Another task' ? [read('')] : [read('Legal lead: '), read('Schedule lead: '), read(''), read('', 'other.txt')]
    const verdicts: string[] = []
    for (const one of asks) verdicts.push(await ask(one))
    return done(verdicts.join(' '))
  })
  const waiting = await t.chat('Plan the launch with a team').then(() => t.settle('waiting'))
  await t.call('tasks:decide', waiting.id, waiting.approvals[0]!.id, answer)
  await vi.waitFor(async () => expect((await listTasks(t.paths)).at(-1)!.result).toBe(answer === 'approve-task' ? 'approve approve approve later' : 'approve later later later'), { timeout: 5000 })
  const after = await t.settle('waiting')
  expect(after.approvals.filter(a => !a.answer).map(a => a.words)).toEqual([...(answer === 'approve-task' ? [] : [read('Schedule lead: ').words]), read('', 'other.txt').words])
  await t.runner.stopChannel('bot-bot-1')
  await t.chat('Another task')
  const next = await t.settle('waiting')
  expect([next.id === waiting.id, next.approvals.map(a => [a.url, a.answer])]).toEqual([false, [[read('').url, undefined]]])
  await t.runner.stopChannel('bot-bot-1')
})

it('a job picked back up after launch is announced by one fixed line in the asker\'s language before its lead step runs, and that step is not asked to word the notice', async () => {
  const t = await setup(async () => done(''))
  const korean = await createTask(t.paths, '거래처 목록 엑셀로 묶어줘', 'bot-2')
  const english = await createTask(t.paths, 'Tidy the supplier list', 'bot-3')
  for (const one of [korean, english]) await updateTask(t.paths, one.id, x => { x.state = 'running'; x.turns = 1 })
  await t.runner.resume()
  await vi.waitFor(() => expect(t.sent).toHaveLength(4))
  expect(t.sent.filter(one => one.extra?.closing)).toHaveLength(2)
  expect((await listTasks(t.paths)).map(task => task.state)).toEqual(['failed', 'failed'])
  expect(new Set(t.delivered.slice(0, 2))).toEqual(new Set([backLine(true), backLine(false)]))
  for (const { request } of t.sent) expect(request.message).not.toMatch(/tell the person/i)
  for (const line of [backLine(true), backLine(false)]) expect(line).not.toMatch(/[a-z_]+\(|\b(task|job|card|record|session|turn)\b|에이전트|세션|턴|토큰/i)
})

it('the after-launch resume continues leftovers of the last run with one lead step and never touches work begun in this one', async () => {
  const t = await setup(async () => done('끝냈어요'))
  await t.chat('이번 주 일정 정리해줘')
  const own = await t.settle('done')
  const left = await createTask(t.paths, '어제 하던 일', 'bot-2')
  await updateTask(t.paths, own.id, x => { x.state = 'running' })
  await updateTask(t.paths, left.id, x => { x.state = 'running'; x.turns = 1 })
  await t.runner.resume()
  const after = await listTasks(t.paths)
  expect(after.find(x => x.id === own.id)).toMatchObject({ state: 'running' })
  expect(after.find(x => x.id === own.id)!.question).toBeUndefined()
  expect(after.find(x => x.id === left.id)!.record?.resumes).toBe(1)
  await vi.waitFor(async () => expect((await listTasks(t.paths)).find(x => x.id === left.id)!.state).toBe('done'))
  expect(t.sent.at(-1)!.request).toMatchObject({ botId: 'bot-2', message: expect.stringContaining('The app restarted mid-job.') })
  expect((await listTasks(t.paths)).find(x => x.id === left.id)!.question).toBeUndefined()
})

it.each(['auth', 'quota'] as const)('closes a returned %s end reason without another model call', async kind => {
  const t = await setup(async () => ({ ...done('', 1), endReason: kind, unfinished: true }))
  await t.chat('Check the ferry timetable')
  await t.settle('failed')
  expect(t.sent).toHaveLength(1)
  expect(t.events.filter(event => event.type === 'chat:error')).toHaveLength(1)
})
