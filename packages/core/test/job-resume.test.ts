import { expect, it } from 'vitest'
import { resultOwed } from '../src/job-ledger.js'
import { continuationPrompt, hireRefusal, restartJob, TASK_TOKEN_BUDGET, type DelegatedTask, type TeamMember } from '../src/delegated-tasks.js'

const NOW = new Date('2026-12-06T09:00:00.000Z')
const EARLIER = '2026-12-06T08:59:00.000Z'
const part = (id: string, state: TeamMember['state'], more: Partial<TeamMember> = {}): TeamMember => ({ id, parentId: null, depth: 1, role: `mate ${id}`, brief: `look up bakery ${id}`, background: true, state, sessionKey: `team-t-${id}`, hiredAt: EARLIER, ...more })
const job = (more: Partial<DelegatedTask> = {}): DelegatedTask => ({ id: 't-1', goal: 'Find three bakeries open before seven', botId: 'b', state: 'running', turns: 3, tokensUsed: 4_000, createdAt: EARLIER, updatedAt: EARLIER, approvals: [], log: [], ...more })
const team = (...members: TeamMember[]) => ({ members, ask: 'Three bakeries open before seven, one per mate', hires: members.length, maxHires: 6, maxDepth: 2, big: false })

it('keeps handed-back parts and sends only the open part back to work with a fresh window', () => {
  const kept = part('m1', 'done', { result: 'Wheat Corner opens 6:30', handBack: { items: [{ text: 'Wheat Corner opens 6:30', sources: ['https://wheat.example'] }], status: 'done' }, finishedAt: EARLIER })
  const task = job({ state: 'waiting', awaitingEmployees: true, team: team(kept, structuredClone({ ...kept, id: 'm2' }), part('m3', 'working', { background: undefined })) })
  const before = structuredClone(task.team!.members.slice(0, 2))
  expect(restartJob(task, NOW)).toBe('resume')
  expect(task.team!.members.slice(0, 2)).toEqual(before)
  expect(task.team!.members[2]).toMatchObject({ state: 'hired', hiredAt: NOW.toISOString(), background: true })
  expect(task).toMatchObject({ state: 'queued', record: { resumes: 1, resumedAt: NOW.toISOString() } })
  expect(task.awaitingEmployees).toBeUndefined()
})

it('owes only the result step when every part has handed back', () => {
  const task = job({ team: team(part('m1', 'done', { result: 'Rye House 6:45' }), part('m2', 'failed', { result: 'Failed: page gone' })) })
  expect(restartJob(task, NOW)).toBe('report')
  expect(task).toMatchObject({ state: 'waiting', awaitingEmployees: true })
})

it('leaves a job that waits for the person: a question, an unanswered card, a part asking, or a pause', () => {
  for (const more of [{ state: 'waiting' as const, question: 'Which neighbourhood?' }, { state: 'waiting' as const, approvals: [{ id: 'a1', words: 'Send the list', host: 'mail', url: 'mailto:x', at: EARLIER }] }, { team: team(part('m1', 'waiting')) }, { state: 'waiting' as const }]) {
    const task = job(more)
    expect(restartJob(task, NOW)).toBe('leave')
    expect(task.state).toBe('waiting')
    expect(task.record?.resumes).toBeUndefined()
  }
})

it('a job that waits for the person while a part is still open resumes that part at once and keeps what the person owes: the card, the question, an asking mate', () => {
  const asking = part('m1', 'waiting', { result: 'Should I count the stall inside the station?' })
  const card = { id: 'a1', words: 'Message the café owner', host: 'chat', url: 'https://chat.example', at: EARLIER }
  for (const more of [{ team: team(structuredClone(asking), part('m2', 'working')) }, { state: 'waiting' as const, approvals: [card], team: team(part('m2', 'reviewing')) }, { state: 'waiting' as const, question: 'Weekdays only?', team: team(part('m2', 'hired', { background: undefined })) }, { state: 'waiting' as const, team: team(part('m2', 'working')) }]) {
    const task = job(more)
    const kept = structuredClone({ asking: task.team!.members.filter(m => m.state === 'waiting'), approvals: task.approvals, question: task.question })
    expect(restartJob(task, NOW)).toBe('resume')
    expect({ asking: task.team!.members.filter(m => m.state === 'waiting'), approvals: task.approvals, question: task.question }).toEqual(kept)
    expect(task.team!.members.find(m => m.id === 'm2')).toMatchObject({ state: 'hired', background: true, hiredAt: NOW.toISOString() })
    expect(task.state).toBe('queued')
  }
})

it('a job with parts on its third resume or after a day untouched starts no part again and owes its closing result, with why each part ended; a job with no parts is parked', () => {
  const third = job({ record: { done: [], resumes: 2 }, team: team(part('m1', 'working'), part('m2', 'hired')) })
  expect(restartJob(third, NOW)).toBe('report')
  expect(third).toMatchObject({ state: 'waiting', awaitingEmployees: true, record: { resumes: 2 } })
  expect(third.team!.members.map(m => [m.state, m.ended, m.result])).toEqual([['failed', 'stopped', 'Failed: the app restarted while this member was working.'], ['failed', 'never-started', 'Failed: the app restarted while this member was working.']])
  expect(resultOwed(third)).toBe(true)
  expect(continuationPrompt(third, 'report')).toContain('[ended without a result: it never started; nobody is working on it]')
  const stale = job({ updatedAt: new Date(NOW.getTime() - 25 * 60 * 60 * 1000).toISOString() })
  expect(restartJob(stale, NOW)).toBe('park')
  expect(stale.state).toBe('waiting')
  expect(stale.awaitingEmployees).toBeUndefined()
})

it('a paused job whose parts ended with nobody told is not left: its closing result is owed at the next launch', () => {
  const task = job({ state: 'waiting', team: team(part('m1', 'done', { unfinished: true })) })
  expect(restartJob(task, NOW)).toBe('report')
  task.team!.members[0]!.told = true
  expect(restartJob(job({ state: 'waiting', team: task.team }), NOW)).toBe('leave')
})

it('an own part cut off by a quit gets one more start however late the app comes back, while a lookup beside it past the due time ends; the second cut ends it too', () => {
  const task = job({ state: 'waiting', awaitingEmployees: true, dueAt: EARLIER, team: team(part('m1', 'working', { own: true, make: true }), part('m2', 'working'), part('m3', 'hired', { own: true, make: true })) })
  expect(restartJob(task, NOW)).toBe('resume')
  expect(task.team!.members.map(m => [m.state, m.ended, m.hiredAt, m.attempts?.length])).toEqual([['hired', undefined, EARLIER, 1], ['failed', 'timed-out', EARLIER, undefined], ['hired', undefined, EARLIER, undefined]])
  Object.assign(task.team!.members[0]!, { state: 'working' })
  Object.assign(task.team!.members[2]!, { state: 'done', result: 'Shelf labels made' })
  expect(restartJob(task, NOW)).toBe('report')
  expect(task.team!.members[0]).toMatchObject({ state: 'failed', ended: 'stopped' })
  expect(resultOwed(task)).toBe(true)
  expect(continuationPrompt(task, 'report')).toContain('[ended without a result: it was stopped; nobody is working on it]')
})

it('settles every card answered before the restart so none of them grants anything after it', () => {
  const task = job({ approvals: [{ id: 'a1', words: 'Post the summary', host: 'board', url: 'https://board.example', at: EARLIER, answer: 'approve-task' }, { id: 'a2', words: 'Delete the draft', host: 'files', url: 'file:///d', at: EARLIER, answer: 'approve' }] })
  expect(restartJob(task, NOW)).toBe('resume')
  expect(task.approvals.map(a => a.settled)).toEqual([true, true])
  expect(task.record!.resumedAt! > task.approvals[0]!.at).toBe(true)
})

it('resumes a job stored before step 4 from its goal, and the lead step gets the record card with its committed actions', () => {
  const old = job()
  expect(restartJob(old, NOW)).toBe('resume')
  expect(continuationPrompt(old, 'restart')).toContain('The delegated task, verbatim:\nFind three bakeries open before seven')
  const recorded = job({ team: team(part('m1', 'done', { result: 'Wheat Corner' }), part('m2', 'working', { title: 'east side' })), record: { done: [{ at: EARLIER, kind: 'part', text: 'mate m1: done, 1 items' }], next: 'East side bakery still missing.', actions: [{ tool: 'press', args: { target: 'Save shortlist' } }] } })
  restartJob(recorded, NOW)
  const card = continuationPrompt(recorded, 'restart')
  expect(card).toContain('Ask card: Three bakeries open before seven, one per mate')
  expect(card).toContain('- mate m1: done, 1 items')
  expect(card).toContain('Left: East side bakery still missing.')
  expect(card).toContain('- press {"target":"Save shortlist"}')
  expect(card).toContain('In the background again; their one result comes here by itself: helper 2 (east side)')
})

it('bounds the record card to 2,000 characters whatever the record holds', () => {
  const task = job({ record: { done: Array.from({ length: 40 }, (_, i) => ({ at: EARLIER, kind: 'action' as const, text: `press ${'x'.repeat(280)} ${i}` })), next: 'n'.repeat(600), actions: Array.from({ length: 40 }, (_, i) => ({ tool: 'press', args: { target: `button ${i} ${'y'.repeat(200)}` } })) } })
  const card = continuationPrompt(task, 'restart')
  expect(card.slice(card.indexOf('Job record:'), card.indexOf('\n\nThe delegated task, verbatim:')).length).toBeLessThanOrEqual(2000)
})

it('carries the token and step counts across a restart, so the job budget still holds', () => {
  const task = job({ tokensUsed: TASK_TOKEN_BUDGET, team: team(part('m1', 'working')) })
  restartJob(task, NOW)
  expect(task.tokensUsed).toBe(TASK_TOKEN_BUDGET)
  expect(task.turns).toBe(3)
  expect(hireRefusal(task, null, 1, 0, [task])).toContain('Job limit')
})

it('tells the resumed lead step that reopened parts run in the background and bring their own result, and says nothing of the kind when only the lead had work left', () => {
  const split = job({ team: team(part('m1', 'done', { result: 'Pier 3 ferry at 05:50' }), part('m2', 'working', { title: 'harbor south' }), part('m3', 'hired', { title: 'harbor west' })) })
  restartJob(split, NOW)
  const card = continuationPrompt(split, 'restart')
  expect(card).toContain('do only what is left')
  expect(card).toContain('In the background again; their one result comes here by itself: helper 2 (harbor south); helper 3 (harbor west)')
  const solo = job({ record: { done: [{ at: EARLIER, kind: 'file', text: 'ferry-times.xlsx' }], next: 'Fill the west harbor row.' } })
  restartJob(solo, NOW)
  expect(continuationPrompt(solo, 'restart')).not.toContain('In the background again')
})
