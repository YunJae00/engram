import { expect, it, vi } from 'vitest'
import { runAgentLoop } from '../src/agent-loop.js'
import { runBot } from '../src/agent-session.js'
import { ALREADY_READ } from '../src/bot-navigation-tools.js'
import { botTools } from '../src/bot-tools.js'
import { MockEngine } from '../src/engine/mock.js'
import type { EngineCwd, ToolSessionJob } from '../src/engine/types.js'
import type { WebPage } from '../src/web-types.js'
import type { VaultPaths } from '../src/vault.js'

const url = 'https://example.test/report'
const context = { task: 'Check the saved report' }
const paths = {} as VaultPaths
const workdir = 'C:/tmp' as EngineCwd
const report: WebPage = { url, title: 'Report', text: 'Saved report: North 500, South 300; total 800.' }
const searchTemplate = async () => 'https://example.test/search?q={q}'
const openTool = (page: Partial<WebPage> = {}, guided = false) => botTools({
  paths, retrieve: async () => [], guided, searchTemplate,
  courier: { fetchPage: async () => ({ ...report, ...page }) },
}).find(tool => tool.name === 'open_page')!

it.each([
  ['readable', {}, {}, true],
  ['invalid URL', { url: 'not-an-address' }, {}, false],
  ['invalid HTTPS URL', { url: 'https://' }, {}, false],
  ['results guidance', { url: 'https://example.test/search?q=report' }, {}, false],
  ['redirected results', {}, { url: 'https://example.test/search?q=report' }, false],
  ['empty content', {}, { text: '  ' }, false],
  ['login wall', {}, { wall: 'login' }, false],
  ['captcha', {}, { wall: 'captcha' }, false],
  ['validation fault', {}, { faults: ['Report not saved'] }, false],
  ['incomplete frame', {}, { faults: ['A frame could not be read. This extract is incomplete; reobserve before claiming all requested fields were checked.'] }, false],
  ['filtered extract', { find: 'North' }, {}, false],
] as [string, Record<string, unknown>, Partial<WebPage>, boolean][])('issues a host receipt only for an actual page report (%s)', async (_name, args, page, qualifies) => {
  const open = openTool(page)
  const input = { url, observedAfterAction: true, ...args }
  const outcome = await open.runRich!(input, context)
  expect(outcome.observedAfterAction === true).toBe(qualifies)
  const observed = vi.fn()
  expect(await open.run(input, { ...context, onObservedAfterAction: observed })).toBe(qualifies ? `${ALREADY_READ}\n\n${outcome.text}` : outcome.text)
  expect(observed).toHaveBeenCalledTimes(qualifies ? 1 : 0)
})

it('does not certify navigation guidance or a repeated empty page as readback', async () => {
  const open = openTool({ text: '' }, true)
  const first = await open.runRich!({ url }, context)
  const repeated = await open.runRich!({ url }, context)
  expect(first.text).toContain('mostly links')
  expect(repeated.text).toContain('a list of links')
  expect(first.observedAfterAction).toBeUndefined()
  expect(repeated.observedAfterAction).toBeUndefined()
})

it('reads a short inventory detail without links as content', async () => {
  const open = openTool({ title: 'Stock', text: 'A4 paper: 14 boxes.', links: [] }, true)
  const outcome = await open.runRich!({ url }, context)
  expect(outcome.text).toContain('A4 paper: 14 boxes.')
  expect(outcome.text).not.toContain('mostly links')
  expect(outcome.observedAfterAction).toBe(true)
})

it('does not certify the note after a host fails twice, and lets it be tried again after another route', async () => {
  vi.useFakeTimers()
  try {
    const fetchPage = vi.fn(async () => { throw new Error('timed out') })
    const open = botTools({ paths, retrieve: async () => [], courier: { fetchPage } }).find(tool => tool.name === 'open_page')!
    const failed = expect(open.runRich!({ url }, context)).rejects.toThrow('timed out')
    await vi.runAllTimersAsync()
    await failed
    const outcome = await open.runRich!({ url, observedAfterAction: true }, context)
    expect(outcome.text).toContain('did not answer twice')
    expect(outcome.observedAfterAction).toBeUndefined()
    expect(fetchPage).toHaveBeenCalledTimes(2)
    const observed = vi.fn()
    const again = expect(open.run({ url }, { ...context, onObservedAfterAction: observed })).rejects.toThrow('another route')
    await vi.runAllTimersAsync()
    await again
    expect(observed).not.toHaveBeenCalled()
    expect(fetchPage).toHaveBeenCalledTimes(4)
  } finally { vi.useRealTimers() }
})

it.each([false, true])('preserves actual open_page receipts in the loop (session=%s)', async session => {
  const open = openTool()
  const moves = [
    { tool: 'open_page', args: { url } },
    { tool: 'open_page', args: { url: 'invalid', observedAfterAction: true } },
  ]
  let index = 0
  const engine = new MockEngine({ 'BOT-STEP': () => JSON.stringify(moves[index++] ?? { tool: 'answer', args: { text: 'Checked the report' } }) })
  if (session) Object.assign(engine, { runTools: async (job: ToolSessionJob) => {
    for (const move of moves) await job.tools.find(tool => tool.name === 'open_page')!.run(move.args)
    await job.tools.find(tool => tool.name === 'collect_results')!.run({ status: 'blocked', summary: 'Invalid address', evidenceStep: 2 })
    return { answer: 'Checked the report' }
  } })
  const result = await runBot({ engine, workdir, tools: [open] }, context.task, { guided: false })
  expect(result.steps.filter(step => step.tool === 'open_page').map(step => step.observedAfterAction)).toEqual([true, undefined])
})

it.each([false, true])('preserves host receipts from automatic reads and clears them on failure (fails=%s)', async fails => {
  const open = openTool()
  const tools = [
    { name: 'search_web', effect: 'read' as const, description: 'Search', argsSchema: {}, run: async () => `Read the report: call open_page with {"url":"${url}"}` },
    fails ? { ...open, run: async (...args: Parameters<typeof open.run>) => { await open.run(...args); throw new Error('read interrupted') } } : open,
  ]
  let calls = 0
  const engine = new MockEngine({ 'BOT-STEP': () => JSON.stringify(calls++ === 0
    ? { tool: 'search_web', args: { query: 'report' } }
    : { tool: 'answer', args: { text: 'Checked the report' } }) })
  const result = await runAgentLoop({ engine, workdir, tools }, context.task, { guided: false })
  expect(result.steps.map(step => step.tool)).toEqual(['search_web', 'open_page'])
  expect(result.steps[1]!.observedAfterAction === true).toBe(!fails)
  if (fails) expect(result.steps[1]!.observation).toContain('that did not work: read interrupted')
})

it('says first that an address answered with an error, and does not count it as a reading', async () => {
  const open = openTool({ status: 404, text: 'Sorry, we could not find that page.' })
  const outcome = await open.runRich!({ url }, context)
  expect(outcome.text.split('\n')[0]).toContain('answered 404 (no such page)')
  expect(outcome.text).toContain('rather than guessing another address')
  expect(outcome.observedAfterAction).toBeUndefined()
})

it('shows each search result with the words beside it and leaves the choice to the reader', async () => {
  const results: WebPage = {
    url: 'https://example.test/search?q=report', title: 'Search', text: 'Weekly report North and South totals for the region. Unrelated advert text.',
    links: [{ text: 'Weekly report', url: 'https://reports.example/weekly' }, { text: 'Monthly report archive', url: 'https://archive.example/monthly' }],
  }
  const search = botTools({ paths, retrieve: async () => [], searchTemplate, courier: { fetchPage: async () => results } }).find(tool => tool.name === 'search_web')!
  const text = await search.run({ query: 'report' }, context)
  expect(text).not.toContain('call open_page with')
  expect(text).toContain('- Weekly report — https://reports.example/weekly — North and South totals for the region.')
  expect(text).toContain("Answer from them when they hold the fact and cite that result's address")
})

it('a short page whose text holds a fact and one link shows both, so the link can be followed', async () => {
  const open = openTool({ title: '전주 한옥마을', text: '한옥마을 개방 시간은 오전 9시. 근처: 경기전', links: [{ text: '경기전', url: 'https://example.test/gyeonggijeon' }] }, true)
  const outcome = await open.runRich!({ url }, context)
  expect(outcome.text.startsWith('page "')).toBe(true)
  expect(outcome.text).toContain('한옥마을 개방 시간은 오전 9시')
  expect(outcome.text).toContain('경기전 — https://example.test/gyeonggijeon')
  expect(outcome.observedAfterAction).toBeUndefined()
})
