import { once } from 'node:events'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { afterAll, expect, it, vi } from 'vitest'
import type { EngineCwd } from 'core'

vi.mock('node:os', async original => {
  const real = await original<typeof import('node:os')>()
  const machine = { ...real, totalmem: () => 8 * 2 ** 30, cpus: () => Array.from({ length: 8 }, () => real.cpus()[0]!) }
  return { ...machine, default: machine }
})
vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))

const { closeCodexSessions, runCodexNative } = await import('../src/main/codex-native.js')
const { liveCap, workerPool } = await import('../src/main/worker-pool.js')
type CodexRpcFactory = import('../src/main/codex-native.js').CodexRpcFactory
type Sample = import('../src/main/worker-pool.js').Sample

const spawned: number[] = []
const running = (pid: number): boolean => { try { return process.kill(pid, 0) } catch { return false } }
const alive = (): number => spawned.filter(running).length

async function processClient(): Promise<typeof import('../src/main/process-client.js')> {
  await mkdir(resolve('tmp'), { recursive: true })
  const outdir = await mkdtemp(resolve('tmp/process-budget-'))
  await writeFile(join(outdir, 'package.json'), '{"type":"module"}')
  await build({ entryPoints: ['apps/desktop/src/main/process-client.ts', 'apps/desktop/src/main/process-worker.ts'], outdir, platform: 'node', format: 'esm', bundle: true, alias: { core: resolve('packages/core/src/engine/spawn.ts') } })
  return import(pathToFileURL(join(outdir, 'process-client.js')).href)
}

const client = await processClient()
afterAll(async () => { closeCodexSessions(); await client.stopRuntimeProcesses() })

const stubs: CodexRpcFactory = (_options, notify) => {
  const child = new client.ProcessClient(process.execPath, ['-e', 'setInterval(() => {}, 60_000)'])
  child.stdout.resume()
  child.stderr.resume()
  let turns = 0
  return {
    initialize: async () => { if (!child.pid) await once(child, 'spawn'); spawned.push(child.pid!) },
    shutdown: async () => { child.kill('SIGKILL'); await child.waitForClose() },
    send: async (name, params) => {
      if (name === 'thread/start') return { thread: { id: 'thread' } }
      if (name !== 'turn/start') return {}
      const turnId = `turn-${++turns}`, words = String((params['input'] as { text: string }[])[0]!.text)
      setTimeout(() => {
        notify('item/completed', { threadId: 'thread', turnId, item: { id: 'm', type: 'agentMessage', text: `noted ${words}` } })
        notify('turn/completed', { threadId: 'thread', turnId, turn: { status: 'completed' } })
      }, 0)
      return { turn: { id: turnId } }
    },
  }
}

it('eight keyed sessions on an 8 GB machine keep at most five runtime processes alive, and a low-memory sample leaves one idle', async () => {
  expect(liveCap(workerPool)).toBe(5)
  let most = 0
  for (let shelf = 0; shelf < 8; shelf++) {
    const answer = await runCodexNative({ workdir: '/greenhouse' as EngineCwd, system: 'system', prompt: `Water shelf ${shelf}`, tools: [], maxCalls: 2, sessionKey: `p:shelf-${shelf}` }, { rpc: stubs, env: {}, config: [], instructions: 'greenhouse rules', serve: () => undefined })
    expect(answer.answer).toContain(`Water shelf ${shelf}`)
    most = Math.max(most, alive())
  }
  await vi.waitFor(() => expect(alive()).toBe(5))
  expect(most).toBeLessThanOrEqual(5)
  const shared = workerPool as unknown as { sample: () => Promise<Sample> }
  const before = shared.sample
  shared.sample = async () => ({ freePct: 12, swapGrowthBytes: 0, cpuBusyPct: 20 })
  try { await workerPool.sampleNow() } finally { shared.sample = before }
  await vi.waitFor(() => expect(alive()).toBe(1))
  closeCodexSessions()
  await vi.waitFor(() => expect(alive()).toBe(0))
})
