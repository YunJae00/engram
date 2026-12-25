import { expect, test } from 'vitest'
import type { AgentTool } from '../src/agent-loop.js'
import { BUILD } from '../src/prompt.js'
import { readFileSync } from 'node:fs'
import { HAND_OFFS, whatStarted, startedLines, handOverFirst } from '../src/team-tools.js'

const stub = (name: string, out: (args: Record<string, unknown>) => unknown): AgentTool & { calls: number } => {
  const tool = { name, effect: 'read' as const, description: name, argsSchema: {}, calls: 0, run: async (args: Record<string, unknown>) => { tool.calls++; return typeof out(args) === 'string' ? out(args) as string : JSON.stringify(out(args)) } }
  return tool
}

function turn() {
  const hold = handOverFirst()
  const team = stub('team', args => args['rename'] ? { changed: true, changedTeammates: [{ was: 'Pine', name: 'Cedar' }] } : args['remove'] ? { changed: true, removed: args['remove'] } : { changed: true, added: (args['add'] as { name: string }[]).map(one => ({ name: one.name, work: 'none' })) })
  const assign = stub('assign', args => ({ started: (args['parts'] as { who?: string }[]).map(one => one.who ? { who: one.who, part: 'x' } : { part: 'x' }) }))
  const search = stub('search_web', () => 'rows')
  const page = stub('open_page', () => 'page')
  const build = stub(BUILD, () => 'Passed on.')
  const memory = stub('search_memory', () => 'facts')
  const [t, a, s, p, b, m] = [team, assign, search, page, build, memory].map(hold) as AgentTool[]
  const run = (tool: AgentTool, args: Record<string, unknown> = {}) => tool.run(args, { task: '' })
  return { team: t!, assign: a!, search: s!, page: p!, build: b!, memory: m!, run, raw: { search, page, build }, hold }
}

const handOverFirstOwed = (one: ReturnType<typeof turn>): string | undefined => one.hold.owed()

test('after a teammate joins with no work, the first reading call is refused once with the fact, and the next one runs', async () => {
  const one = turn()
  await one.run(one.team, { add: [{ name: 'Pine', role: 'lodging' }] })
  const refused = JSON.parse(await one.run(one.search, { query: 'rooms near the station' })) as { refused: { added: string[] } }
  expect(refused.refused.added).toEqual(['Pine'])
  expect(JSON.stringify(refused)).not.toMatch(/[가-힣]/)
  expect(one.raw.search.calls).toBe(0)
  expect(await one.run(one.search)).toBe('rows')
  expect(await one.run(one.page)).toBe('page')
})

test('the maker hand-off is refused the same way, so a step that just added a teammate is told before it builds', async () => {
  const one = turn()
  await one.run(one.team, { add: [{ name: 'Pine', role: 'lodging' }] })
  expect(await one.run(one.build, { what: 'compare rooms' })).toMatch(/"refused"/)
  expect(one.raw.build.calls).toBe(0)
})

test('once the added teammate has a part, reading and making run with no refusal', async () => {
  const one = turn()
  await one.run(one.team, { add: [{ name: 'Pine', role: 'lodging' }] })
  await one.run(one.assign, { ask: 'rooms', parts: [{ who: 'Pine', brief: 'rooms' }] })
  expect(await one.run(one.search)).toBe('rows')
  expect(await one.run(one.build)).toBe('Passed on.')
})

test('a part for an unnamed helper does not count as the added teammate getting work', async () => {
  const one = turn()
  await one.run(one.team, { add: [{ name: 'Pine', role: 'lodging' }] })
  await one.run(one.assign, { ask: 'rooms', parts: [{ brief: 'rooms' }] })
  expect(await one.run(one.page)).toMatch(/"refused"/)
})

test('a teammate renamed or removed in the same turn is followed by its new name or dropped', async () => {
  const renamed = turn()
  await renamed.run(renamed.team, { add: [{ name: 'Pine', role: 'lodging' }] })
  await renamed.run(renamed.team, { rename: [{ who: 'Pine', name: 'Cedar' }] })
  await renamed.run(renamed.assign, { ask: 'rooms', parts: [{ who: 'Cedar', brief: 'rooms' }] })
  expect(await renamed.run(renamed.search)).toBe('rows')
  const removed = turn()
  await removed.run(removed.team, { add: [{ name: 'Pine', role: 'lodging' }] })
  await removed.run(removed.team, { remove: ['Pine'] })
  expect(await removed.run(removed.search)).toBe('rows')
})

test('with no teammate added, nothing is refused, and tools outside reading and making are passed through untouched', async () => {
  const one = turn()
  expect(await one.run(one.search)).toBe('rows')
  expect(await one.run(one.build)).toBe('Passed on.')
  const hold = handOverFirst()
  const other = stub('search_memory', () => 'facts')
  expect(hold(other)).toBe(other)
})

test('a turn that ends while an added teammate holds no part owes the fact once, and owes nothing once assign gave them a part or they left', async () => {
  const idle = turn()
  expect(handOverFirstOwed(idle)).toBeUndefined()
  await idle.run(idle.team, { add: [{ name: 'Moss', role: 'bus routes' }] })
  const fact = JSON.parse(handOverFirstOwed(idle)!) as { unfinished: { added: string[] } }
  expect(fact.unfinished.added).toEqual(['Moss'])
  expect(handOverFirstOwed(idle)).toBeUndefined()
  const handed = turn()
  await handed.run(handed.team, { add: [{ name: 'Moss', role: 'bus routes' }] })
  await handed.run(handed.assign, { parts: [{ who: 'Moss', brief: 'night bus routes' }] })
  expect(handOverFirstOwed(handed)).toBeUndefined()
  const left = turn()
  await left.run(left.team, { add: [{ name: 'Moss', role: 'bus routes' }] })
  await left.run(left.team, { remove: ['Moss'] })
  expect(handOverFirstOwed(left)).toBeUndefined()
})

test('a job handed to an unnamed helper right after a teammate joined idle is refused with the fact every time until the teammate holds a part or leaves', async () => {
  const one = turn()
  await one.run(one.team, { add: [{ name: 'Fern', role: 'ferry times' }] })
  const refused = JSON.parse(await one.run(one.assign, { ask: 'ferry times', parts: [{ brief: 'morning ferries to the island' }] })) as { refused: { added: string[]; reason: string } }
  expect(refused.refused.added).toEqual(['Fern'])
  expect(refused.refused.reason).toMatch(/who/)
  expect(JSON.stringify(refused)).not.toMatch(/[가-힣]/)
  expect(await one.run(one.assign, { ask: 'ferry times', parts: [{ brief: 'morning ferries to the island' }] })).toMatch(/"refused"/)
  expect(await one.run(one.assign, { ask: 'ferry times', parts: [{ brief: 'harbour parking' }] })).toMatch(/"refused"/)
  await one.run(one.team, { remove: ['Fern'] })
  expect(JSON.parse(await one.run(one.assign, { ask: 'ferry times', parts: [{ brief: 'morning ferries to the island' }] }))).toEqual({ started: [{ part: 'x' }] })
  const named = turn()
  await named.run(named.team, { add: [{ name: 'Fern', role: 'ferry times' }] })
  expect(JSON.parse(await named.run(named.assign, { ask: 'ferry times', parts: [{ who: 'Fern', brief: 'morning ferries' }, { brief: 'evening ferries' }] }))).toEqual({ started: [{ who: 'Fern', part: 'x' }, { part: 'x' }] })
})

const REFUSALS: [string, unknown][] = [
  ['assign', { started: [], refused: [{ who: 'Alder', reason: 'has-part', owner: 'Alder' }] }],
  ['steer', { started: [], refused: [{ reason: 'no-open-job' }] }],
  [BUILD, { started: [], refused: [{ reason: 'no-what' }] }],
  ['ask_teammate', { delivered: false, reason: 'declined' }],
  ['ask_peer', { refused: 'No friend by that name.' }],
  ['ask_peer', { declined: true }],
  ['steer', { changed: false, reason: 'nothing new' }],
  ['assign', 'that did not work: the call broke'],
]
const STARTS: [string, unknown, boolean][] = [
  ['assign', { started: [{ who: 'Alder', part: 'x' }] }, true],
  [BUILD, { started: [{ part: 'x' }] }, true],
  ['ask_teammate', { delivered: true, answers: 'here' }, true],
  ['ask_peer', { asked: 'Rowan', reachable: true }, true],
  ['steer', { started: [], changedInPlace: ['Alder'] }, false],
  ['steer', { told: ['m1'] }, false],
  ['steer', { started: [], takenOff: ['ferries'] }, false],
  ['assign', { started: [], noteLeftFor: ['Alder'] }, false],
  ['assign', { started: [], handsOverWhenDone: [{ from: 'Alder', to: 'Rowan' }] }, false],
]
const said = (out: unknown): string => typeof out === 'string' ? out : JSON.stringify(out)

test('one parse says what a hand-off call did, for every one of the five tools: a refusal started and changed nothing, whatever its shape', () => {
  expect([...HAND_OFFS].sort()).toEqual(['ask_peer', 'ask_teammate', 'assign', BUILD, 'steer'].sort())
  for (const [tool, out] of REFUSALS) expect(whatStarted(said(out)), `${tool} ${said(out)}`).toEqual({ started: false, changed: false })
  for (const [tool, out, started] of STARTS) expect(whatStarted(said(out)), `${tool} ${said(out)}`).toEqual({ started, changed: true })
  expect(startedLines([{ tool: 'search_web', observation: 'rows' }, { tool: 'assign', observation: said(REFUSALS[0]![1]) }, { tool: 'steer', observation: said({ told: ['m1'] }) }, { tool: BUILD, observation: said({ started: [{ part: 'x' }] }) }])).toEqual(['assign: started nothing', 'steer: changed work already handed out', 'build: started work'])
})

test('a turn whose hand-off calls all started nothing is owed one round with that fact, once, and what is written there stands; a turn where one of them took effect, or that called none, is owed nothing', async () => {
  for (const [name, out] of REFUSALS) {
    const hold = handOverFirst(), tool = hold(stub(name, () => out))
    await tool.run({ what: 'x', parts: [] }, { task: '' })
    const owed = hold.owed()
    expect(JSON.parse(owed!), name).toMatchObject({ unfinished: { started: [] } })
    expect(owed).not.toMatch(/[가-힣]/)
    expect([hold.unhanded(), hold.voided(), hold.voided(), hold.owed()], name).toEqual([false, true, false, undefined])
  }
  for (const [name, out] of STARTS) {
    const hold = handOverFirst(), refused = hold(stub(name, () => REFUSALS.find(one => one[0] === name)![1])), tool = hold(stub(name, () => out))
    await refused.run({}, { task: '' })
    await tool.run({}, { task: '' })
    expect([hold.owed(), hold.voided()], `${name} ${said(out)}`).toEqual([undefined, false])
  }
  const part = handOverFirst(false)
  await part(stub('ask_teammate', () => ({ delivered: false, reason: 'declined' }))).run({}, { task: '' })
  expect([part.owed(), part.voided()]).toEqual([undefined, false])
  const quiet = handOverFirst()
  await quiet(stub('search_web', () => 'rows')).run({}, { task: '' })
  expect([quiet.owed(), quiet.voided()]).toEqual([undefined, false])
  const thrown = handOverFirst(), broken = thrown({ ...stub('assign', () => ''), run: async () => { throw new Error('down') } })
  await expect(broken.run({}, { task: '' })).rejects.toThrow('down')
  expect(thrown.owed()).toMatch(/"started":\[\]/)
})

test('no hand-off tool throws a sentence at the model: the code of assign, steer, build, ask_teammate and ask_peer holds no throw', () => {
  const source = (file: string): string => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
  const body = (text: string, start: string): string => { const at = text.indexOf(start); expect(at, start).toBeGreaterThanOrEqual(0); const end = text.indexOf('\nexport ', at + 1); return text.slice(at, end < 0 ? undefined : end) }
  const company = source('company-tools.ts')
  expect(company.slice(company.indexOf('const ASSIGN_MAX'))).not.toMatch(/\bthrow\b/)
  expect(body(source('team-hire-tools.ts'), 'export function askTeammateTool')).not.toMatch(/\bthrow\b/)
  expect(body(source('friend-tools.ts'), 'export function askPeerTool')).not.toMatch(/\bthrow\b/)
})
