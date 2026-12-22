import { execFile, spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { Readable, Writable } from 'node:stream'
import { Worker } from 'node:worker_threads'
import { killAllEngineChildrenSync, noteExit, noteSpawn, spawnLabel } from 'core/src/engine/spawn'

interface Options { cwd?: string; env?: NodeJS.ProcessEnv; signal?: AbortSignal; killTree?: boolean }
const owned = new Set<ProcessClient>()
let closing = false
export const runtimeProcessesRunning = () => !closing && owned.size > 0
export const runtimePids = (): number[] => [...owned].flatMap(child => child.pid ? [child.pid] : [])
const pgrep = (args: string[]): Promise<number[]> => new Promise(done => execFile('pgrep', args, (_error, out) => done(String(out ?? '').split(/\s+/).filter(Boolean).map(Number))))
const signal = (pid: number, name: NodeJS.Signals): boolean => { try { return process.kill(pid, name) } catch { return false } }
const pause = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))
const guard = (group: number): number | undefined => {
  const watchdog = spawn('/bin/sh', ['-c', 'sleep 2; kill -0 "$1" 2>/dev/null || kill -s KILL -- "$2"; kill -s CONT -- "$2"', 'guard', String(process.pid), String(group)], { detached: true, stdio: 'ignore' })
  watchdog.on('error', () => undefined).unref()
  return watchdog.pid
}
process.on('exit', killAllEngineChildrenSync)
export async function stopRuntimeProcesses(): Promise<void> {
  closing = true
  await Promise.allSettled([...owned].map(child => { child.kill(); return child.waitForClose() }))
}

export class ProcessClient extends EventEmitter {
  readonly stdin: Writable
  readonly stdout: Readable
  readonly stderr: Readable
  pid?: number
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  killed = false
  private closed = false
  private exited = false
  private writing?: (error?: Error | null) => void
  private readonly worker: Worker
  private baseline = new Set<number>()

  constructor(command: string, args: string[], options: Options = {}) {
    super()
    if (closing) throw new Error('The app is closing.')
    options.signal?.throwIfAborted()
    this.worker = new Worker(new URL('./process-worker.js', import.meta.url), {
      workerData: { command, args, cwd: options.cwd, env: options.env ?? { ...process.env }, killTree: options.killTree === true },
    })
    owned.add(this)
    this.stdout = this.output('stdout')
    this.stderr = this.output('stderr')
    this.stdin = new Writable({
      write: (data, _encoding, callback) => {
        if (this.closed) { callback(new Error('Process is closed')); return }
        this.writing = callback
        this.worker.postMessage({ type: 'write', data })
      },
      final: callback => { if (!this.closed) this.worker.postMessage({ type: 'end' }); callback() },
      destroy: (error, callback) => { if (!this.closed) this.worker.postMessage({ type: 'destroy', stream: 'stdin' }); callback(error) },
    })
    const abort = () => this.kill()
    options.signal?.addEventListener('abort', abort, { once: true })
    this.once('close', () => options.signal?.removeEventListener('abort', abort))
    this.worker.on('message', message => {
      if (message.type === 'spawn') {
        this.pid = message.pid
        if (options.killTree) noteSpawn({ pid: message.pid, cmd: spawnLabel(command, args), startedAt: message.startedAt, ...(process.platform === 'win32' ? {} : { group: message.pid }) })
        this.emit('spawn')
      }
      else if (message.type === 'data') {
        const stream = message.stream as 'stdout' | 'stderr'
        if (this[stream].push(Buffer.from(message.data))) this.worker.postMessage({ type: 'resume', stream })
      } else if (message.type === 'end') this[message.stream as 'stdout' | 'stderr'].push(null)
      else if (message.type === 'written') {
        const callback = this.writing
        this.writing = undefined
        callback?.(message.error ? new Error(message.error) : undefined)
      } else if (message.type === 'inputError') this.stdin.destroy(new Error(message.error))
      else if (message.type === 'error') this.emit('error', Object.assign(new Error(message.error), { code: message.code, syscall: message.syscall }))
      else if (message.type === 'exit') this.exit(message.code, message.signal)
      else if (message.type === 'close') this.close(message.code, message.signal)
    })
    this.worker.on('error', error => { this.emit('error', error); this.close(null, null) })
    this.worker.on('exit', () => this.close(this.exitCode, this.signalCode))
  }

  private output(stream: 'stdout' | 'stderr'): Readable {
    return new Readable({
      read: () => { if (!this.closed) this.worker.postMessage({ type: 'resume', stream }) },
      destroy: (error, callback) => { if (!this.closed) this.worker.postMessage({ type: 'destroy', stream }); callback(error) },
    })
  }

  private exit(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exited) return
    this.exited = true
    this.exitCode = code
    this.signalCode = signal
    if (this.pid) noteExit(this.pid)
    this.emit('exit', code, signal)
  }

  private close(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.closed) return
    this.closed = true
    owned.delete(this)
    this.exit(code, signal)
    this.stdout.push(null)
    this.stderr.push(null)
    const callback = this.writing
    this.writing = undefined
    callback?.(new Error('Process closed before accepting input'))
    this.emit('close', code, signal)
  }

  private async family(groups: Set<number>): Promise<number[]> {
    const root = this.pid!, found = new Set<number>()
    for (let frontier = [root]; frontier.length;) {
      frontier = (await pgrep(['-P', frontier.join(',')])).filter(pid => pid !== root && !found.has(pid))
      for (const pid of frontier) { found.add(pid); groups.add(pid) }
      if (!frontier.length) frontier = (await pgrep(['-g', [...groups].join(',')])).filter(pid => pid !== root && !found.has(pid))
      for (const pid of frontier) found.add(pid)
    }
    return [...found].filter(pid => !this.baseline.has(pid))
  }

  async recordBaseline(): Promise<void> {
    if (!this.pid || process.platform === 'win32') return
    this.baseline = new Set()
    this.baseline = new Set(await this.family(new Set([this.pid])))
  }

  async endCommands(): Promise<boolean> {
    if (!this.pid || process.platform === 'win32') return false
    const until = Date.now() + 500, groups = new Set([this.pid]), group = -this.pid
    const watchdog = guard(group)
    const held = watchdog !== undefined && signal(group, 'SIGSTOP')
    try {
      for (let killed = false; ; killed = true) {
        const left = await this.family(groups)
        if (!left.length) return true
        for (const pid of left) signal(pid, 'SIGKILL')
        if (killed && Date.now() >= until) return false
        await pause(50)
      }
    } finally {
      if (held) signal(group, 'SIGCONT')
      if (watchdog) signal(-watchdog, 'SIGKILL')
    }
  }

  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    if (this.closed || this.exited) return false
    this.killed = true
    this.worker.postMessage({ type: 'kill', signal })
    return true
  }
  waitForClose(timeout = 20_000): Promise<void> {
    if (this.closed) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const closed = () => { clearTimeout(timer); resolve() }
      const timer = setTimeout(() => { this.off('close', closed); reject(new Error('The owned process did not stop in time.')) }, timeout)
      this.once('close', closed)
    })
  }
}

export function spawnRuntime(options: Options & { command: string; args: string[] }): ProcessClient {
  const child = new ProcessClient(options.command, options.args, options)
  child.stderr.resume()
  return child
}
