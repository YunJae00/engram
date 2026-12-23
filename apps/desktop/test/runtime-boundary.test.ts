import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NATIVE_OUTPUT_BYTES, type ToolSessionJob } from 'core'
import { codexBinary } from '../src/main/engine-cloud.js'
import { RUNTIME_TOOLS_OFF } from '../src/main/engine-codex.js'
import { modelEndpoint, toolServer, type Endpoint, type Reply } from './helpers/model-endpoint.js'
import { CLAUDE_RUNTIME, runtimeMs, withClaudeRuntime, withPosixProcessGroups } from './helpers/pinned-runtime.js'

vi.mock('../src/main/flog.js', () => ({ flog: () => {} }))
vi.mock('../src/main/process-client.js', async () => {
  const { build } = await import('esbuild')
  const { mkdir, mkdtemp, writeFile } = await import('node:fs/promises')
  await mkdir(resolve('tmp'), { recursive: true })
  const outdir = await mkdtemp(resolve('tmp/rb-process-'))
  await writeFile(join(outdir, 'package.json'), '{"type":"module"}')
  await build({ entryPoints: ['apps/desktop/src/main/process-client.ts', 'apps/desktop/src/main/process-worker.ts'], outdir, platform: 'node', format: 'esm', bundle: true, alias: { core: resolve('packages/core/src/engine/spawn.ts') } })
  return import(pathToFileURL(join(outdir, 'process-client.js')).href)
})

const open: { close(): unknown }[] = []
afterEach(async () => { for (const one of open.splice(0)) await one.close() })

type Order = { usage: number | undefined; answered: number | undefined; marks: string[] }

async function codexOrder(reply: Reply): Promise<Order> {
  const binary = codexBinary()
  if (!binary) throw new Error('the pinned codex runtime is not installed')
  const endpoint = await modelEndpoint('openai', index => index === 0 ? { ...reply, calls: [{ name: 'mcp__probe/probe' }] } : { text: 'done', input: 2_000 })
  const tools = await toolServer([{ name: 'probe', run: () => 'ok' }], endpoint.mark)
  open.push(endpoint, tools)
  const config = ['model_provider="probe"', 'model_providers.probe.name="probe"', `model_providers.probe.base_url="${endpoint.url}/v1"`, 'model_providers.probe.env_key="PROBE_KEY"', 'model_providers.probe.wire_api="responses"', 'model="gpt-5"', `mcp_servers.probe.url="${tools.url}"`, 'mcp_servers.probe.default_tools_approval_mode="approve"']
  const cwd = mkdtempSync(join(tmpdir(), 'rb-')), home = mkdtempSync(join(tmpdir(), 'rb-home-'))
  const child = spawn(binary, ['app-server', ...config.flatMap(entry => ['-c', entry])], { cwd, env: { ...process.env, CODEX_HOME: home, PROBE_KEY: 'x' } })
  open.push({ close: () => child.kill() })
  let serial = 0
  const pending = new Map<number, (result: Record<string, unknown>) => void>()
  const write = (message: unknown): void => { child.stdin.write(`${JSON.stringify(message)}\n`) }
  const send = (method: string, params: unknown): Promise<Record<string, unknown>> => new Promise(go => { const id = ++serial; pending.set(id, go); write({ id, method, params }) })
  let done!: () => void
  const finished = new Promise<void>(go => { done = go })
  createInterface({ input: child.stdout }).on('line', line => {
    const message = JSON.parse(line) as { id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown> }
    if (message.method && message.id !== undefined) { write({ id: message.id, result: { decision: 'accept' } }); return }
    if (message.method === 'thread/tokenUsage/updated') endpoint.mark('usage-notification')
    if (message.method === 'turn/completed') done()
    if (!message.method && message.id !== undefined) pending.get(message.id)?.(message.result ?? {})
  })
  await send('initialize', { clientInfo: { name: 'probe', title: 'probe', version: '1' }, capabilities: { experimentalApi: true } })
  write({ method: 'initialized' })
  const thread = await send('thread/start', { cwd, approvalPolicy: 'never', sandbox: 'read-only', ephemeral: true })
  await send('turn/start', { threadId: (thread['thread'] as { id: string }).id, input: [{ type: 'text', text: 'go', text_elements: [] }], approvalPolicy: 'never' })
  await Promise.race([finished, new Promise(go => setTimeout(go, 30_000))])
  return order(endpoint)
}

async function claudeOrder(reply: Reply): Promise<Order> {
  const sdk = await import(pathToFileURL(join(CLAUDE_RUNTIME, 'sdk', 'sdk.mjs')).href) as { query: (input: unknown) => AsyncIterable<{ type: string; parent_tool_use_id?: string | null; event?: { type: string } }>; createSdkMcpServer: (input: unknown) => unknown; tool: (...args: unknown[]) => unknown }
  const endpoint = await modelEndpoint('anthropic', index => index === 0 ? { ...reply, calls: [{ name: 'probe' }] } : { text: 'done', input: 2_000 })
  open.push(endpoint)
  const tools = sdk.createSdkMcpServer({ name: 'probe', version: '1', tools: [sdk.tool('probe', 'probe', {}, async () => { endpoint.mark('tool-call-arrived'); endpoint.mark('tool-call-answered'); return { content: [{ type: 'text', text: 'ok' }] } })] })
  const query = sdk.query({ prompt: 'go', options: { cwd: mkdtempSync(join(tmpdir(), 'rb-c-')), pathToClaudeCodeExecutable: join(CLAUDE_RUNTIME, 'runtime', 'claude'), mcpServers: { probe: tools }, tools: [], allowedTools: ['mcp__probe__probe'], persistSession: false, settingSources: [], includePartialMessages: true, model: 'claude-sonnet-4-5', maxTurns: 3,
    env: { ...process.env, ANTHROPIC_BASE_URL: endpoint.url, ANTHROPIC_AUTH_TOKEN: 'x', CLAUDE_CONFIG_DIR: mkdtempSync(join(tmpdir(), 'rb-cc-')), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' } } })
  for await (const message of query) {
    if (message.type === 'stream_event' && message.event?.type === 'message_start' && !message.parent_tool_use_id) endpoint.mark('usage-notification')
    if (message.type === 'result') break
  }
  return order(endpoint)
}

function order(endpoint: Endpoint): Order {
  const marks = endpoint.marks.map(([, what]) => what)
  const first = (what: string): number | undefined => { const at = endpoint.marks.find(([, name]) => name === what); return at?.[0] }
  return { usage: first('usage-notification'), answered: first('tool-call-answered'), marks }
}

describe('runtime report order (pinned facts of the measured runtimes)', () => {
  withClaudeRuntime('claude 0.3.272 reports a response input before its first tool call reaches the app', async () => {
    const seen = await claudeOrder({ input: 1_000 })
    expect(seen.marks.indexOf('usage-notification')).toBeLessThan(seen.marks.indexOf('tool-call-arrived'))
  })

  it.each([0, 20])('codex 0.155.1 reports a response input only after its tool call was answered, usage %i ms after the call item', async gap => {
    const seen = await codexOrder({ input: 1_000, usageAfterMs: gap })
    expect(seen.answered).toBeDefined()
    expect(seen.marks.indexOf('tool-call-answered')).toBeLessThan(seen.marks.indexOf('usage-notification'))
    expect(seen.usage! - seen.answered!).toBeLessThan(runtimeMs(200))
  })

  it('codex 0.155.1 gives no report when the stream carries no usage', async () => {
    const seen = await codexOrder({ input: null })
    expect(seen.marks.slice(0, seen.marks.indexOf('model-request 2'))).not.toContain('usage-notification')
  })
})

const bigFolder = (): string => { const cwd = mkdtempSync(join(tmpdir(), 'rb-big-')); writeFileSync(join(cwd, 'big.txt'), '가나다라마바사아자차\n'.repeat(1_000_000 / 31)); return cwd }

async function codexCommandOutput(): Promise<number[]> {
  const binary = codexBinary()
  if (!binary) throw new Error('the pinned codex runtime is not installed')
  let after: Record<string, unknown> | undefined
  const endpoint = await modelEndpoint('openai', (index, body) => {
    if (index === 0) return { calls: [{ name: 'exec_command', args: { cmd: 'cat big.txt', yield_time_ms: 5_000 } }], input: 1_000 }
    after = body
    return { text: 'done', input: 2_000 }
  })
  open.push(endpoint)
  const cwd = bigFolder(), home = mkdtempSync(join(tmpdir(), 'rb-home-'))
  const config = ['model_provider="probe"', 'model_providers.probe.name="probe"', `model_providers.probe.base_url="${endpoint.url}/v1"`, 'model_providers.probe.env_key="PROBE_KEY"', 'model_providers.probe.wire_api="responses"', 'model="gpt-5"', `tool_output_token_limit=${NATIVE_OUTPUT_BYTES / 4 - 250}`]
  const child = spawn(binary, ['app-server', ...config.flatMap(entry => ['-c', entry])], { cwd, env: { ...process.env, CODEX_HOME: home, PROBE_KEY: 'x' } })
  open.push({ close: () => child.kill() })
  let serial = 0
  const pending = new Map<number, (result: Record<string, unknown>) => void>()
  const write = (message: unknown): void => { child.stdin.write(`${JSON.stringify(message)}\n`) }
  const send = (method: string, params: unknown): Promise<Record<string, unknown>> => new Promise(go => { const id = ++serial; pending.set(id, go); write({ id, method, params }) })
  let done!: () => void
  const finished = new Promise<void>(go => { done = go })
  createInterface({ input: child.stdout }).on('line', line => {
    const message = JSON.parse(line) as { id?: number; method?: string; result?: Record<string, unknown> }
    if (message.method && message.id !== undefined) { write({ id: message.id, result: { decision: 'accept' } }); return }
    if (message.method === 'turn/completed') done()
    if (!message.method && message.id !== undefined) pending.get(message.id)?.(message.result ?? {})
  })
  await send('initialize', { clientInfo: { name: 'probe', title: 'probe', version: '1' }, capabilities: { experimentalApi: true } })
  write({ method: 'initialized' })
  const thread = await send('thread/start', { cwd, approvalPolicy: 'never', sandbox: 'danger-full-access', ephemeral: true })
  await send('turn/start', { threadId: (thread['thread'] as { id: string }).id, input: [{ type: 'text', text: 'go', text_elements: [] }], approvalPolicy: 'never' })
  await Promise.race([finished, new Promise(go => setTimeout(go, 40_000))])
  return ((after?.['input'] ?? []) as { type: string; output?: unknown }[]).filter(item => item.type === 'function_call_output').map(item => Buffer.byteLength(typeof item.output === 'string' ? item.output : JSON.stringify(item.output)))
}

async function claudeCommandOutput(size: number): Promise<number[]> {
  const sdk = await import(pathToFileURL(join(CLAUDE_RUNTIME, 'sdk', 'sdk.mjs')).href) as { query: (input: unknown) => AsyncIterable<{ type: string }> }
  let after: Record<string, unknown> | undefined
  const endpoint = await modelEndpoint('anthropic', (index, body) => {
    if (index === 0) return { calls: [{ name: 'Bash', args: { command: 'cat big.txt', description: 'print the file' } }], input: 1_000 }
    after = body
    return { text: 'done', input: 2_000 }
  })
  open.push(endpoint)
  const cwd = mkdtempSync(join(tmpdir(), 'rb-big-'))
  writeFileSync(join(cwd, 'big.txt'), '가나다라마바사아자차\n'.repeat(size / 31))
  const query = sdk.query({ prompt: 'go', options: { cwd, pathToClaudeCodeExecutable: join(CLAUDE_RUNTIME, 'runtime', 'claude'), tools: ['Bash'], allowedTools: ['Bash'], permissionMode: 'bypassPermissions', persistSession: false, settingSources: [], model: 'claude-sonnet-4-5', maxTurns: 3,
    env: { ...process.env, ANTHROPIC_BASE_URL: endpoint.url, ANTHROPIC_AUTH_TOKEN: 'x', CLAUDE_CONFIG_DIR: mkdtempSync(join(tmpdir(), 'rb-cc-')), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', BASH_MAX_OUTPUT_LENGTH: String(NATIVE_OUTPUT_BYTES / 3) } } })
  for await (const message of query) if (message.type === 'result') break
  return ((after?.['messages'] ?? []) as { content?: unknown }[]).flatMap(message => Array.isArray(message.content) ? message.content as { type: string; content?: unknown }[] : []).filter(block => block.type === 'tool_result').map(block => Buffer.byteLength(typeof block.content === 'string' ? block.content : JSON.stringify(block.content)))
}

describe('a native command that prints a lot reaches the model within NATIVE_OUTPUT_BYTES (test 6a)', () => {
  it('codex 0.155.1 with the adapter\'s output limit', async () => {
    const sizes = await codexCommandOutput()
    expect(sizes).toHaveLength(1)
    expect(sizes[0]!).toBeLessThanOrEqual(NATIVE_OUTPUT_BYTES)
  })
  withClaudeRuntime.each([30_000, 1_000_000])('claude 0.3.272 with the adapter\'s output limit, a command that prints %i bytes', async size => {
    const sizes = await claudeCommandOutput(size)
    expect(sizes).toHaveLength(1)
    expect(sizes[0]!).toBeLessThanOrEqual(NATIVE_OUTPUT_BYTES)
  })
})

async function codexToolsShown(server: string[]): Promise<number> {
  const binary = codexBinary()
  if (!binary) throw new Error('the pinned codex runtime is not installed')
  const endpoint = await modelEndpoint('openai', () => ({ text: 'done', input: 10 }))
  const names = Array.from({ length: 30 }, (_, i) => `lighthouse_log_${i}`)
  const tools = await toolServer(names.map(name => ({ name, run: () => 'ok' })), endpoint.mark)
  open.push(endpoint, tools)
  const cwd = mkdtempSync(join(tmpdir(), 'rb-')), home = mkdtempSync(join(tmpdir(), 'rb-home-')), catalog = join(home, 'catalog.json')
  writeFileSync(catalog, JSON.stringify({ models: [{ slug: 'probe-model', display_name: 'Probe', description: 'probe', base_instructions: 'You are a probe.', default_reasoning_level: 'medium', supported_reasoning_levels: [{ effort: 'medium', description: 'medium' }], shell_type: 'unified_exec', visibility: 'list', supported_in_api: true, priority: 1, additional_speed_tiers: [], service_tiers: [], availability_nux: null, upgrade: null, include_skills_usage_instructions: false, include_plugin_usage_instructions: false, include_apps_usage_instructions: false, default_reasoning_summary: 'none', support_verbosity: true, default_verbosity: 'low', apply_patch_tool_type: 'freeform', web_search_tool_type: 'text_and_image', truncation_policy: { mode: 'tokens', limit: 10_000 }, supports_image_detail_original: true, context_window: 272_000, max_context_window: 272_000, comp_hash: '3000', effective_context_window_percent: 95, experimental_supported_tools: [], input_modalities: ['text'], supports_search_tool: true, supports_experimental_context: true, use_responses_lite: true, node_repl_auto_review_required: false, node_repl_disabled: false, tool_mode: 'code_mode_only', multi_agent_version: 'v2' }] }))
  const config = ['model_provider="probe"', 'model_providers.probe.name="probe"', `model_providers.probe.base_url="${endpoint.url}/v1"`, 'model_providers.probe.env_key="PROBE_KEY"', 'model_providers.probe.wire_api="responses"', 'model="probe-model"', `model_catalog_json=${JSON.stringify(catalog)}`, `mcp_servers.probe.url="${tools.url}"`, 'mcp_servers.probe.default_tools_approval_mode="approve"', ...server.map(entry => `mcp_servers.probe.${entry}`), ...RUNTIME_TOOLS_OFF]
  const child = spawn(binary, ['app-server', ...config.flatMap(entry => ['-c', entry])], { cwd, env: { ...process.env, CODEX_HOME: home, PROBE_KEY: 'x' } })
  open.push({ close: () => child.kill() })
  let serial = 0
  const pending = new Map<number, (result: Record<string, unknown>) => void>()
  const write = (message: unknown): void => { child.stdin.write(`${JSON.stringify(message)}\n`) }
  const send = (method: string, params: unknown): Promise<Record<string, unknown>> => new Promise(go => { const id = ++serial; pending.set(id, go); write({ id, method, params }) })
  let done!: () => void
  const finished = new Promise<void>(go => { done = go })
  child.on('exit', () => { done(); for (const go of pending.values()) go({}) })
  createInterface({ input: child.stdout }).on('line', line => {
    const message = JSON.parse(line) as { id?: number; method?: string; result?: Record<string, unknown> }
    if (message.method && message.id !== undefined) { write({ id: message.id, result: { decision: 'accept' } }); return }
    if (message.method === 'turn/completed') done()
    if (!message.method && message.id !== undefined) pending.get(message.id)?.(message.result ?? {})
  })
  await send('initialize', { clientInfo: { name: 'probe', title: 'probe', version: '1' }, capabilities: { experimentalApi: true } })
  write({ method: 'initialized' })
  const thread = await send('thread/start', { cwd, approvalPolicy: 'never', sandbox: 'read-only', ephemeral: true })
  await send('turn/start', { threadId: (thread['thread'] as { id: string }).id, input: [{ type: 'text', text: 'go', text_elements: [] }], approvalPolicy: 'never' })
  await Promise.race([finished, new Promise(go => setTimeout(go, 30_000))])
  if (!endpoint.bodies.length) throw new Error('codex sent no model request')
  const first = JSON.stringify(endpoint.bodies[0])
  return names.filter(name => first.includes(name)).length
}

describe('every bot tool is in the model\'s first request on a codex model that searches and runs tools in code', () => {
  it('codex 0.155.1 shows none of a server\'s tools without omit_tools_from, so a model finds a tool only if its search hits it', async () => {
    expect(await codexToolsShown([])).toBe(0)
  })
  it('codex 0.155.1 shows all of them with the adapter\'s server entry', async () => {
    expect(await codexToolsShown(['omit_tools_from=["deferred"]'])).toBe(30)
  })
})

const pgrep = (args: string[]): { pid: number; line: string; command: string }[] => { try { return execFileSync('pgrep', ['-lf', ...args], { encoding: 'utf8' }).split('\n').filter(Boolean).map(line => ({ pid: Number(line.split(' ')[0]), line: line.slice(line.indexOf(' ') + 1), command: line.slice(line.indexOf(' ') + 1).split(' ')[0]!.split('/').at(-1)! })) } catch { return [] } }
function startedBy(root: number): string[] {
  const found = new Map<number, { line: string; command: string }>()
  let own = ''
  for (let frontier = [root]; frontier.length;) { const next = pgrep(['-P', frontier.join(',')]).filter(one => !found.has(one.pid)); for (const one of next) found.set(one.pid, one); frontier = next.map(one => one.pid) }
  for (const one of pgrep(['-g', String(root)])) { if (one.pid === root) own = one.line; else found.set(one.pid, one) }
  return [...found.values()].filter(one => one.line !== own).map(one => one.command).sort()
}

withPosixProcessGroups('a copy of the runtime that has not become its program yet is not counted as something it started', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'rb-copy-'))
  writeFileSync(join(cwd, 'copy.mjs'), `import { spawn } from 'node:child_process'
if (!process.env.RB_COPY) { spawn(process.execPath, process.argv.slice(1), { stdio: 'ignore', env: { ...process.env, RB_COPY: '1' } }); spawn('sleep', ['60'], { stdio: 'ignore' }); console.log('spawned') }
setTimeout(() => process.exit(0), 60000)
`)
  const child = spawn(process.execPath, [join(cwd, 'copy.mjs')], { stdio: ['ignore', 'pipe', 'ignore'], detached: true })
  open.push({ close: () => { try { process.kill(-child.pid!, 'SIGKILL') } catch { child.kill() } } })
  await new Promise(go => createInterface({ input: child.stdout }).once('line', go))
  expect(pgrep(['-g', String(child.pid!)])).toHaveLength(3)
  expect(startedBy(child.pid!)).toEqual(['sleep'])
})

const STARTUP = ['', "'\\0'", 'git', 'git-remote-https', 'zsh', 'bash', 'sh']

describe('what each runtime has started when its session is ready (the baseline)', () => {
  it('codex 0.155.1 app-server', async () => {
    const binary = codexBinary()
    if (!binary) throw new Error('the pinned codex runtime is not installed')
    const cwd = mkdtempSync(join(tmpdir(), 'rb-base-')), home = mkdtempSync(join(tmpdir(), 'rb-home-'))
    const child = spawn(binary, ['app-server', '-c', 'model_provider="probe"', '-c', 'model_providers.probe.name="probe"', '-c', 'model_providers.probe.base_url="http://127.0.0.1:9/v1"', '-c', 'model_providers.probe.env_key="PROBE_KEY"', '-c', 'model_providers.probe.wire_api="responses"'], { cwd, env: { ...process.env, CODEX_HOME: home, PROBE_KEY: 'x' }, detached: true })
    open.push({ close: () => { try { process.kill(-child.pid!, 'SIGKILL') } catch { child.kill() } } })
    let serial = 0
    const pending = new Map<number, () => void>()
    createInterface({ input: child.stdout! }).on('line', line => { const message = JSON.parse(line) as { id?: number; method?: string }; if (!message.method && message.id !== undefined) pending.get(message.id)?.() })
    const send = (method: string, params: unknown): Promise<void> => new Promise(go => { const id = ++serial; pending.set(id, go); child.stdin!.write(`${JSON.stringify({ id, method, params })}\n`) })
    await send('initialize', { clientInfo: { name: 'probe', title: 'probe', version: '1' }, capabilities: { experimentalApi: true } })
    child.stdin!.write(`${JSON.stringify({ method: 'initialized' })}\n`)
    await send('thread/start', { cwd, approvalPolicy: 'never', sandbox: 'read-only', ephemeral: true })
    expect(startedBy(child.pid!).filter(command => !STARTUP.includes(command))).toEqual([])
  })

  withClaudeRuntime('claude 0.3.272 runtime', async () => {
    const sdk = await import(pathToFileURL(join(CLAUDE_RUNTIME, 'sdk', 'sdk.mjs')).href) as { query: (input: unknown) => AsyncIterable<{ type: string; subtype?: string }> & { interrupt(): Promise<void> } }
    const endpoint = await modelEndpoint('anthropic', () => ({ text: 'done', input: 1_000 }))
    open.push(endpoint)
    let root = 0
    const spawnDetached = (options: { command: string; args: string[]; cwd?: string; env?: NodeJS.ProcessEnv }) => { const child = spawn(options.command, options.args, { cwd: options.cwd, env: options.env, stdio: ['pipe', 'pipe', 'pipe'], detached: true }); root = child.pid!; open.push({ close: () => { try { process.kill(-root, 'SIGKILL') } catch { child.kill() } } }); return child }
    const query = sdk.query({ prompt: 'go', options: { cwd: mkdtempSync(join(tmpdir(), 'rb-c-')), pathToClaudeCodeExecutable: join(CLAUDE_RUNTIME, 'runtime', 'claude'), spawnClaudeCodeProcess: spawnDetached, tools: ['Bash'], allowedTools: ['Bash'], permissionMode: 'bypassPermissions', persistSession: false, settingSources: [], model: 'claude-sonnet-4-5', maxTurns: 1,
      env: { ...process.env, ANTHROPIC_BASE_URL: endpoint.url, ANTHROPIC_AUTH_TOKEN: 'x', CLAUDE_CONFIG_DIR: mkdtempSync(join(tmpdir(), 'rb-cc-')), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' } } })
    let ready: { pid: number; command: string }[] | undefined
    for await (const message of query) {
      if (message.type === 'system' && message.subtype === 'init') ready = startedBy(root)
      if (message.type === 'result') break
    }
    expect(ready).toEqual([])
  })
})

const FAMILY_SCRIPT = `import { spawn } from 'node:child_process'
import { appendFileSync } from 'node:fs'
const role = process.argv[2] ?? 'command', me = process.argv[1]
if (role === 'parent') { spawn(process.execPath, [me, 'orphan'], { stdio: 'ignore' }).unref(); process.exit(0) }
appendFileSync('family.list', process.pid + '\\n')
if (role === 'command') { console.log('family-output-line'); for (const [next, detached] of [['child', false], ['session', true], ['parent', false]]) spawn(process.execPath, [me, next], { stdio: 'ignore', detached }) }
setInterval(() => appendFileSync(role + '.beat', 'x\\n'), 100)
setTimeout(() => process.exit(0), 60000)
`
const living = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
const ownChildren = (): number[] => pgrep(['-P', String(process.pid)]).map(one => one.pid)
const ownRuntimes = (name: string): number[] => pgrep(['-P', String(process.pid)]).filter(one => one.command === name).map(one => one.pid)
const wait = (ms: number): Promise<void> => new Promise(go => setTimeout(go, ms))

interface CutRun { bodies: string[]; requestAt: number[]; messageAt: number; spawned: { at: number; pid: number }[]; gone: boolean; grew: boolean; runtimesBefore: number[]; runtimesAtCommand: number[]; runtimesAfter: number[]; answer?: string; error?: string }

async function cutWhileCommandRuns(engine: 'claude' | 'codex', kind: 'message' | 'stop', failFirstEnd = false): Promise<CutRun> {
  if (engine === 'codex') expect(codexCommands, 'the Codex runtime runs a native command under sandbox-exec, and this machine refuses sandbox-exec').toBe(true)
  const { runToolSession } = await import('../../../packages/core/src/agent-session.js')
  const { ProcessClient } = await import('../src/main/process-client.js')
  const realEnd = ProcessClient.prototype.endCommands, realEmit = ProcessClient.prototype.emit
  let failed = !failFirstEnd
  ProcessClient.prototype.endCommands = async function (this: InstanceType<typeof ProcessClient>) { const clean = await realEnd.call(this); if (failed) return clean; failed = true; return false }
  const cwd = mkdtempSync(join(resolve('tmp'), `rb-cut-${engine}-`))
  writeFileSync(join(cwd, 'family.mjs'), FAMILY_SCRIPT)
  const started = Date.now()
  const runtime = basename(engine === 'claude' ? join(CLAUDE_RUNTIME, 'runtime', 'claude') : codexBinary()!)
  const run: CutRun = { bodies: [], requestAt: [], messageAt: 0, spawned: [], gone: false, grew: true, runtimesBefore: ownRuntimes(runtime), runtimesAtCommand: [], runtimesAfter: [] }
  const command = `${JSON.stringify(process.execPath)} family.mjs`
  const endpoint = await modelEndpoint(engine === 'claude' ? 'anthropic' : 'openai', (index, body) => {
    run.bodies.push(JSON.stringify(body)); run.requestAt.push(Date.now() - started)
    if (index === 0) return engine === 'claude' ? { calls: [{ name: 'Bash', args: { command, description: 'run the family' } }], input: 1_000 } : { calls: [{ name: 'exec_command', args: { cmd: command, yield_time_ms: 30_000 } }], input: 1_000 }
    return { text: '바꾼 주제로 답했어요.', input: 2_000 }
  })
  open.push(endpoint)
  ProcessClient.prototype.emit = function (this: InstanceType<typeof ProcessClient>, event: string | symbol, ...args: unknown[]) { if (event === 'spawn') run.spawned.push({ at: Date.now() - started, pid: this.pid! }); return realEmit.call(this, event, ...args) }
  const waiting: string[] = [], wakes = new Set<() => void>()
  const stop = new AbortController()
  const listed = (): number[] => { try { return readFileSync(join(cwd, 'family.list'), 'utf8').split(/\s+/).filter(Boolean).map(Number) } catch { return [] } }
  const sizes = (): number[] => ['command', 'child', 'session', 'orphan'].map(role => { try { return statSync(join(cwd, `${role}.beat`)).size } catch { return -1 } })
  let checked: Promise<void> = Promise.resolve()
  const act = (): void => {
    run.messageAt = Date.now() - started
    run.runtimesAtCommand = ownRuntimes(runtime)
    if (kind === 'stop') stop.abort()
    else { waiting.push('그거 말고 다른 걸로 해 줘'); for (const go of [...wakes]) go() }
    checked = wait(runtimeMs(kind === 'stop' ? 3_000 : 1_000)).then(async () => {
      run.gone = listed().length === 4 && listed().every(pid => !living(pid))
      run.runtimesAfter = ownRuntimes(runtime)
      const at = sizes()
      await wait(5_000)
      run.grew = sizes().some((size, index) => size !== at[index])
    })
  }
  const native = { cwd, readRoots: [cwd], workspace: cwd, mode: 'auto' as const, commands: 'open' as const, ready: () => true, decide: async () => ({ behavior: 'allow' as const }), onCall: () => { void vi.waitFor(() => expect(listed()).toHaveLength(4)).then(() => wait(300)).then(act, () => undefined) } }
  const home = mkdtempSync(join(resolve('tmp'), 'rb-home-'))
  let runTools: (job: ToolSessionJob) => Promise<{ answer: string; error?: string }>
  if (engine === 'claude') {
    const { SessionPool } = await import('../src/main/engine-claude-session.js')
    const sdk = await import(pathToFileURL(join(CLAUDE_RUNTIME, 'sdk', 'sdk.mjs')).href)
    const pool = new SessionPool()
    open.push({ close: async () => { const mine = ownChildren(); pool.closeAll(); await vi.waitFor(() => expect(mine.filter(living)).toEqual([])).catch(() => undefined) } })
    runTools = job => pool.run(job, { sdk, binary: join(CLAUDE_RUNTIME, 'runtime', 'claude'), workdir: cwd, model: 'claude-sonnet-4-5', env: { ...process.env, ANTHROPIC_BASE_URL: endpoint.url, ANTHROPIC_AUTH_TOKEN: 'x', CLAUDE_CONFIG_DIR: home, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' } })
  } else {
    const { appServer, closeCodexSessions, runCodexNative } = await import('../src/main/codex-native.js')
    open.push({ close: async () => { const mine = ownChildren(); closeCodexSessions(); await vi.waitFor(() => expect(mine.filter(living)).toEqual([])).catch(() => undefined) } })
    const config = ['model_provider="probe"', 'model_providers.probe.name="probe"', `model_providers.probe.base_url="${endpoint.url}/v1"`, 'model_providers.probe.env_key="PROBE_KEY"', 'model_providers.probe.wire_api="responses"', 'model="gpt-5"']
    runTools = job => runCodexNative(job, { rpc: appServer(codexBinary()!), env: { ...process.env, CODEX_HOME: home, PROBE_KEY: 'x' }, config, instructions: 'rules', serve: () => {} })
  }
  const deps = { engine: { id: engine, desktopToolIsolation: true, detect: async () => ({ installed: true, loggedIn: true }), run: () => { throw new Error('not used') }, runTools } as never, workdir: cwd as never, tools: [{ name: 'read_note', description: 'Read a note.', argsSchema: { type: 'object', properties: {} }, run: async () => 'note' }] }
  try {
    const result = await runToolSession(deps, '작업 폴더의 스크립트를 돌려 줘', {
      guided: false, session: `rb-${engine}-${kind}-${failFirstEnd}`, native, signal: stop.signal,
      takeSteer: () => waiting.splice(0),
      steered: signal => new Promise<void>(go => { if (waiting.length) { go(); return } const done = (): void => { wakes.delete(done); go() }; wakes.add(done); signal.addEventListener('abort', done, { once: true }) }),
    }).catch((error: unknown) => ({ answer: '', error: String(error) }))
    run.answer = result.answer
    if ('error' in result) run.error = result.error as string
    await checked
    return run
  } finally {
    ProcessClient.prototype.endCommands = realEnd
    ProcessClient.prototype.emit = realEmit
    for (const pid of listed()) if (living(pid)) process.kill(pid, 'SIGKILL')
  }
}

const codexCommands = ((): boolean => { try { execFileSync('sandbox-exec', ['-p', '(version 1)(allow default)', '/usr/bin/true']); return true } catch { return process.platform !== 'darwin' } })()

describe('a native command is ended with the cut, on the real runtimes', () => {
  for (const engine of ['claude', 'codex'] as const) {
    const onRuntime = engine === 'claude' ? withClaudeRuntime : withPosixProcessGroups
    onRuntime(`${engine}: a message 300 ms after the command started ends all four of its processes within a second and is the next input`, async () => {
      const run = await cutWhileCommandRuns(engine, 'message')
      expect(run.gone).toBe(true)
      expect(run.grew).toBe(false)
      const next = run.requestAt.findIndex(at => at > run.messageAt)
      expect(next).toBeGreaterThan(0)
      expect(run.requestAt[next]! - run.messageAt).toBeLessThanOrEqual(runtimeMs(1_500))
      expect(run.bodies[next]).toContain('The command that was running was stopped at their message')
      expect(run.bodies[next]).toContain('그거 말고 다른 걸로 해 줘')
      expect(run.bodies.join('\n')).not.toContain('family-output-line')
      expect(run.answer).toBe('바꾼 주제로 답했어요.')
    }, 60_000)

    onRuntime(`${engine}: a stop 300 ms after the command started ends its processes within three seconds, keeps the runtime for the next turn, and nothing follows`, async () => {
      const run = await cutWhileCommandRuns(engine, 'stop')
      expect(run.gone).toBe(true)
      expect(run.grew).toBe(false)
      const kept = run.runtimesAtCommand.filter(pid => !run.runtimesBefore.includes(pid))
      expect(kept).toHaveLength(1)
      expect(run.runtimesAfter.filter(pid => !run.runtimesBefore.includes(pid))).toEqual(kept)
      expect(run.requestAt.filter(at => at > run.messageAt)).toEqual([])
    }, 60_000)

    onRuntime(`${engine}: when the first end of the commands fails, the runtime is killed and the message goes to a new one`, async () => {
      const run = await cutWhileCommandRuns(engine, 'message', true)
      const old = run.runtimesAtCommand.filter(pid => !run.runtimesBefore.includes(pid))
      expect(old).toHaveLength(1)
      expect(run.runtimesAfter).not.toContain(old[0])
      expect(run.runtimesAfter.filter(pid => !run.runtimesBefore.includes(pid))).toHaveLength(1)
      expect(run.gone).toBe(true)
      expect(run.grew).toBe(false)
      const started = run.spawned.filter(one => one.at > run.messageAt && run.runtimesAfter.includes(one.pid))
      expect(started).toHaveLength(1)
      expect(started[0]!.at - run.messageAt).toBeLessThanOrEqual(runtimeMs(1_500))
      const next = run.requestAt.findIndex(at => at > run.messageAt)
      expect(next).toBeGreaterThan(0)
      expect(run.requestAt[next]).toBeGreaterThan(started[0]!.at)
      expect(run.requestAt[next]! - run.messageAt).toBeLessThanOrEqual(runtimeMs(1_500))
      expect(run.bodies[next]).toContain('그거 말고 다른 걸로 해 줘')
      expect(run.answer).toBe('바꾼 주제로 답했어요.')
    }, 60_000)
  }
})
