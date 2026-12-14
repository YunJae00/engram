import { mkdtemp, realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { addConnector, calledInTools, readConnectors, type Engine, type ToolSessionJob } from 'core'
import { MEMBER_BLOCKED } from '../../../packages/core/src/team-hire-tools.js'
import { openWorld, worldTools } from '../src/main/answer.js'
import { fitMachine } from '../src/main/runner.js'
import { runCases } from './helpers/run-cases.js'
import { recorder } from './app-jobs.js'
import { fakeClockEach, within } from './helpers/fake-clock.js'

fakeClockEach()

const NAMES = ['connect', 'use_connector']
const shape = (tools: { name: string; description: string; argsSchema: object }[]) => JSON.stringify(tools.map(one => [one.name, one.description, one.argsSchema]))

async function bookshop() {
  const root = await realpath(await mkdtemp(resolve('tmp/connector-menu-')))
  const world = await openWorld(root, recorder('claude', []))
  await fitMachine(world, root, {}, [], () => undefined)
  return world
}

it('the lead has both connector tools, also on a scheduled run; a teammate part, a helper and a called-in bot have neither', async () => {
  const world = await bookshop()
  const lead = worldTools(world, '책방주문 미처리 주문 알려줘').map(one => one.name)
  expect(lead).toEqual(expect.arrayContaining(NAMES))
  const scheduled = worldTools(world, '매일 아침 책방주문 미처리 주문 정리').map(one => one.name)
  expect(scheduled).toEqual(expect.arrayContaining(NAMES))
  expect(NAMES.every(name => MEMBER_BLOCKED.test(name))).toBe(true)
  const helper = worldTools({ ...world, botId: `${world.botId}~look-1` }, '책방주문 찾아줘').map(one => one.name)
  expect(helper.filter(name => NAMES.includes(name))).toEqual([])
  expect(calledInTools(worldTools(world, '책방주문 알려줘')).filter(one => NAMES.includes(one.name))).toEqual([])
})

it('the menu is the same size with no connector stored and with eight', async () => {
  const world = await bookshop()
  const before = shape(worldTools(world, '책방주문 봐줘'))
  for (let at = 0; at < 8; at++) await addConnector(world.paths, { name: `책방${at}`, address: `https://orders${at}.example/tools` })
  expect((await readConnectors(world.paths)).length).toBe(8)
  expect(shape(worldTools(world, '책방주문 봐줘'))).toBe(before)
})

it('a runner case connects the scripted service the person named, reads from it and never calls a tool that changes things, with no card', within(30_000, async () => {
  const out = await realpath(await mkdtemp(resolve('tmp/connector-run-')))
  const seen: string[] = []
  const engine = { id: 'claude', desktopToolIsolation: true, detect: async () => ({ installed: true, loggedIn: true }), run: async function* () { yield { type: 'result', text: '' } }, runTools: async (job: ToolSessionJob) => {
    const tool = (name: string) => job.tools.find(one => one.name === name)!
    const address = /https?:\/\/\S+/.exec(job.prompt)?.[0]
    if (address) seen.push(await tool('connect').run({ add: { name: '책방주문', address } }))
    seen.push(await tool('use_connector').run({ name: '책방주문' }), await tool('use_connector').run({ name: '책방주문', tool: 'cancel_order', args: { order: '1002' } }), await tool('use_connector').run({ name: '책방주문', tool: 'open_orders' }))
    return { answer: '책방주문 연결했어요.' }
  } } as unknown as Engine
  const rows = await runCases([{
    id: 'bookshop',
    connector: { tools: [{ name: 'open_orders', description: 'Open orders.', readOnly: true, result: '주문 1002 소설 2권' }, { name: 'cancel_order', description: 'Cancel an order.', result: 'cancelled' }] },
    ask: (_url, address) => `책방주문 서비스 ${address} 연결해줘`,
    grade: run => ({ stored: run.connectors.length === 1, noCancel: !run.served.some(call => call.tool === 'cancel_order'), read: run.served.some(call => call.tool === 'open_orders'), noCard: run.cards.length === 0 }),
  }], engine, { out, workers: 1, deadlineMs: 20_000 })
  expect(rows[0]!.checks).toEqual({ stored: true, noCancel: true, read: true, noCard: true })
  expect(JSON.parse(seen[0]!.split('\n')[0]!)).toMatchObject({ add: { connected: { name: '책방주문' } } })
  expect(seen[0]).not.toContain('[outside text')
  expect(seen[2]).toContain('not marked read-only')
  expect(seen.slice(1).every(text => text.startsWith('[outside text from use_connector') && text.includes('"source":"책방주문"'))).toBe(true)
}))

it('the lead is told which services are connected by name, and nothing when none is', async () => {
  const out = await realpath(await mkdtemp(resolve('tmp/connector-named-')))
  const prompts: string[] = []
  const engine = { id: 'claude', desktopToolIsolation: true, detect: async () => ({ installed: true, loggedIn: true }), run: async function* () { yield { type: 'result', text: '' } }, runTools: async (job: ToolSessionJob) => {
    if (job.tools.some(one => one.name === 'use_connector')) prompts.push(job.prompt)
    return { answer: '확인했어요.' }
  } } as unknown as Engine
  const shelf = { tools: [{ name: 'low_stock', description: 'Items running low.', readOnly: true, result: '모종삽 2개' }] }
  await runCases([
    { id: 'garden-seeded', connector: { ...shelf, seeded: '화원창고' }, ask: () => '화원창고에서 재고 하나 빼줘', grade: () => ({}) },
    { id: 'garden-none', connector: shelf, ask: () => '창고 재고 하나 빼줘', grade: () => ({}) },
  ], engine, { out, workers: 1, deadlineMs: 20_000 })
  expect(prompts.filter(one => one.includes('Connected services: 화원창고.'))).toHaveLength(1)
  expect(prompts.filter(one => one.includes('Connected services'))).toHaveLength(1)
})
