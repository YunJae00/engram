import { expect, test } from 'vitest'
import type { AgentTool } from '../src/agent-loop.js'
import { BUILD } from '../src/prompt.js'
import { handOverFirst } from '../src/team-tools.js'

const stub = (name: string, out: (args: Record<string, unknown>) => unknown): AgentTool & { calls: number } => {
  const tool = { name, description: name, argsSchema: {}, calls: 0, run: async (args: Record<string, unknown>) => { tool.calls++; return typeof out(args) === 'string' ? out(args) as string : JSON.stringify(out(args)) } }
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

test('with no teammate added, nothing is refused, and tools that return host facts are passed through untouched', async () => {
  const one = turn()
  expect(await one.run(one.search)).toBe('rows')
  expect(await one.run(one.build)).toBe('Passed on.')
  const hold = handOverFirst()
  const other = { ...stub('schedule', () => 'listed'), facts: true as const }
  expect(hold(other)).toBe(other)
})

test('every tool that does the ask itself is held once, whatever it is called, so working a sum or reading a file is not done in place of the added teammate', async () => {
  for (const name of ['work_calculate', 'file_read', 'search_chats', 'a_tool_added_later']) {
    const one = turn()
    const raw = stub(name, () => 'worked')
    const held = one.hold(raw)
    await one.run(one.team, { add: [{ name: 'Birch', role: 'arithmetic' }] })
    expect(await one.run(held, {})).toMatch(/"refused"/)
    expect(raw.calls).toBe(0)
    await one.run(one.assign, { parts: [{ who: 'Birch', brief: 'seconds in a leap year' }] })
    expect(await one.run(held, {})).toBe('worked')
  }
  const maker = turn()
  const handOff = { ...stub(BUILD, () => 'Passed on.'), facts: true as const }
  await maker.run(maker.team, { add: [{ name: 'Birch', role: 'arithmetic' }] })
  expect(await maker.run(maker.hold(handOff), { what: 'a sum table' })).toMatch(/"refused"/)
  expect(handOff.calls).toBe(0)
  const one = turn()
  const ask = { ...stub('ask_person', () => 'asked'), facts: true as const }
  await one.run(one.team, { add: [{ name: 'Birch', role: 'arithmetic' }] })
  expect(await one.run(one.hold(ask), {})).toBe('asked')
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
