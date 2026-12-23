import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { sweepStaleEnginePids } from 'core'
import { expect, it, vi } from 'vitest'

const STUB = `const { spawn } = require('node:child_process')
const { appendFileSync } = require('node:fs')
const role = process.argv[2]
process.on('SIGTERM', () => undefined)
if (role === 'app-server') spawn(process.execPath, [__filename, 'kid'], { stdio: 'ignore', windowsHide: true })
setInterval(() => appendFileSync(role + '.beat', 'x'), 50)
setTimeout(() => process.exit(0), 60000)
`
const OWNER = `import { ProcessClient } from './process-client.ts'
import { createPidLedger } from '../../../../packages/core/src/engine/reaper.ts'
import { setSpawnObserver } from '../../../../packages/core/src/engine/spawn.ts'
setSpawnObserver(createPidLedger('engine-pids.json'))
const runtime = new ProcessClient(process.execPath, ['stub.cjs', 'app-server'], { cwd: process.cwd(), killTree: true })
runtime.stderr.resume()
runtime.stdout.resume()
process.stdin.once('data', () => process.exit(0))
`
type Entry = { pid: number; startedAt: number; group?: number }

async function folder(): Promise<{ dir: string; ledger: string }> {
  await mkdir(resolve('tmp'), { recursive: true })
  const dir = await mkdtemp(resolve('tmp/orphan-sweep-'))
  await writeFile(join(dir, 'package.json'), '{"type":"module"}')
  await writeFile(join(dir, 'stub.cjs'), STUB)
  return { dir, ledger: join(dir, 'engine-pids.json') }
}

const bothStarted = (dir: string): void => expect(['app-server.beat', 'kid.beat'].every(name => existsSync(join(dir, name)))).toBe(true)

async function owned(): Promise<{ dir: string; ledger: string; entry: Entry; end(how: 'killed' | 'exit'): Promise<void> }> {
  const { dir, ledger } = await folder()
  await build({ stdin: { contents: OWNER, resolveDir: resolve('apps/desktop/src/main'), loader: 'ts' }, outfile: join(dir, 'owner.mjs'), platform: 'node', format: 'esm', bundle: true, alias: { core: resolve('packages/core/src/engine/spawn.ts') } })
  await build({ entryPoints: ['apps/desktop/src/main/process-worker.ts'], outdir: dir, platform: 'node', format: 'esm', bundle: true })
  const owner = spawn(process.execPath, ['owner.mjs'], { cwd: dir, stdio: ['pipe', 'ignore', 'inherit'] })
  const entries = await vi.waitFor(() => {
    const read = JSON.parse(readFileSync(ledger, 'utf8')) as Entry[]
    expect(read).toHaveLength(1)
    bothStarted(dir)
    return read
  })
  return { dir, ledger, entry: entries[0]!, end: async how => { const ended = once(owner, 'exit'); if (how === 'killed') owner.kill('SIGKILL'); else owner.stdin.write('x'); await ended } }
}

const beats = (dir: string): number[] => ['app-server.beat', 'kid.beat'].map(name => statSync(join(dir, name)).size)
const beating = async (dir: string): Promise<boolean[]> => { const at = beats(dir); await new Promise(go => setTimeout(go, 1_000)); return beats(dir).map((size, index) => size > at[index]!) }

const sweptOnceSeen = (ledger: string): ReturnType<typeof sweepStaleEnginePids> => vi.waitFor(async () => {
  const swept = await sweepStaleEnginePids(ledger)
  expect([...swept.killed, ...swept.released]).toHaveLength(1)
  return swept
})

it('leaves nothing running after the owner was killed: Windows ends the runtime with its owner, elsewhere the next sweep ends its whole group', async () => {
  const { dir, ledger, entry, end } = await owned()
  await end('killed')
  const outlives = process.platform !== 'win32'
  try {
    expect(entry.group).toBe(outlives ? entry.pid : undefined)
    await vi.waitFor(async () => expect(await beating(dir)).toEqual([outlives, outlives]))
    expect(await sweptOnceSeen(ledger)).toEqual(outlives ? { killed: [entry.pid], released: [] } : { killed: [], released: [entry.pid] })
    await vi.waitFor(async () => expect(await beating(dir)).toEqual([false, false]))
    expect(JSON.parse(readFileSync(ledger, 'utf8'))).toEqual([])
  } finally { await sweepStaleEnginePids(ledger) }
})

it('ends a runtime that outlived its owner with all it started, and leaves the same pid alone when it was born at another time', async () => {
  const { dir, ledger } = await folder()
  const runtime = spawn(process.execPath, ['stub.cjs', 'app-server'], { cwd: dir, detached: true, stdio: 'ignore', windowsHide: true })
  const pid = runtime.pid!, entry: Entry = { pid, startedAt: Date.now(), ...(process.platform === 'win32' ? {} : { group: pid }) }
  try {
    await vi.waitFor(() => bothStarted(dir))
    await writeFile(ledger, JSON.stringify([{ ...entry, startedAt: entry.startedAt - 60_000 }]))
    expect(await sweptOnceSeen(ledger)).toEqual({ killed: [], released: [pid] })
    expect(await beating(dir)).toEqual([true, true])
    await writeFile(ledger, JSON.stringify([entry]))
    expect(await sweptOnceSeen(ledger)).toEqual({ killed: [pid], released: [] })
    await vi.waitFor(async () => expect(await beating(dir)).toEqual([false, false]))
    expect(JSON.parse(readFileSync(ledger, 'utf8'))).toEqual([])
  } finally { await sweepStaleEnginePids(ledger) }
})

it('ends the whole group at once when the owner exits without stopping it first', async () => {
  const { dir, ledger, end } = await owned()
  await end('exit')
  try { await vi.waitFor(async () => expect(await beating(dir)).toEqual([false, false])) } finally { await sweepStaleEnginePids(ledger) }
})
