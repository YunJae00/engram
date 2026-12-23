import { execFile } from 'node:child_process'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { freemem } from 'node:os'
import { basename } from 'node:path'
import { promisify } from 'node:util'
import { app, powerMonitor } from 'electron'
import { flog } from './flog.js'
import { runtimePids } from './process-client.js'
import { workerPool } from './worker-pool.js'

export function parseRss(out: string): { pid: number; rssMB: number; command: string }[] {
  return out.split('\n').flatMap(line => {
    const row = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line)
    return row ? [{ pid: Number(row[1]), rssMB: Math.round(Number(row[2]) / 1024), command: basename(row[3]!) }] : []
  })
}

async function logSessionRss(from: number, to: number): Promise<void> {
  const pids = runtimePids()
  const out = pids.length && process.platform !== 'win32' ? (await promisify(execFile)('/bin/ps', ['-o', 'pid=,rss=,comm=', '-p', pids.join(',')], { timeout: 2000 }).catch(() => ({ stdout: '' }))).stdout : ''
  flog('session-rss', JSON.stringify({ target: `${from} -> ${to}`, processes: parseRss(out) }))
}

export function logResponsiveness(tag: string, delayMs?: number): void {
  const memory = process.memoryUsage()
  flog(tag, JSON.stringify({ delayMs, freeMB: Math.round(freemem() / 1e6), rssMB: Math.round(memory.rss / 1e6), heapMB: Math.round(memory.heapUsed / 1e6) }))
}

export function watchResponsiveness(): void {
  const delay = monitorEventLoopDelay({ resolution: 100 })
  delay.enable()
  let lastReport = 0
  const reset = () => delay.reset()
  powerMonitor.on('resume', reset)
  workerPool.watch((_sample, from, to) => { if (from !== to) void logSessionRss(from, to) })
  const timer = setInterval(() => {
    const lag = Math.round(delay.max / 1e6)
    delay.reset()
    if (lag < 2000 || Date.now() - lastReport < 60_000) return
    lastReport = Date.now()
    logResponsiveness('main-loop-delay', lag)
  }, 15_000).unref()
  app.once('will-quit', () => {
    clearInterval(timer)
    delay.disable()
    powerMonitor.off('resume', reset)
  })
}
