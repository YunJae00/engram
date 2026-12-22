import { renameWithRetry } from '../rename-with-retry.js'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { readFile, writeFile } from 'node:fs/promises'
import type { SpawnObserver, SpawnedEngineProcess } from './spawn.js'

export interface LedgerEntry {
  pid: number
  startedAt: number
  cmd: string
  group?: number
}

const CREATED_AT_TOLERANCE_MS = 10_000
const PROBE_TIMEOUT_MS = 5_000
const execFileAsync = promisify(execFile)

async function readLedger(file: string): Promise<LedgerEntry[]> {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as unknown
    return Array.isArray(parsed) ? (parsed as LedgerEntry[]).filter((e) => typeof e?.pid === 'number') : []
  } catch {
    return []
  }
}

function ledgerWriter(file: string) {
  let last = ''
  let chain: Promise<void> = Promise.resolve()
  return (entries: LedgerEntry[]): Promise<void> => {
    const body = JSON.stringify(entries)
    if (body === last) return chain
    last = body
    chain = chain.then(async () => {
      try {
        await writeFile(`${file}.tmp`, body)
        await renameWithRetry(`${file}.tmp`, file)
      } catch {
      }
    })
    return chain
  }
}

export function createPidLedger(file: string, swept: Promise<unknown> = Promise.resolve()): SpawnObserver {
  const mine = new Map<number, LedgerEntry>()
  let stale: LedgerEntry[] | null = null
  const write = ledgerWriter(file)
  const persist = (): void => {
    if (stale === null) return
    void write([...stale, ...mine.values()])
  }
  void swept.then(() => readLedger(file)).then((prior) => {
    stale = prior.filter((e) => !mine.has(e.pid))
    persist()
  })
  return {
    onSpawn(p: SpawnedEngineProcess): void {
      mine.set(p.pid, { pid: p.pid, startedAt: p.startedAt, cmd: p.cmd, ...(p.group ? { group: p.group } : {}) })
      persist()
    },
    onExit(pid: number): void {
      if (mine.delete(pid)) persist()
    },
  }
}

export interface ProcessProbe {
  inspect(pid: number): Promise<{ createdAt: number; commandLine: string | null } | null>
  kill(pid: number, group?: number): void | Promise<void>
}

function looksLikeEngine(commandLine: string): boolean {
  return /claude|app-server|--output-format|--version|auth\s+status/i.test(commandLine)
}

function defaultProbe(): ProcessProbe {
  return {
    async inspect(pid) {
      if (process.platform === 'win32') {
        const script =
          `Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" | ` +
          `ForEach-Object { "$($_.ProcessId)\`t$([DateTimeOffset]::new($_.CreationDate.ToUniversalTime(),[TimeSpan]::Zero).ToUnixTimeMilliseconds())\`t$($_.CommandLine)" }`
        const out = await new Promise<string | null>((resolve) => {
          const child = spawn('powershell', ['-NoProfile', '-Command', script], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
          let text = ''
          const timer = setTimeout(() => {
            child.kill()
            resolve(null)
          }, PROBE_TIMEOUT_MS)
          child.stdout?.on('data', (c: Buffer) => (text += c.toString()))
          child.on('error', () => {
            clearTimeout(timer)
            resolve(null)
          })
          child.on('close', () => {
            clearTimeout(timer)
            resolve(text)
          })
        })
        if (out === null) throw new Error('probe timed out')
        const line = out.split(/\r?\n/).find((l) => l.trim().startsWith(String(pid)))
        if (!line) return null
        const [, ts, ...rest] = line.split('\t')
        const createdAt = Number(ts)
        if (!Number.isFinite(createdAt)) throw new Error('unparseable creation time')
        return { createdAt, commandLine: rest.join('\t') || null }
      }
      try {
        process.kill(pid, 0)
      } catch {
        return null
      }
      const out = await execFileAsync('ps', ['-o', 'lstart=,command=', '-p', String(pid)], { encoding: 'utf8', timeout: PROBE_TIMEOUT_MS, env: { ...process.env, LC_ALL: 'C' } })
      const text = out.stdout.trim()
      if (!text) return null
      const createdAt = Date.parse(text.slice(0, 24))
      if (!Number.isFinite(createdAt)) throw new Error('unparseable lstart')
      return { createdAt, commandLine: text.slice(24).trim() || null }
    },
    async kill(pid, group) {
      if (process.platform === 'win32') {
        await execFileAsync('taskkill', ['/pid', String(pid), '/T', '/F'], { timeout: 2_000, windowsHide: true })
        return
      }
      try {
        process.kill(group === pid ? -pid : pid, 'SIGKILL')
      } catch {
      }
    },
  }
}

export async function sweepStaleEnginePids(
  file: string,
  probe: ProcessProbe = defaultProbe(),
): Promise<{ killed: number[]; released: number[] }> {
  const entries = await readLedger(file)
  if (entries.length === 0) return { killed: [], released: [] }
  const killed: number[] = []
  const released: number[] = []
  const keep: LedgerEntry[] = []
  for (const entry of entries) {
    let alive
    try {
      alive = await probe.inspect(entry.pid)
    } catch {
      keep.push(entry)
      continue
    }
    if (alive === null) {
      released.push(entry.pid)
      continue
    }
    const sameBirth = Math.abs(alive.createdAt - entry.startedAt) <= CREATED_AT_TOLERANCE_MS
    const engineish = alive.commandLine === null || looksLikeEngine(alive.commandLine)
    if (sameBirth && engineish) {
      try { await probe.kill(entry.pid, entry.group); killed.push(entry.pid) }
      catch { keep.push(entry) }
    } else {
      released.push(entry.pid)
    }
  }
  await ledgerWriter(file)(keep)
  return { killed, released }
}
