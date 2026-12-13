import { copyFile, mkdir } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { friendLanded, reopenFriendPart } from '../src/company-tools.js'
import { continuationPrompt, endOpenMembers, listTasks, releaseMembers, restartJob, UNNAMED, type DelegatedTask, type TeamMember } from '../src/delegated-tasks.js'
import { attemptLedger, partActor, partAttribution, backToWork, cardParts, closeJob, fateTag, handedBackYet, jobFacts, jobOpen, jobParts, jobState, markTold, partFate, partFacts, partView, recover, resultOwed, runningFact, setAside, toldBy, unstartedThen, PART_REASONS, type HealMove, type HealReason, type PartKind } from '../src/job-ledger.js'
import { LOOKUP_ROUND_MS } from '../src/team-hire-tools.js'
import { TAKEN_OFF } from '../src/team-hire-tools.js'
import type { VaultPaths } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'
import { readCard } from './result-card.js'

const AT = '2026-12-11T01:20:14.000Z'
const NOW = new Date('2026-12-11T01:30:00.000Z')
const part = (id: string, state: TeamMember['state'], more: Partial<TeamMember> = {}): TeamMember => ({ id, parentId: null, depth: 1, role: `mate ${id}`, brief: `ferry times ${id}`, botId: `bot-${id}`, lookup: true, background: true, state, sessionKey: `team-t-${id}`, hiredAt: AT, ...more })
const job = (members: TeamMember[], more: Partial<DelegatedTask> = {}): DelegatedTask => ({ id: 't-1', goal: 'Ferry times to the three islands', botId: 'lead', state: 'waiting', turns: 1, createdAt: AT, updatedAt: AT, approvals: [], log: [], team: { members, ask: 'Ferry times to the three islands, one per mate', hires: members.length, maxHires: 6, maxDepth: 2, big: false }, ...more })
const found = (id: string, more: Partial<TeamMember> = {}): TeamMember => part(id, 'done', { result: 'First boat 07:10', handBack: { items: [{ text: 'First boat 07:10', sources: ['https://ferry.example/a'] }], status: 'done' }, ...more })
const NOBODY = /^ended without a result: .+; nobody is working on it$/

it('credits only a recorded teammate, independent of names in the request', () => {
  const helper = found('a', { botId: undefined, role: '지민', topic: '계산' })
  const named = found('b', { botId: 'bot-b', role: '서연' })
  const task = job([helper, named], { goal: '지민에게 일 년의 초를 구해 달라고 해줘' })
  const card = readCard(continuationPrompt(task, 'report'))
  expect(partActor(helper)).toBe('unnamed helper')
  expect(partAttribution(helper).actors).toEqual(['helper'])
  expect(card.parts[0]?.who).toBe('도우미')
  expect(partActor(named)).toBe('서연')
  expect(card.parts[1]?.who).toBe('서연')
})

it('uses the recorded actor in every part credit and never a part title as a person', () => {
  const files = ['../src/delegated-tasks.ts', '../src/job-ledger.ts', '../src/company-tools.ts', '../../../apps/desktop/src/main/team-runner.ts', '../../../apps/desktop/src/main/task-closing.ts']
  for (const file of files) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8')
    expect(source).not.toContain('partName(')
    expect(source).not.toMatch(/\$\{(?:m|part|member)\.role\}|\.map\(\s*(?:m|part|member)\s*=>\s*(?:m|part|member)\.role\s*\)/)
    expect(source).toContain('partActor')
  }
})

it('keeps attempt actors and counts in the one recorded attribution function', () => {
  const ledger = readFileSync(new URL('../src/job-ledger.ts', import.meta.url), 'utf8')
  const outside = ledger.replace(/export function partAttribution\([\s\S]*?\n}\n/, '')
  expect(outside.replace(/export const slotNamed[^\n]*\n/, '')).not.toMatch(/m\.(?:misses|givenOver|attempts)\b/)
  expect(outside).not.toMatch(/\$\{(?:m\.role|one\.who)\}[^\n]*attempt/)
  const prompt = readFileSync(new URL('../src/delegated-tasks.ts', import.meta.url), 'utf8')
  expect(prompt.slice(prompt.indexOf('function partLine'), prompt.indexOf('export const appTurn'))).not.toMatch(/m\.(?:misses|givenOver|attempts)\b/)
})

describe('a part has exactly one ending, with a reason when it brought nothing', () => {
  it('reads each stored shape as running, asking, found, nothing or ended with its reason', () => {
    expect(partFate(part('a', 'hired'))).toEqual({ as: 'running' })
    expect(partFate(part('a', 'working'))).toEqual({ as: 'running' })
    expect(partFate(part('a', 'waiting', { result: 'Which pier?' }))).toEqual({ as: 'asking' })
    expect(partFate(found('a'))).toEqual({ as: 'found' })
    expect(partFate(part('a', 'done', { result: '', handBack: { items: [], status: 'nothing' } }))).toEqual({ as: 'nothing' })
    expect(partFate(part('a', 'done', { result: '', want: 3, handBack: { items: [], status: 'partial' } }))).toEqual({ as: 'nothing' })
    expect(partFate(part('a', 'done', { unfinished: true }))).toEqual({ as: 'ended', reason: 'no-result' })
    expect(partFate(part('a', 'done', { result: '' }))).toEqual({ as: 'ended', reason: 'no-result' })
    expect(partFate(part('a', 'failed', { result: 'Failed: page gone' }))).toEqual({ as: 'ended', reason: 'unknown' })
    expect(partFate(part('a', 'done', { result: 'half', review: { ok: false, note: 'x' } }))).toEqual({ as: 'ended', reason: 'unknown' })
    for (const reason of PART_REASONS) expect(partFate(part('a', 'done', { unfinished: true, ended: reason }))).toEqual({ as: 'ended', reason })
  })

  it('a part taken off or released before it finished is no part of the job; one that finished and was released at the job\'s end still is', () => {
    const task = job([part('a', 'released'), part('b', 'released', { unfinished: true, review: { ok: false, note: TAKEN_OFF } }), part('c', 'released', { unfinished: true }), found('d', { state: 'released' }), part('e', 'working', { background: undefined })])
    expect(jobParts(task).map(m => m.id)).toEqual(['c', 'd'])
  })
})

describe('the job\'s state comes from its parts and its record', () => {
  it('is running while a part works, reporting once they ended, and its closed state after', () => {
    expect(jobState(job([part('a', 'working'), found('b')]))).toBe('running')
    expect(jobState(job([part('a', 'done', { unfinished: true }), found('b')]))).toBe('reporting')
    expect(jobState(job([], { state: 'running' }))).toBe('running')
    expect(jobState(job([found('a')], { state: 'done' }))).toBe('delivered')
    expect(jobState(job([found('a')], { state: 'failed' }))).toBe('failed')
    expect(jobState(job([found('a')], { state: 'stopped' }))).toBe('stopped')
  })

  it('a result is owed for every ended part nobody was told about, and for none while a part still works', () => {
    const task = job([part('a', 'working'), found('b')])
    expect(resultOwed(task)).toBe(false)
    task.team!.members[0] = part('a', 'done', { unfinished: true })
    expect(resultOwed(task)).toBe(true)
    markTold(task, ['a'])
    expect(resultOwed(task)).toBe(true)
    markTold(task, toldBy(task))
    expect(resultOwed(task)).toBe(false)
    expect(task.team!.members.map(m => m.told)).toEqual([true, true])
  })

  it('a running part is never marked told, and the next card holds only what was not told', () => {
    const task = job([part('a', 'working'), found('b')])
    markTold(task, ['a', 'b'])
    expect(task.team!.members.map(m => m.told)).toEqual([undefined, true])
    Object.assign(task.team!.members[0]!, { state: 'done', unfinished: true })
    expect(cardParts(task).map(m => m.id)).toEqual(['a'])
    expect(toldBy(task)).toEqual(['a'])
  })

  it('a part asking the person is neither ended nor told: no result is owed for it and it is not marked', () => {
    const task = job([part('a', 'waiting', { result: 'Which pier?' }), found('b', { told: true })])
    expect(resultOwed(task)).toBe(false)
    markTold(task, ['a'])
    expect(toldBy(task)).toEqual([])
    expect(task.team!.members[0]!.told).toBeUndefined()
  })

  it('something was handed back when a part handed back, with items or with the word that it found none; a part that only ended did not hand back', () => {
    expect(handedBackYet(job([part('a', 'working'), part('b', 'done', { unfinished: true })]))).toBe(false)
    expect(handedBackYet(job([part('a', 'working'), part('b', 'failed', { ended: 'error' })]))).toBe(false)
    expect(handedBackYet(job([part('a', 'working'), found('b')]))).toBe(true)
    for (const state of ['done', 'released'] as const) for (const result of [undefined, '']) expect(handedBackYet(job([part('a', 'working'), part('b', state, { result, handBack: { items: [], status: 'nothing' } })]))).toBe(true)
    expect(handedBackYet(job([part('a', 'working'), part('b', 'done', { handBack: { items: [], status: 'done' } })]))).toBe(true)
  })
})

describe('a friend\'s part that is still out keeps the job open', () => {
  const away = (more: Partial<TeamMember> = {}): TeamMember => part('f', 'working', { botId: undefined, friend: 'fr-1', role: 'Dalbit', late: true, ...more })

  it('the job is open and running while the friend has not answered, whether the others were told at the due time or the friend is the only part', () => {
    for (const task of [job([found('a', { told: true }), away()]), job([away()]), job([found('a', { told: true }), away({ state: 'hired' })])]) {
      expect(jobOpen(task)).toBe(true)
      expect(jobState(task)).toBe('running')
      expect(resultOwed(task)).toBe(false)
    }
  })

  it('a result is still owed at the due time for the parts that ended, and the job is closed for good only after the friend\'s part was told', () => {
    const task = job([found('a'), away()])
    expect(resultOwed(task)).toBe(true)
    markTold(task, toldBy(task))
    expect(jobParts(task).map(m => m.told)).toEqual([true, undefined])
    expect(jobOpen(task)).toBe(true)
    Object.assign(task.team!.members[1]!, { state: 'done', result: 'Open until nine.' })
    expect(jobOpen(task)).toBe(false)
    expect(jobState(task)).toBe('reporting')
    markTold(task, toldBy(task))
    expect(closeJob(task, 'delivered', 'Done')).toBe('delivered')
  })
})

describe('a part with no teammate behind it has a neutral actor and a separate work topic', () => {
  const bare = (id: string, state: TeamMember['state'], more: Partial<TeamMember> = {}): TeamMember => part(id, state, { botId: undefined, role: UNNAMED, topic: `pier ${id}`, title: `pier ${id} timetable`, ...more })

  it('the topic never becomes a teammate credit; recorded teammates and friends keep their names', () => {
    expect(partActor(bare('a', 'working'))).toBe('unnamed helper')
    expect(partActor(bare('a', 'working', { topic: undefined }))).toBe('unnamed helper')
    expect(partActor(bare('a', 'working', { topic: undefined, title: undefined, brief: 'night boats from the east pier\nwith prices' }))).toBe('unnamed helper')
    expect(readCard(continuationPrompt(job([bare('a', 'working')]), 'report')).parts[0]).toMatchObject({ who: 'unnamed helper', part: 'pier a' })
    expect(partActor(part('a', 'working', { topic: 'pier a' }))).toBe('mate a')
    expect(partActor(part('a', 'working', { botId: undefined, friend: 'fr-1', role: 'Dalbit' }))).toBe('Dalbit')
    expect(partActor(part('a', 'working', { role: UNNAMED }))).toBe(UNNAMED)
  })

  it('a result credits the helper without inventing a teammate name for every ending', () => {
    const endings: TeamMember[][] = [
      [bare('a', 'working'), bare('b', 'hired')],
      [bare('a', 'waiting', { result: 'Which pier?' }), bare('b', 'working', { late: true })],
      [bare('a', 'done', { result: 'First boat 07:10', handBack: { items: [{ text: 'First boat 07:10', sources: ['https://ferry.example/a'] }], status: 'done' } }), bare('b', 'done', { result: '', handBack: { items: [], status: 'nothing' } })],
      ...PART_REASONS.map(reason => [bare('a', 'done', { unfinished: true, ended: reason }), bare('b', 'failed', { result: 'Failed: page gone', ended: reason })]),
      [bare('a', 'done', { unfinished: true, ended: 'timed-out', topic: undefined }), bare('b', 'done', { unfinished: true, ended: 'timed-out', topic: undefined, title: undefined })],
    ]
    for (const members of endings) for (const state of ['waiting', 'running', 'done'] as const) {
      const task = job(members, { state })
      const shown = [continuationPrompt(task, 'report'), continuationPrompt(task, 'restart'), continuationPrompt(task, 'limit'), runningFact(task), jobFacts([task], 'lead', NOW)]
      expect(shown[0]).toContain('unnamed helper')
      expect(shown[0]).not.toContain('- mate a')
    }
  })
})

describe('the one exit', () => {
  it.each([
    ['all open', [part('a', 'working'), part('b', 'hired')], ['stopped', 'stopped']],
    ['mixed done and open', [found('a'), part('b', 'working')], ['done', 'stopped']],
    ['all done', [found('a'), found('b')], ['done', 'done']],
    ['partial failure', [part('a', 'failed', { ended: 'error' }), part('b', 'working')], ['failed', 'stopped']],
  ] as const)('preserves recorded outcomes on stop: %s', (_name, members, expected) => {
    const task = job(members.map(m => structuredClone(m)))
    const first = releaseMembers(task.team!, NOW.toISOString())
    closeJob(task, 'stopped', 'Stopped by you')
    expect(task.team!.members.map(m => partView(m, task.state))).toEqual(expected)
    expect(first).toHaveLength(expected.filter(state => state === 'stopped').length)
    expect(jobFacts([task], 'lead', NOW)).toContain('[stopped')
    expect(releaseMembers(task.team!, NOW.toISOString())).toEqual([])
    closeJob(task, 'stopped', 'Stopped by you')
    expect(task.team!.members.map(m => partView(m, task.state))).toEqual(expected)
  })

  it('every bulk exit changes open parts only', () => {
    const task = job([found('a'), part('b', 'failed', { ended: 'no-result' }), part('c', 'released', { ended: 'error' }), part('d', 'waiting'), part('e', 'reviewing')])
    const recorded = task.team!.members.slice(0, 3).map(m => structuredClone(m))
    releaseMembers(task.team!, NOW.toISOString())
    expect(task.team!.members.slice(0, 3)).toEqual(recorded)
    expect(task.team!.members.slice(3).map(m => [m.state, m.ended])).toEqual([['released', 'stopped'], ['released', 'stopped']])
    const aside = job([found('a'), part('b', 'failed', { ended: 'error' }), part('c', 'waiting')])
    setAside(aside, 'Set aside', NOW)
    expect(aside.team!.members.slice(0, 2)).toEqual([found('a'), part('b', 'failed', { ended: 'error' })])
    for (const reason of PART_REASONS) {
      const members = [found('a'), part('b', 'failed', { ended: 'error' }), part('c', 'working')]
      const batch = job(members)
      releaseMembers(batch.team!, NOW.toISOString(), reason)
      expect(batch.team!.members.slice(0, 2)).toEqual(members.slice(0, 2))
      expect(batch.team!.members[2]).toMatchObject({ state: 'released', ended: reason })
    }
    const terminal = [found('a'), part('b', 'failed', { ended: 'error' }), part('c', 'released', { ended: 'stopped' })]
    expect(endOpenMembers(terminal, NOW.toISOString(), 'unknown', ['done', 'failed', 'released'], 'failed')).toEqual([])
    expect(terminal).toEqual([found('a'), part('b', 'failed', { ended: 'error' }), part('c', 'released', { ended: 'stopped' })])
  })
  it('closes as delivered only when every part was told, so not while one works, ended untold or is asking the person; otherwise the job closes as failed and says so in its log', () => {
    const told = job([found('a', { told: true })])
    expect(closeJob(told, 'delivered', 'Done')).toBe('delivered')
    expect(told).toMatchObject({ state: 'done', log: [{ line: 'Done' }] })
    for (const members of [[found('a')], [part('a', 'working'), found('b', { told: true })], [part('a', 'done', { unfinished: true })], [part('a', 'waiting', { result: 'Which pier?' }), found('b', { told: true })]]) {
      const task = job(members)
      expect(closeJob(task, 'delivered', 'Done')).toBe('failed')
      expect(task.state).toBe('failed')
      expect(task.log.at(-1)!.line).toBe('Failed: closed before its result was written. Done')
    }
    const plain = job([], { state: 'running' })
    expect(closeJob(plain, 'delivered', 'Done')).toBe('delivered')
    const stopped = job([part('a', 'working')])
    expect(closeJob(stopped, 'stopped', 'Stopped by you')).toBe('stopped')
    expect(stopped.state).toBe('stopped')
  })
})

describe('a job passed over by the next message', () => {
  it('keeps its untold parts: the asking part has no recorded cause, the question and open cards are dropped, running parts work on, and the job waits for its result', () => {
    const card = { id: 'a-1', words: 'Book the 9 o\'clock boat?', host: 'boats.example', url: 'https://boats.example/book', at: AT }
    const task = job([part('a', 'waiting', { result: 'Which pier?' }), part('b', 'working'), found('c', { told: true })], { question: 'Morning or evening?', approvals: [{ ...card }, { ...card, id: 'a-2', answer: 'approve' }] })
    expect(setAside(task, 'Set aside')).toBe(true)
    expect(task).toMatchObject({ state: 'waiting', awaitingEmployees: true, approvals: [{ answer: 'decline', settled: true }, { answer: 'approve' }] })
    expect(task.question).toBeUndefined()
    expect(task.team!.members.map(partFate)).toEqual([{ as: 'ended', reason: 'unknown' }, { as: 'running' }, { as: 'found' }])
    expect(jobState(task)).toBe('running')
    Object.assign(task.team!.members[1]!, { state: 'done', unfinished: true })
    expect(resultOwed(task)).toBe(true)
    expect(toldBy(task)).toEqual(['a', 'b'])
  })

  it('leaves a job with no part, or with every part told, to be replaced', () => {
    for (const task of [job([], { question: 'Morning or evening?' }), job([found('a', { told: true })], { question: 'Morning or evening?' })]) {
      expect(setAside(task, 'Set aside')).toBe(false)
      expect(task.question).toBe('Morning or evening?')
      expect(task.log).toEqual([])
    }
  })
})

describe('recovery picks one move from the reason, the attempts so far, the time the part\'s holder has left and who held the part; a helper taking over a named part keeps that part\'s time', () => {
  const round = LOOKUP_ROUND_MS
  const rows: [HealReason, number, number, PartKind, HealMove][] = [
    ['never-started', 1, round, 'named', 'retry'],
    ['stalled', 1, round, 'helper', 'retry'],
    ['error', 1, round, 'named', 'retry'],
    ['no-result', 1, round, 'helper', 'retry'],
    ['error', 1, round - 1, 'named', 'fail'],
    ['no-result', 2, round, 'named', 'reassign'],
    ['never-started', 2, round * 3, 'named', 'reassign'],
    ['no-result', 2, round - 1, 'named', 'fail'],
    ['stalled', 2, round, 'helper', 'fail'],
    ['error', 3, round, 'named', 'fail'],
    ['no-result', 3, round, 'helper', 'fail'],
    ['auth', 1, round * 10, 'named', 'fail'],
    ['quota', 1, round * 10, 'helper', 'fail'],
    ['auth', 2, round, 'named', 'fail'],
    ['stopped', 1, round, 'named', 'fail'],
    ['timed-out', 1, round, 'named', 'fail'],
  ]
  it.each(rows)('%s after %i tries with %i ms left, for a %s part → %s', (reason, attempts, left, kind, move) => {
    expect(recover(reason, attempts, left, kind)).toBe(move)
  })
})

describe('the facts handed to the result step', () => {
  it('an ended part carries its reason and that nobody works on it, and the last line says nothing is running and nothing more will arrive', () => {
    const task = job([part('a', 'done', { unfinished: true, ended: 'timed-out' }), part('b', 'failed', { result: 'Failed: page gone', ended: 'error' }), found('c')])
    const card = readCard(continuationPrompt(task, 'report'))
    expect(card.parts.map(one => [one.who, one.state])).toEqual([['mate a', 'ended:timed-out'], ['mate b', 'ended:error'], ['mate c', 'done']])
    expect(card.fact).toBe('No part is running; nothing more will arrive. Promise no later result; a part that ended without a result gets a row saying so plainly.')
    expect(card.fact).toBe(runningFact(task))
    const states = continuationPrompt(task, 'report').split('\n').filter(line => line.startsWith('- ')).map(line => line.slice(line.indexOf(' [') + 2, line.lastIndexOf(']')))
    expect(states[0]).toMatch(NOBODY)
    expect(states[1]).toMatch(NOBODY)
    expect(states[2]).toBe('done')
  })

  it('a part at work is named in the last line as still running, and only then is a later result promised', () => {
    const task = job([part('a', 'working', { topic: 'Ulleung' }), found('b')])
    const card = readCard(continuationPrompt(task, 'report'))
    expect(card.parts.map(one => one.state)).toEqual(['working', 'done'])
    expect(card.fact).toBe('Still running: mate a (Ulleung). Each gets its row and one plain sentence that it is coming; its result is posted in this thread when it ends.')
    expect(continuationPrompt(task, 'report')).not.toContain('nothing more will arrive')
    expect(continuationPrompt(job([part('a', 'done', { unfinished: true })]), 'report')).not.toMatch(/Still running|is coming/)
  })

  it('a part waiting on the person is never counted as running, and with nothing at work no result is promised', () => {
    const task = job([part('a', 'waiting', { topic: 'Ulleung', result: 'Which date?' }), found('b')])
    const fact = runningFact(task)
    expect(fact).not.toMatch(/Still running|is coming|is posted/)
    expect(fact).toMatch(/^No part is running; nothing more will arrive by itself\./)
    expect(fact).toContain("Not running, waiting on the person's answer: mate a (Ulleung).")
    expect(readCard(continuationPrompt(task, 'report')).fact).toBe(fact)
  })

  it('with one part at work and one waiting on the person, only the one at work is promised', () => {
    const fact = runningFact(job([part('a', 'working', { topic: 'Ulleung' }), part('b', 'waiting', { topic: 'Jeju', result: 'Which hotel?' }), found('c')]))
    expect(fact).toMatch(/^Still running: mate a \(Ulleung\)\./)
    expect(fact.slice(0, fact.indexOf('Not running'))).not.toContain('Jeju')
    expect(fact).toContain("waiting on the person's answer: mate b (Jeju).")
  })

  it.each([
    ['named empty attempts', { role: '다온', misses: ['no-result', 'no-result'], ended: 'no-result', state: 'failed' }, [['다온', 'no-result'], ['다온', 'no-result'], ['다온', 'no-result']]],
    ['named error after empty', { role: '다온', misses: ['no-result'], ended: 'error', state: 'failed' }, [['다온', 'no-result'], ['다온', 'error']]],
    ['helper after two misses', { role: UNNAMED, botId: undefined, givenOver: '다온', misses: ['no-result', 'error'], handBack: { items: [], status: 'nothing' }, state: 'done' }, [['다온', 'no-result'], ['다온', 'error'], ['helper', 'no-result']]],
    ['helper alone', { role: UNNAMED, botId: undefined, handBack: { items: [], status: 'nothing' }, state: 'done' }, [['helper', 'no-result']]],
    ['stopped after a miss', { role: '다온', misses: ['stalled'], ended: 'stopped', state: 'failed' }, [['다온', 'stalled'], ['다온', 'stopped']]],
  ] as const)('hands the recorded ledger one to one for %s', (_label, shape, expected) => {
    const member = part('a', 'done', shape as unknown as Partial<TeamMember>)
    const sibling = found('b', { role: '서연' })
    expect(attemptLedger(member).map(one => [one.who, one.outcome])).toEqual(expected)
    expect(partAttribution(member).actors).toEqual([...new Set(expected.map(one => one[0]))])
    const card = readCard(continuationPrompt(job([member, sibling]), 'report'))
    expect(continuationPrompt(job([member, sibling]), 'report')).toContain('Credit each attempt to its actor in the opening and table')
    expect(jobFacts([job([member, sibling])], 'lead', NOW)).toContain(partFacts(member))
    if (member.misses?.length || member.givenOver || member.role === UNNAMED) expect(card.parts[0]?.attempts?.map(one => [one.who === 'unnamed bot' ? 'helper' : one.who, one.outcome])).toEqual(expected)
    else expect(card.parts[0]).toMatchObject({ who: '다온', state: `ended:${expected.at(-1)![1]}` })
    expect(card.parts[1]).toMatchObject({ who: '서연', state: 'done' })
  })

  it('keeps the recorded handoff reason without inventing a prior attempt', () => {
    const blocked = part('c', 'done', { unfinished: true, ended: 'error', attempts: 3, misses: ['never-started', 'stalled'], givenOver: 'mate c', role: UNNAMED, then: { botId: 'bot-d', who: 'mate d', brief: 'write the notice' } })
    expect(partFacts(blocked)).toBe('; attempts: 1. mate c: never-started; 2. mate c: stalled; 3. unnamed bot: error')
    expect(unstartedThen(blocked)).toContain('not started because the part before it ended without a result: it hit an error')
  })

  it('attributes a stopped live attempt to its current holder', () => {
    const member = part('c', 'working', { role: UNNAMED, botId: undefined, givenOver: '민서', misses: ['stalled'] })
    const task = job([member], { state: 'stopped', endReason: 'stopped' })
    expect(partAttribution(member, task.endReason).attempts).toEqual([{ who: '민서', outcome: 'stalled' }, { who: UNNAMED, outcome: 'stopped' }])
    expect(jobFacts([task], task.botId, NOW)).toContain('1. 민서: stalled; 2. unnamed bot: stopped')
    expect(partAttribution(found('d'), task.endReason).attempts).toEqual([{ who: 'mate d', outcome: 'result' }])
  })

  it('no fact text holds Hangul, and the instruction promises a later result nowhere by itself', () => {
    const prompt = continuationPrompt(job([part('a', 'done', { unfinished: true })], { goal: 'Ferry times' }), 'report')
    expect(prompt.replace(/Ferry times[^\n]*/g, '')).not.toMatch(/[가-힣]/)
    expect(prompt.split('\n')[0]).not.toMatch(/coming|running/)
  })
})

describe('the lead\'s own context lists this chat\'s jobs from the ledger', () => {
  it('a running job is listed with each part\'s state; with none running that is said as a fact beside the last ended jobs and how each part ended', () => {
    const live = job([part('a', 'working'), part('b', 'done', { unfinished: true, ended: 'timed-out' })])
    expect(jobFacts([live], 'lead', NOW)).toBe([
      'Work handed out in this chat, from live state:',
      '- "Ferry times to the three islands, one per mate" [still running]: mate a [still working]; mate b [ended without a result: it ran out of time; nobody is working on it]',
    ].join('\n'))
    const ended = job([found('a', { state: 'released' }), part('b', 'released', { unfinished: true })], { state: 'done' })
    expect(jobFacts([ended], 'lead', NOW)).toBe([
      'Work handed out in this chat, from live state:',
      'Nothing handed out is running now.',
      '- "Ferry times to the three islands, one per mate" [finished, its result is already in this chat; nobody is working on it]: mate a [done]; mate b [ended without a result: it finished empty-handed; nobody is working on it]',
    ].join('\n'))
  })

  it('another chat\'s jobs, jobs without parts and jobs that ended over a day ago are left out, and at most three ended ones are listed', () => {
    const none = ['Work handed out in this chat, from live state:', 'Nothing handed out is running now.'].join('\n')
    expect(jobFacts([], 'lead', NOW)).toBe(none)
    expect(jobFacts([job([found('a')], { botId: 'other' }), job([], { state: 'done' })], 'lead', NOW)).toBe(none)
    expect(jobFacts([job([found('a')], { state: 'done', updatedAt: '2026-12-09T01:00:00.000Z' })], 'lead', NOW)).toBe(none)
    const many = Array.from({ length: 5 }, (_, i) => job([found('a')], { id: `t-${i}`, state: 'done', updatedAt: `2026-12-11T01:2${i}:00.000Z` }))
    expect(jobFacts(many, 'lead', NOW).split('\n').filter(line => line.startsWith('- '))).toHaveLength(3)
  })

  it.each(['stopped', 'failed', 'done', 'running'] as const)('shows the recorded %s outcome from the stored parts', state => {
    const member = state === 'done' ? found('a', { state: 'released', told: true }) : part('a', state === 'running' ? 'working' : 'failed', state === 'stopped' ? { ended: 'stopped' } : { ended: 'error' })
    const task = job([member], { state, goal: 'Compare rail routes to the museum', team: { ...job([]).team!, members: [member], ask: 'Compare rail routes to the museum' } })
    const facts = jobFacts([task], 'lead', NOW)
    expect(facts).toContain('Compare rail routes to the museum')
    if (state === 'stopped') {
      expect(facts).toContain('stopped without a result delivered')
      expect(facts).toContain('mate a [stopped; no result delivered]')
      expect(facts).not.toContain('its result is already in this chat')
    } else if (state === 'failed') expect(facts).toContain('ended without its result')
    else if (state === 'done') expect(facts).toContain('finished, its result is already in this chat')
    else expect(facts).toContain('still running')
  })

  it('keeps a delivered part visible when the rest of its job was stopped', () => {
    const task = job([found('a', { told: true }), part('b', 'failed', { ended: 'stopped' })], { state: 'stopped' })
    const facts = jobFacts([task], 'lead', NOW)
    expect(facts).toContain('mate a [done]')
    expect(facts).toContain('mate b [stopped; no result delivered]')
    expect(facts).not.toContain('stopped without a result delivered')
  })
})

describe('tasks stored before the ledger still load and read as their closest state', () => {
  const stored = async (name: string): Promise<DelegatedTask[]> => {
    const root = await tmpVaultRoot('engram-ledger'), paths = { cache: join(root, '.engram') } as unknown as VaultPaths
    await mkdir(paths.cache, { recursive: true })
    await copyFile(fileURLToPath(new URL(`fixtures/${name}`, import.meta.url)), join(paths.cache, 'tasks.json'))
    return listTasks(paths)
  }

  it('the job whose parts ended without a result reads as delivered, with both parts ended and nobody working', async () => {
    const tasks = await stored('tasks-eo63-aside.json')
    expect(tasks.map(jobState)).toEqual(['delivered', 'delivered'])
    const [handed] = tasks
    expect(jobParts(handed!).map(m => [m.told, m.ended, partFate(m)])).toEqual([[undefined, undefined, { as: 'ended', reason: 'no-result' }], [undefined, undefined, { as: 'ended', reason: 'no-result' }]])
    const facts = jobFacts(tasks, handed!.botId, new Date(Date.parse(handed!.updatedAt) + 150_000))
    expect(facts).toContain('Nothing handed out is running now.')
    expect(facts.match(/ended without a result: it finished empty-handed; nobody is working on it/g)).toHaveLength(2)
  })

  it('the job that was told at the due and again at the end reads as delivered, its parts that handed back no item read as nothing found, and no part is claimed told from the older flags', async () => {
    const tasks = await stored('tasks-eo63-a2a.json')
    expect(tasks.map(jobState)).toEqual(['delivered', 'delivered'])
    expect(jobParts(tasks[0]!).map(m => partFate(m).as)).toEqual(['nothing', 'nothing'])
    expect([tasks[0]!.team!.lateTold, tasks[0]!.team!.lateDone, jobParts(tasks[0]!).some(m => m.told)]).toEqual([undefined, undefined, false])
  })

  it('such a job found open at launch owes its closing result, with the parts that never ran said as never started', async () => {
    const [handed] = await stored('tasks-eo63-aside.json')
    const open: DelegatedTask = { ...handed!, state: 'running', team: { ...handed!.team!, members: handed!.team!.members.map(m => { const open: TeamMember = { ...m, state: 'hired' }; delete open.unfinished; delete open.finishedAt; return open }) }, record: { done: [], resumes: 2 } }
    expect(restartJob(open, new Date(Date.parse(handed!.updatedAt) + 60_000))).toBe('report')
    expect(jobState(open)).toBe('reporting')
    expect(resultOwed(open)).toBe(true)
    expect(jobParts(open).map(partFate)).toEqual([{ as: 'ended', reason: 'never-started' }, { as: 'ended', reason: 'never-started' }])
  })
})

describe('a part put back to work', () => {
  const ENDED_PARTS: Record<string, Partial<TeamMember>> = {
    'told it found something': { state: 'done', result: 'Ferry leaves at 9', sources: ['https://ferry.example/times'], handBack: { items: [{ text: 'Ferry leaves at 9', sources: ['https://ferry.example/times'] }], status: 'done' }, finishedAt: AT, told: true },
    'told it had no answer': { state: 'failed', ended: 'no-result', result: 'Failed: no answer', finishedAt: AT, told: true },
    'told it ran out of time': { state: 'done', unfinished: true, ended: 'timed-out', finishedAt: AT, told: true },
    'told it was turned down': { state: 'done', result: 'Ferry leaves at 9', review: { ok: false, note: 'wrong pier' }, files: ['times.md'], cards: [{ name: 'times.md', href: 'file://times.md' }], finishedAt: AT, told: true },
  }
  for (const [name, ending] of Object.entries(ENDED_PARTS)) it(`${name}: it reads as running with no mark of its old ending, and what it brings next is owed a card`, () => {
    const m = part('a', 'working', ending)
    const task = job([m, found('b', { told: true })])
    expect(resultOwed(task)).toBe(false)
    backToWork(task, m, 'working')
    expect(m).toEqual(part('a', 'working'))
    expect(partFate(m)).toEqual({ as: 'running' })
    Object.assign(m, { state: 'done', result: 'Ferry leaves at 10', finishedAt: AT })
    expect(resultOwed(task)).toBe(true)
    expect(cardParts(task).map(one => one.id)).toEqual(['a'])
  })
})

describe('a job whose part goes back to work is open again', () => {
  const friendAsk = (more: Partial<TeamMember> = {}): TeamMember => part('f', 'failed', { friend: 'pal-1', ended: 'no-result', result: 'Failed: no answer', finishedAt: AT, told: true, ...more })
  const WAYS: Record<string, { members: () => TeamMember[]; put: (task: DelegatedTask) => void }> = {
    'a friend ask sent again': { members: () => [found('a', { told: true }), friendAsk()], put: task => reopenFriendPart(task, 'f') },
    'a part sent back to look again': { members: () => [found('a', { told: true }), found('b', { told: true })], put: task => backToWork(task, task.team!.members[1]!, 'hired') },
  }
  for (const [way, { members, put }] of Object.entries(WAYS)) for (const ended of ['done', 'failed', 'stopped'] as const) it(`${way} in a job that had ${ended}: nothing says the job ended while it works, and what it brings is owed one more card`, () => {
    const task = job(members(), { state: ended, finishedAt: AT })
    put(task)
    const back = task.team!.members[1]!
    expect([task.state, task.awaitingEmployees, task.finishedAt]).toEqual(['waiting', true, undefined])
    expect([jobState(task), jobOpen(task), partFate(back)]).toEqual(['running', true, { as: 'running' }])
    expect(jobFacts([task], 'lead', new Date(AT))).not.toContain('nobody is working')
    Object.assign(back, { state: 'done', result: 'Last boat 18:40', finishedAt: AT })
    expect(resultOwed(task)).toBe(true)
    expect(cardParts(task).map(one => one.id)).toEqual([back.id])
  })

  it('a part put back to work in a job still open leaves the job as it was', () => {
    const task = job([found('a', { told: true }), found('b', { told: true })], { state: 'running' })
    backToWork(task, task.team!.members[1]!, 'hired')
    expect([task.state, task.awaitingEmployees]).toEqual(['running', undefined])
  })

  it('a friend ask sent again after its job was delivered owes only itself once its answer lands', () => {
    const task = job([found('a'), friendAsk({ told: undefined })], { state: 'done', finishedAt: AT })
    reopenFriendPart(task, 'f')
    expect(friendLanded(task, 'f', { answer: 'Open till nine' }, AT)).toBe('late')
    expect(cardParts(task).map(one => one.id)).toEqual(['f'])
  })
})

describe('every state says plainly whether anyone is still on it', () => {
  const parts = [
    part('a', 'working'),
    part('b', 'waiting', { result: 'Which pier?' }),
    found('c'),
    found('d', { state: 'released', handBack: { items: [{ text: 'Last boat 18:40', sources: ['https://ferry.example/d'] }], status: 'partial' } }),
    part('e', 'done', { handBack: { items: [], status: 'nothing' } }),
    part('f', 'released', { unfinished: true }),
    part('g', 'failed', { ended: 'stopped' }),
  ]

  it('each part is still working, waiting on the person, done, or ended with part of the ask, nothing or no result and nobody on it, the same in the lead\'s job lines and the result card', () => {
    expect(parts.map(fateTag)).toEqual([
      'still working',
      'waiting on the person',
      'done',
      'ended with part of what was asked; nobody is working on it',
      'found nothing; nobody is working on it',
      'ended without a result: it finished empty-handed; nobody is working on it',
      'ended without a result: it was stopped; nobody is working on it',
    ])
    const task = job(parts, { state: 'done' }), facts = jobFacts([task], 'lead', NOW), card = continuationPrompt(task, 'report')
    for (const m of parts.slice(1)) {
      expect(facts).toContain(`${partActor(m)} [${fateTag(m)}]`)
      expect(card).toContain(`- ${partActor(m)} [${fateTag(m)}]`)
    }
    expect(`${facts}\n${card}`).not.toMatch(/\[(?:working|asking|partial|nothing|found|delivered|released)[\],]/)
  })

  it('a job that is over says nobody is on it whatever way it ended, and only a job with a part at work says it is running', () => {
    const over = { done: 'finished, its result is already in this chat', failed: 'ended without its result', stopped: 'stopped without a result delivered' } as const
    for (const [state, words] of Object.entries(over)) {
      const member = state === 'stopped' ? part('a', 'failed', { ended: 'stopped' }) : found('a', { state: 'released' })
      const line = jobFacts([job([member], { state: state as DelegatedTask['state'] })], 'lead', NOW).split('\n').at(-1)!
      expect(line).toContain(`[${words}; nobody is working on it]: mate a [${state === 'stopped' ? 'stopped; no result delivered' : 'done'}]`)
    }
    expect(jobFacts([job([part('a', 'working')])], 'lead', NOW)).toContain('[still running]: mate a [still working]')
    expect(jobFacts([job([found('a')])], 'lead', NOW)).toContain('[every part has ended; its one result is being written]')
  })
})

it.each([
  ['running', 'still running', 'still working'],
  ['waiting', 'every part has ended; its one result is being written', 'done'],
  ['done', 'finished, its result is already in this chat', 'done'],
  ['failed', 'ended without its result', 'done'],
  ['stopped', 'stopped without a result delivered', 'stopped; no result delivered'],
] as const)('describes recorded %s work without a pending promise after delivery', (state, status, partStatus) => {
  const member = state === 'running' ? part('a', 'working') : state === 'stopped' ? part('a', 'failed', { ended: 'stopped' }) : found('a', { state: 'released', told: state === 'done' ? true : undefined })
  const task = job([member], { state, result: state === 'done' ? 'The bridge opens at dawn.' : undefined })
  const context = jobFacts([task], 'lead', NOW)
  expect(context).toContain(status)
  expect(context).toContain(`mate a [${partStatus}]`)
  expect(context.includes('delivered answer:')).toBe(state === 'done')
  if (state === 'done' || state === 'stopped' || state === 'failed') expect(context).not.toContain('still running')
  if (state === 'stopped') expect(context).not.toContain('The bridge opens at dawn.')
})

it('takes retry history from the saved part when explaining finished work', () => {
  const member = found('a', { state: 'released', told: true, attempts: 2, misses: ['never-started'] })
  const task = job([member], { state: 'done', result: 'The dock office opens at six.' })
  const context = jobFacts([task], 'lead', NOW)
  expect(context).toContain('attempts: 1. mate a: never-started; 2. mate a: result')
  expect(context).toContain('delivered answer: "The dock office opens at six."')
  expect(context).not.toContain('still running')
})
