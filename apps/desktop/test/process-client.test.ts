import { execFileSync, spawn } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { once } from 'node:events'
import { build } from 'esbuild'
import { expect, it, vi } from 'vitest'
import { mcpListJson } from '../src/main/engine-codex.js'

it('keeps a stderr warning out of a JSON stdout document', async () => {
  await mkdir(resolve('tmp'), { recursive: true })
  const outdir = await mkdtemp(resolve('tmp/process-test-'))
  await writeFile(join(outdir, 'package.json'), '{"type":"module"}')
  await build({ entryPoints: ['apps/desktop/src/main/process-client.ts', 'apps/desktop/src/main/process-worker.ts'], outdir, platform: 'node', format: 'esm', bundle: true, alias: { core: resolve('packages/core/src/engine/spawn.ts') } })
  const { ProcessClient } = await import(pathToFileURL(join(outdir, 'process-client.js')).href) as typeof import('../src/main/process-client.js')
  const warned = new ProcessClient(process.execPath, ['-e', "process.stderr.write('WARNING: proceeding, helper binaries\\n'); process.stdout.write('[]\\n')"])
  let out = ''
  let err = ''
  warned.stdout.on('data', (data: Buffer) => { out += data })
  warned.stderr.on('data', (data: Buffer) => { err += data })
  await warned.waitForClose(5000)
  expect(warned.exitCode).toBe(0)
  expect(mcpListJson({ code: warned.exitCode, out, err })).toBe('[]')
  const failed = new ProcessClient(process.execPath, ['-e', "process.stderr.write('not found\\n'); process.exit(1)"])
  let failure = ''
  failed.stderr.on('data', (data: Buffer) => { failure += data })
  failed.stdout.resume()
  await failed.waitForClose(5000)
  expect(failed.exitCode).toBe(1)
  expect(() => mcpListJson({ code: failed.exitCode, out: '', err: failure })).toThrow(/not found/)
  await import(pathToFileURL(join(outdir, 'process-client.js')).href).then((mod: typeof import('../src/main/process-client.js')) => mod.stopRuntimeProcesses())
})

it('streams through a worker, preserves exit/errors, and cancels during startup', async () => {
  await mkdir(resolve('tmp'), { recursive: true })
  const outdir = await mkdtemp(resolve('tmp/process-test-'))
  await writeFile(join(outdir, 'package.json'), '{"type":"module"}')
  await build({ entryPoints: ['apps/desktop/src/main/process-client.ts', 'apps/desktop/src/main/process-worker.ts'], outdir, platform: 'node', format: 'esm', bundle: true, alias: { core: resolve('packages/core/src/engine/spawn.ts') } })
  const { ProcessClient, runtimeProcessesRunning, stopRuntimeProcesses } = await import(pathToFileURL(join(outdir, 'process-client.js')).href) as typeof import('../src/main/process-client.js')
  const child = new ProcessClient(process.execPath, ['-e', "process.stdin.pipe(process.stdout); process.stderr.write('diagnostic')"])
  const closed = once(child, 'close')
  let out = '', diagnostic = ''
  child.stdout.on('data', data => { out += data })
  child.stderr.on('data', data => { diagnostic += data })
  child.stdin.end('hello'.repeat(20000))
  expect(await closed).toEqual([0, null])
  expect(out).toBe('hello'.repeat(20000))
  expect(diagnostic).toBe('diagnostic')
  expect(child.exitCode).toBe(0)
  expect(child.kill()).toBe(false)

  const unread = new ProcessClient(process.execPath, ['-e', "process.stdout.write('x'.repeat(50000))"])
  unread.stderr.resume()
  await unread.waitForClose(5000)
  expect(unread.exitCode).toBe(0)
  expect(unread.stdout.read()?.toString()).toBe('x'.repeat(50000))

  const missing = new ProcessClient(join(outdir, 'missing-executable'), [])
  const failed = new Promise<void>(resolve => missing.once('close', () => resolve()))
  const error = once(missing, 'error')
  expect((await error)[0]).toMatchObject({ code: 'ENOENT' })
  await failed

  const abort = new AbortController()
  const cancelled = new ProcessClient(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { signal: abort.signal })
  cancelled.stdout.resume(); cancelled.stderr.resume()
  const stopped = once(cancelled, 'close')
  abort.abort()
  await stopped
  expect(cancelled.killed).toBe(true)

  const blocked = new ProcessClient(process.execPath, ['-e', "process.stdout.write('x'.repeat(1000000)); setInterval(() => {}, 1000)"])
  blocked.stderr.resume()
  await once(blocked.stdout, 'readable')
  const drained = once(blocked, 'close')
  blocked.stdout.destroy()
  blocked.stdin.end()
  blocked.kill()
  await drained

  {
    const tree = new ProcessClient(process.execPath, ['-e', "const {spawn}=require('node:child_process');const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});process.stdout.write(String(child.pid)+'\\n');setInterval(()=>{},1000)"], { killTree: true })
    tree.stderr.resume()
    const closedTree = once(tree, 'close')
    try {
      const [data] = await once(tree.stdout, 'data')
      const ownedPid = Number(String(data).trim())
      expect(Number.isInteger(ownedPid) && ownedPid > 0).toBe(true)
      tree.kill()
      await closedTree
      await vi.waitFor(() => expect(() => process.kill(ownedPid, 0)).toThrow())
    } finally { tree.kill() }
  }
  const background = new ProcessClient(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
  background.stdout.resume(); background.stderr.resume()
  expect(runtimeProcessesRunning()).toBe(true)
  await stopRuntimeProcesses()
  expect(runtimeProcessesRunning()).toBe(false)
  expect(background.killed).toBe(true)
  expect(() => new ProcessClient(process.execPath, [])).toThrow('closing')
}, 120000)

const FAMILY = `import { spawn } from 'node:child_process'
import { appendFileSync } from 'node:fs'
const role = process.argv[2] ?? 'command', me = process.argv[1]
if (role === 'parent') { spawn(process.execPath, [me, 'orphan'], { stdio: 'ignore' }).unref(); process.exit(0) }
appendFileSync('family.list', process.pid + '\\n')
if (role === 'command') for (const [next, detached] of [['child', false], ['session', true], ['parent', false]]) spawn(process.execPath, [me, next], { stdio: 'ignore', detached })
setInterval(() => appendFileSync(role + '.beat', 'x\\n'), 100)
setTimeout(() => process.exit(0), 60000)
`
const STAND_IN = "const {spawn}=require('node:child_process');spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});process.stdout.write('ready\\n');process.stdin.on('data',()=>spawn(process.execPath,['family.mjs'],{stdio:'ignore'}));setInterval(()=>{},1000)"
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
const running = (pids: number[]): number[] => { try { const listed = execFileSync('pgrep', ['-f', 'family.mjs'], { encoding: 'utf8' }).split(/\s+/).map(Number); return pids.filter(pid => listed.includes(pid)) } catch { return [] } }
const children = (pid: number): number[] => { try { return execFileSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' }).split(/\s+/).filter(Boolean).map(Number) } catch { return [] } }

it('ends a command and everything it started, its own-session child and an orphan in its group included, and leaves the runtime and what it had before alone, and on Windows says it could not so the caller closes the runtime', async () => {
  await mkdir(resolve('tmp'), { recursive: true })
  const outdir = await mkdtemp(resolve('tmp/process-test-'))
  await writeFile(join(outdir, 'package.json'), '{"type":"module"}')
  await writeFile(join(outdir, 'family.mjs'), FAMILY)
  await build({ entryPoints: ['apps/desktop/src/main/process-client.ts', 'apps/desktop/src/main/process-worker.ts'], outdir, platform: 'node', format: 'esm', bundle: true, alias: { core: resolve('packages/core/src/engine/spawn.ts') } })
  const { ProcessClient, stopRuntimeProcesses } = await import(pathToFileURL(join(outdir, 'process-client.js')).href) as typeof import('../src/main/process-client.js')
  const runtime = new ProcessClient(process.execPath, ['-e', STAND_IN], { cwd: outdir, killTree: true })
  runtime.stderr.resume()
  try {
    await once(runtime.stdout, 'data')
    if (process.platform !== 'win32') await vi.waitFor(() => expect(children(runtime.pid!)).toHaveLength(1))
    const [before] = children(runtime.pid!)
    await runtime.recordBaseline()
    if (process.platform === 'win32') { expect(await runtime.endCommands()).toBe(false); return }
    runtime.stdin.write('go\n')
    const listed = (): number[] => { try { return readFileSync(join(outdir, 'family.list'), 'utf8').split(/\s+/).filter(Boolean).map(Number) } catch { return [] } }
    await vi.waitFor(() => expect(listed()).toHaveLength(4))
    await new Promise(go => setTimeout(go, 300))
    expect(running(listed())).toHaveLength(4)
    expect(await runtime.endCommands()).toBe(true)
    expect(running(listed())).toEqual([])
    const sizes = (): number[] => ['command', 'child', 'session', 'orphan'].map(role => statSync(join(outdir, `${role}.beat`)).size)
    const at = sizes()
    await new Promise(go => setTimeout(go, 1000))
    expect(sizes()).toEqual(at)
    expect(alive(runtime.pid!)).toBe(true)
    expect(alive(before!)).toBe(true)
    expect(await runtime.endCommands()).toBe(true)
  } finally { await stopRuntimeProcesses() }
}, 30000)

const BEATING = "const {spawn}=require('node:child_process');const {appendFileSync}=require('node:fs');const kid=spawn(process.execPath,['-e',\"setInterval(()=>require('node:fs').appendFileSync('kid.beat','x'),50)\"],{stdio:'ignore'});setInterval(()=>appendFileSync('root.beat','x'),50);setTimeout(()=>process.stdout.write(kid.pid+'\\\\n'),300);setInterval(()=>{},1000)"
const OWNER = `import { ProcessClient } from './process-client.js'
const runtime = new ProcessClient(process.execPath, ['-e', process.argv[3]], { cwd: process.cwd(), killTree: true })
runtime.stderr.resume()
runtime.stdout.once('data', data => {
  void runtime.endCommands()
  process.stdout.write(JSON.stringify([runtime.pid, Number(String(data).trim())]) + '\\n')
  if (process.argv[2] === 'exit') process.exit(0)
})
setInterval(() => {}, 1000)
`
const beats = (dir: string): number[] => ['root.beat', 'kid.beat'].map(name => { try { return statSync(join(dir, name)).size } catch { return 0 } })

async function builtClient(): Promise<string> {
  await mkdir(resolve('tmp'), { recursive: true })
  const outdir = await mkdtemp(resolve('tmp/process-test-'))
  await writeFile(join(outdir, 'package.json'), '{"type":"module"}')
  await writeFile(join(outdir, 'owner.mjs'), OWNER)
  await build({ entryPoints: ['apps/desktop/src/main/process-client.ts', 'apps/desktop/src/main/process-worker.ts'], outdir, platform: 'node', format: 'esm', bundle: true, alias: { core: resolve('packages/core/src/engine/spawn.ts') } })
  return outdir
}

it('leaves no frozen runtime behind when the owning app exits or is killed while it is ending the runtime commands, and on Windows freezes nothing', async () => {
  const outdir = await builtClient()
  if (process.platform === 'win32') {
    const { ProcessClient, stopRuntimeProcesses } = await import(pathToFileURL(join(outdir, 'process-client.js')).href) as typeof import('../src/main/process-client.js')
    const runtime = new ProcessClient(process.execPath, ['-e', BEATING], { cwd: outdir, killTree: true })
    try { expect(await runtime.endCommands()).toBe(false) } finally { await stopRuntimeProcesses() }
    return
  }
  for (const ending of ['exit', 'killed'] as const) {
    const owner = spawn(process.execPath, ['owner.mjs', ending, BEATING], { cwd: outdir, stdio: ['ignore', 'pipe', 'inherit'] })
    const [line] = await once(owner.stdout, 'data')
    const pids = JSON.parse(String(line)) as number[]
    if (ending === 'killed') owner.kill('SIGKILL')
    try {
      await vi.waitFor(() => expect(owner.exitCode !== null || owner.signalCode !== null).toBe(true))
      await vi.waitFor(() => expect(pids.filter(alive)).toEqual([]))
    } finally { for (const pid of pids) { try { process.kill(pid, 'SIGKILL') } catch { continue } } }
  }
}, 30000)

it('keeps the runtime running after overlapping command endings and ends its whole group when closed in the middle of one, and on Windows says it could not', async () => {
  const outdir = await builtClient()
  const { ProcessClient, stopRuntimeProcesses } = await import(pathToFileURL(join(outdir, 'process-client.js')).href) as typeof import('../src/main/process-client.js')
  const runtime = new ProcessClient(process.execPath, ['-e', BEATING], { cwd: outdir, killTree: true })
  runtime.stderr.resume()
  const kid = Number(String((await once(runtime.stdout, 'data'))[0]).trim())
  try {
    await runtime.recordBaseline()
    if (process.platform === 'win32') { expect(await runtime.endCommands()).toBe(false); return }
    expect(await Promise.all([runtime.endCommands(), runtime.endCommands(), runtime.endCommands()])).toEqual([true, true, true])
    const at = beats(outdir)
    await vi.waitFor(() => expect(beats(outdir).every((size, index) => size > at[index]!)).toBe(true))
    const ending = runtime.endCommands()
    runtime.kill('SIGKILL')
    await Promise.all([ending, runtime.waitForClose(5000)])
    await vi.waitFor(() => expect([runtime.pid!, kid].filter(alive)).toEqual([]))
    expect(await runtime.endCommands()).toBe(true)
    const again = new ProcessClient(process.execPath, ['-e', BEATING], { cwd: outdir, killTree: true })
    again.stderr.resume()
    const second = Number(String((await once(again.stdout, 'data'))[0]).trim())
    await Promise.all([again.endCommands(), stopRuntimeProcesses()])
    await vi.waitFor(() => expect([again.pid!, second].filter(alive)).toEqual([]))
  } finally { await stopRuntimeProcesses() }
}, 30000)

it('says the commands ended when they did, even when looking for them takes longer than the time to end them', async () => {
  const outdir = await builtClient()
  const { ProcessClient, stopRuntimeProcesses } = await import(pathToFileURL(join(outdir, 'process-client.js')).href) as typeof import('../src/main/process-client.js')
  const runtime = new ProcessClient(process.execPath, ['-e', BEATING], { cwd: outdir, killTree: true })
  runtime.stderr.resume()
  const path = process.env['PATH']
  try {
    const kid = Number(String((await once(runtime.stdout, 'data'))[0]).trim())
    if (process.platform === 'win32') { expect(await runtime.endCommands()).toBe(false); return }
    await mkdir(join(outdir, 'slow'))
    await writeFile(join(outdir, 'slow', 'pgrep'), `#!/bin/sh\nsleep 0.3\nexec ${execFileSync('/bin/sh', ['-c', 'command -v pgrep'], { encoding: 'utf8' }).trim()} "$@"\n`, { mode: 0o755 })
    process.env['PATH'] = `${join(outdir, 'slow')}:${path}`
    expect(await runtime.endCommands()).toBe(true)
    await vi.waitFor(() => expect(alive(kid)).toBe(false))
    expect(alive(runtime.pid!)).toBe(true)
  } finally { process.env['PATH'] = path; await stopRuntimeProcesses() }
}, 30000)
