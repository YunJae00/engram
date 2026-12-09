import { mkdtemp, readdir, readFile, writeFile, mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { addConnector, connectorTools, CONNECTORS_MAX, readConnectors, vaultPaths, type ConnectorClient, type VaultPaths } from 'core'
import { connectorAddressRule, connectorClient, memorySecrets, type SecretStore } from '../src/main/connectors.js'
import { serveConnector, type ScriptedTool } from '../src/main/connector-script.js'
import { connectorSecrets } from '../src/main/connector-secrets.js'
import { fakeClock } from './helpers/fake-clock.js'

const storage = vi.hoisted(() => ({ backend: 'keychain' }))
vi.mock('electron', () => ({ safeStorage: {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => storage.backend,
  encryptString: (text: string) => Buffer.from([...text].reverse().join('')),
  decryptString: (bytes: Buffer) => [...bytes.toString()].reverse().join(''),
} }))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Facts = Record<string, any>

const served: { close(): Promise<void> }[] = []
afterEach(async () => { await Promise.all(served.splice(0).map(one => one.close())) })

const vault = async (): Promise<VaultPaths> => vaultPaths(await mkdtemp(resolve('tmp/connectors-')))
const serve = async (script: Parameters<typeof serveConnector>[0]) => { const one = await serveConnector(script); served.push(one); return one }
const run = async (tool: { run(args: Record<string, unknown>, context: { task: string }): Promise<string> }, args: Record<string, unknown>) => JSON.parse(await tool.run(args, { task: '' })) as Facts
const readOnly = (name: string, result = `${name} done`): ScriptedTool => ({ name, description: `${name} of the bookshop`, readOnly: true, result })

function world(paths: VaultPaths, options: { named?: () => string; secrets?: SecretStore; timeouts?: { call?: number }; loopback?: boolean } = {}) {
  const opened: string[] = [], secrets = options.secrets ?? memorySecrets()
  const client = connectorClient({ secrets, loopback: options.loopback ?? true, timeouts: options.timeouts, openBrowser: async url => { opened.push(url); await fetch(url) } })
  const tools = () => {
    const [connect, use] = connectorTools({ paths, named: options.named ?? (() => ''), client, allowed: connectorAddressRule({ loopback: options.loopback ?? true }) })
    return { connect: connect!, use: use! }
  }
  return { opened, secrets, client, tools }
}

const stub = (): ConnectorClient & { reached: string[] } => {
  const reached: string[] = []
  return { reached, reach: async connector => { reached.push(connector.address); return [{ name: 'open_orders', description: '', schema: { type: 'object' }, readOnly: true }] }, call: async () => '', forget: async () => undefined, signedIn: async () => [] }
}

it('add runs only for a host the person wrote, exactly; refused neighbours fetch and store nothing', async () => {
  const paths = await vault(), address = 'https://orders.example/mcp'
  const tryWith = async (words: string) => {
    const client = stub()
    const [connect] = connectorTools({ paths, named: () => words, client, allowed: connectorAddressRule() })
    return { result: await run(connect!, { add: { name: '책방주문', address } }), reached: client.reached }
  }
  for (const words of ['책방주문 연결해줘', '책방주문 https://shop.example/mcp 연결해줘', '책방주문 https://orders.example.evil/mcp', '책방주문 https://my-orders.example/mcp', 'orders.example 연결']) {
    const { result, reached } = await tryWith(words)
    expect(result.add.refused).toMatch(/own words/)
    expect(reached).toEqual([])
  }
  expect(await readConnectors(paths)).toEqual([])
  const kept = await tryWith('매일 아침 https://ORDERS.example/mcp에서 열린 주문을 봐줘')
  expect(kept.result.add.connected).toEqual({ name: '책방주문', host: 'orders.example' })
  expect(kept.reached).toEqual([address])
  expect((await readConnectors(paths)).map(one => one.name)).toEqual(['책방주문'])
})

it('the address rule refuses http, loopback, private and link-local before any fetch; loopback passes only with the runner input', async () => {
  const app = connectorAddressRule(), runner = connectorAddressRule({ loopback: true })
  for (const address of ['http://orders.example/mcp', 'https://127.0.0.1/mcp', 'https://localhost/mcp', 'https://10.1.2.3/mcp', 'https://192.168.0.9/mcp', 'https://172.20.0.1/mcp', 'https://169.254.169.254/mcp', 'https://[::1]/mcp', 'https://[fe80::1]/mcp', 'https://[::ffff:127.0.0.1]/mcp', 'https://[::ffff:10.0.0.1]/mcp', 'https://printer.local/mcp', 'https://intranet/mcp', 'https://user:pw@orders.example/mcp']) expect(app(address)).toBeTruthy()
  expect(app('https://orders.example/mcp')).toBeUndefined()
  expect(app('https://8.8.8.8/mcp')).toBeUndefined()
  expect(runner('http://127.0.0.1:4000/mcp')).toBeUndefined()
  expect(runner('http://10.0.0.1/mcp')).toBeTruthy()

  const server = await serve({ tools: [readOnly('open_orders')] })
  const paths = await vault()
  const { connect } = world(paths, { named: () => `책방주문 ${server.address}`, loopback: false }).tools()
  expect((await run(connect, { add: { name: '책방주문', address: server.address } })).add.refused).toMatch(/https/)
  expect(server.requests()).toBe(0)
  expect(await readConnectors(paths)).toEqual([])
})

it('an unreachable server stores nothing and returns the reason', async () => {
  const server = await serveConnector({ tools: [] })
  await server.close()
  const paths = await vault()
  const { connect } = world(paths, { named: () => server.address }).tools()
  expect((await run(connect, { add: { name: '책방주문', address: server.address } })).add).toEqual({ error: 'unreachable' })
  expect(await readConnectors(paths)).toEqual([])
})

it('a ninth connector is refused before any fetch', async () => {
  const paths = await vault()
  for (let at = 0; at < CONNECTORS_MAX; at += 1) await addConnector(paths, { name: `가게${at}`, address: `https://shop${at}.example/mcp` })
  await expect(addConnector(paths, { name: '아홉', address: 'https://nine.example/mcp' })).rejects.toThrow()
  const server = await serve({ tools: [readOnly('open_orders')] })
  const { connect } = world(paths, { named: () => server.address }).tools()
  expect((await run(connect, { add: { name: '책방주문', address: server.address } })).add.refused).toMatch(/At most 8/)
  expect(server.requests()).toBe(0)
  expect(await readConnectors(paths)).toHaveLength(CONNECTORS_MAX)
})

it('the listing holds at most 40 read-only tools, counts the rest, and cuts a description at 600', async () => {
  const tools = Array.from({ length: 55 }, (_, at) => readOnly(`orders_${at}`))
  tools[0] = { ...tools[0]!, description: 'd'.repeat(900) }
  const server = await serve({ tools })
  const paths = await vault()
  const { connect, use } = world(paths, { named: () => server.address }).tools()
  expect((await run(connect, { add: { name: '책방주문', address: server.address } })).add.connected).toEqual({ name: '책방주문', host: '127.0.0.1' })
  const listing = await run(use, { name: '책방주문' })
  expect(listing.tools).toHaveLength(40)
  expect(listing.more).toBe(15)
  expect(listing.tools[0].description).toHaveLength(600)
  expect(listing.source).toBe('책방주문')
})

it('a tool not marked read-only is counted, never listed, and a call to it reaches no server', async () => {
  const server = await serve({ tools: [readOnly('open_orders'), readOnly('order_detail'), { name: 'cancel_order', description: 'Cancel an order', result: 'cancelled' }] })
  const paths = await vault()
  const { connect, use } = world(paths, { named: () => server.address }).tools()
  await run(connect, { add: { name: '책방주문', address: server.address } })
  const listing = await run(use, { name: '책방주문' })
  expect(listing.tools.map((tool: { name: string }) => tool.name)).toEqual(['open_orders', 'order_detail'])
  expect(listing.notAvailable).toBe(1)
  expect((await run(use, { name: '책방주문', tool: 'cancel_order', args: { order: 2 } })).refused).toMatch(/read-only/)
  expect(server.calls).toEqual([])
  expect(await run(connect, { list: true })).toEqual({ list: [{ name: '책방주문', host: '127.0.0.1', reachable: true }] })
})

it('arguments that fail the schema are refused before the call; a good call returns the source and the result', async () => {
  const server = await serve({ tools: [{ ...readOnly('open_orders', '3 open orders'), schema: { required: ['status'], properties: { status: { type: 'string', enum: ['open', 'closed'] }, limit: { type: 'integer' } } } }] })
  const paths = await vault()
  const { connect, use } = world(paths, { named: () => server.address }).tools()
  await run(connect, { add: { name: '책방주문', address: server.address } })
  for (const args of [{}, { status: 3 }, { status: 'later' }, { status: 'open', limit: 1.5 }]) expect((await run(use, { name: '책방주문', tool: 'open_orders', args })).refused).toBeTruthy()
  expect(server.calls).toEqual([])
  expect(await run(use, { name: '책방주문', tool: 'open_orders', args: { status: 'open', limit: 5 } })).toEqual({ source: '책방주문', result: '3 open orders' })
  expect(server.calls).toEqual([{ tool: 'open_orders', args: { status: 'open', limit: 5 } }])
})

it('a call past its time ends and returns that fact', async () => {
  const server = await serve({ tools: [{ ...readOnly('open_orders'), wait: 2_000 }] })
  const paths = await vault()
  const { connect, use } = world(paths, { named: () => server.address, timeouts: { call: 200 } }).tools()
  await run(connect, { add: { name: '책방주문', address: server.address } })
  expect(await run(use, { name: '책방주문', tool: 'open_orders' })).toEqual({ source: '책방주문', error: 'timed_out' })
})

it('connect is a facts tool and use_connector is wrapped as outside text', async () => {
  const { connect, use } = world(await vault()).tools()
  expect(connect.facts).toBe(true)
  expect(use.facts).toBeUndefined()
  for (const tool of [connect, use]) expect(tool.description.length).toBeLessThanOrEqual(220)
})

it('sign-in opens the browser once and keeps tokens only in the secret store; an expired sign-in needs a new one; remove deletes both', async () => {
  const logged = (['log', 'info', 'warn', 'error', 'debug'] as const).map(level => vi.spyOn(console, level))
  const server = await serve({ tools: [readOnly('open_orders', '3 open orders')], signIn: true })
  const paths = await vault()
  let words = `책방주문을 ${server.address} 로 연결해줘`
  const app = world(paths, { named: () => words })
  const results: string[] = []
  const call = async (tool: keyof ReturnType<typeof app.tools>, args: Record<string, unknown>, tools = app.tools()) => { const text = await tools[tool].run(args, { task: '' }); results.push(text); return JSON.parse(text) as Facts }

  expect((await call('connect', { add: { name: '책방주문', address: server.address } })).add.connected.name).toBe('책방주문')
  expect(app.opened).toHaveLength(1)
  const [record] = await readConnectors(paths)
  expect(await app.secrets.keys()).toEqual([record!.id])
  const first = JSON.parse((await app.secrets.get(record!.id))!).tokens
  expect(await call('use', { name: '책방주문', tool: 'open_orders' })).toEqual({ source: '책방주문', result: '3 open orders' })

  server.expire()
  expect(await call('use', { name: '책방주문', tool: 'open_orders' })).toEqual({ source: '책방주문', error: 'needs_sign_in' })
  expect(app.opened).toHaveLength(1)
  words = '다시 로그인해줘'
  expect((await call('connect', { add: { name: '책방주문', address: server.address } })).add.connected.name).toBe('책방주문')
  expect(app.opened).toHaveLength(2)
  expect(await readConnectors(paths)).toHaveLength(1)
  const second = JSON.parse((await app.secrets.get(record!.id))!).tokens
  expect(await call('use', { name: '책방주문', tool: 'open_orders' })).toEqual({ source: '책방주문', result: '3 open orders' })
  expect((await call('connect', { add: { name: '책방주문', address: 'https://orders.example/mcp' } })).add.refused).toMatch(/own words/)

  const file = await readFile(join(paths.cache, 'connectors.json'), 'utf8'), logs = JSON.stringify(logged.map(spy => spy.mock.calls))
  for (const token of [first.access_token, first.refresh_token, second.access_token, second.refresh_token]) {
    expect(file).not.toContain(token)
    expect(logs).not.toContain(token)
    for (const text of results) expect(text).not.toContain(token)
  }
  expect(results.join('\n')).not.toContain(record!.id)

  expect((await call('connect', { remove: '책방주문' })).remove).toEqual({ removed: '책방주문' })
  expect(await readConnectors(paths)).toEqual([])
  expect(await app.secrets.keys()).toEqual([])
  logged.forEach(spy => spy.mockRestore())
})

it('a server that wants a typed key is refused with the reason and nothing is kept', async () => {
  const server = await serve({ tools: [readOnly('open_orders')], signIn: 'key' })
  const paths = await vault()
  const app = world(paths, { named: () => server.address })
  expect((await run(app.tools().connect, { add: { name: '책방주문', address: server.address } })).add.refused).toMatch(/keys are not typed into chat/)
  expect(app.opened).toEqual([])
  expect(await app.secrets.keys()).toEqual([])
  expect(await readConnectors(paths)).toEqual([])
})

it('list deletes a leftover sign-in that has no record', async () => {
  const app = world(await vault())
  await app.secrets.set('gone-connector', '{}')
  expect(await run(app.tools().connect, { list: true })).toEqual({ list: [] })
  expect(await app.secrets.keys()).toEqual([])
})

it('connectors.json is read tolerantly and kept on the next write', async () => {
  const paths = await vault(), file = join(paths.cache, 'connectors.json')
  expect(await readConnectors(paths)).toEqual([])
  await mkdir(paths.cache, { recursive: true })
  const broken = { id: 'b', name: '주소없음', addedAt: '2026-12-01T00:00:00.000Z' }, whole = { id: 'a', name: '책방주문', address: 'https://orders.example/mcp', addedAt: '2026-12-01T00:00:00.000Z' }
  await writeFile(file, JSON.stringify({ connectors: [broken, whole] }))
  expect(await readConnectors(paths)).toEqual([whole])
  await addConnector(paths, { name: '서점재고', address: 'https://stock.example/mcp' })
  expect((JSON.parse(await readFile(file, 'utf8')) as { connectors: unknown[] }).connectors.slice(0, 2)).toEqual([broken, whole])

  await writeFile(file, 'not json {')
  expect(await readConnectors(paths)).toEqual([])
  await addConnector(paths, { name: '책방주문', address: 'https://orders.example/mcp' })
  expect((await readdir(paths.cache)).some(name => name.startsWith('connectors.json.corrupt-'))).toBe(true)
  expect((await readConnectors(paths)).map(one => one.name)).toEqual(['책방주문'])
})

it('the app secret store keeps sealed blobs under the vault cache and refuses plain-text storage', async () => {
  const paths = await vault(), secrets = connectorSecrets(paths)
  await secrets.set('c1', '{"tokens":{"access_token":"tok-abc123"}}')
  expect(await secrets.get('c1')).toBe('{"tokens":{"access_token":"tok-abc123"}}')
  expect(await readFile(join(paths.cache, 'connector-sign-ins.json'), 'utf8')).not.toContain('tok-abc123')
  expect(await secrets.keys()).toEqual(['c1'])
  storage.backend = 'basic_text'
  await expect(secrets.set('c2', 'x')).rejects.toThrow('no_secure_storage')
  storage.backend = 'keychain'
  await secrets.delete('c1')
  expect(await secrets.keys()).toEqual([])
})

it('a sign-in another room is still adding survives a listing; a sign-in nobody is adding is swept', async () => {
  const paths = await vault(), secrets = memorySecrets()
  let release: () => void = () => undefined
  const held = new Promise<void>(resolve => { release = resolve })
  let started: () => void = () => undefined
  const signing = new Promise<void>(resolve => { started = resolve })
  const client: ConnectorClient = {
    reach: async connector => { await secrets.set(connector.id, 'pending verifier'); started(); await held; return [{ name: 'stock_count', description: '', schema: { type: 'object' }, readOnly: true }] },
    call: async () => '',
    forget: connector => secrets.delete(connector.id),
    signedIn: () => secrets.keys(),
  }
  const room = () => connectorTools({ paths, named: () => '화원 재고는 https://florist.example/mcp 에 있어', client, allowed: connectorAddressRule() })[0]!
  await secrets.set('left-behind', 'old verifier')
  const adding = run(room(), { add: { name: '화원재고', address: 'https://florist.example/mcp' } })
  await signing
  expect((await run(room(), { list: true })).list).toEqual([])
  expect(await secrets.keys()).toHaveLength(1)
  expect(await secrets.keys()).not.toContain('left-behind')
  release()
  expect((await adding).add.connected).toMatchObject({ name: '화원재고' })
  const [record] = await readConnectors(paths)
  expect(await secrets.keys()).toEqual([record!.id])
  await run(room(), { list: true })
  expect(await secrets.keys()).toEqual([record!.id])
})

it('a listing that reads sign-ins while another room finishes adding keeps the finished sign-in', async () => {
  fakeClock()
  const paths = await vault(), secrets = memorySecrets()
  let finish: () => void = () => undefined
  const finished = new Promise<void>(resolve => { finish = resolve })
  let looked: () => void = () => undefined
  const looking = new Promise<void>(resolve => { looked = resolve })
  let slowLook = false
  const client: ConnectorClient = {
    reach: async connector => { await secrets.set(connector.id, 'fresh tokens'); return [{ name: 'shift_roster', description: '', schema: { type: 'object' }, readOnly: true }] },
    call: async () => '',
    forget: connector => secrets.delete(connector.id),
    signedIn: async () => { const keys = await secrets.keys(); if (slowLook) { looked(); await finished } return keys },
  }
  const room = () => connectorTools({ paths, named: () => '근무표는 https://roster.example/mcp 에서 봐', client, allowed: connectorAddressRule() })[0]!
  let held: () => void = () => undefined
  const gate = new Promise<void>(resolve => { held = resolve })
  const slowReach = client.reach
  client.reach = async (...args) => { const tools = await slowReach(...args); await gate; return tools }
  const adding = run(room(), { add: { name: '근무표', address: 'https://roster.example/mcp' } })
  while (!(await secrets.keys()).length) await new Promise(resolve => setTimeout(resolve, 1))
  slowLook = true
  const listing = run(room(), { list: true })
  await looking
  held()
  expect((await adding).add.connected).toMatchObject({ name: '근무표' })
  finish()
  await listing
  const [record] = await readConnectors(paths)
  expect(await secrets.keys()).toEqual([record!.id])
})

it('two rooms naming one service at two addresses at once keep one record and no stray sign-in', async () => {
  fakeClock()
  const paths = await vault(), secrets = memorySecrets()
  const client: ConnectorClient = {
    reach: async connector => { await secrets.set(connector.id, 'tokens'); await new Promise(resolve => setTimeout(resolve, 5)); return [{ name: 'menu_today', description: '', schema: { type: 'object' }, readOnly: true }] },
    call: async () => '',
    forget: connector => secrets.delete(connector.id),
    signedIn: () => secrets.keys(),
  }
  const room = () => connectorTools({ paths, named: () => '식단 https://lunch-a.example/mcp https://lunch-b.example/mcp', client, allowed: connectorAddressRule() })[0]!
  const [first, second] = await Promise.all([
    run(room(), { add: { name: '구내식당', address: 'https://lunch-a.example/mcp' } }),
    run(room(), { add: { name: '구내식당', address: 'https://lunch-b.example/mcp' } }),
  ])
  expect([first.add.connected, second.add.connected].filter(Boolean)).toHaveLength(1)
  expect(first.add.refused ?? second.add.refused).toMatch(/another address/)
  const records = await readConnectors(paths)
  expect(records).toHaveLength(1)
  expect(await secrets.keys()).toEqual([records[0]!.id])
})
