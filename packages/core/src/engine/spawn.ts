import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import os from 'node:os'

export interface SpawnedEngineProcess {
  pid: number
  cmd: string
  startedAt: number
}

export interface SpawnObserver {
  onSpawn(p: SpawnedEngineProcess): void
  onExit(pid: number): void
}

let observer: SpawnObserver | null = null
const live = new Map<number, ChildProcess>()

export function setSpawnObserver(next: SpawnObserver | null): void {
  observer = next
}

function track(child: ChildProcess, cmd: string, args: string[], lowPriority = true): void {
  const pid = child.pid
  if (pid === undefined) return
  live.set(pid, child)
  if (!lowPriority) return trackRest(child, pid, cmd, args)
  try {
    os.setPriority(pid, os.constants.priority.PRIORITY_BELOW_NORMAL)
  } catch {
  }
  return trackRest(child, pid, cmd, args)
}

function trackRest(child: ChildProcess, pid: number, cmd: string, args: string[]): void {
  const label = [cmd, ...args.filter((a) => a.startsWith('-'))].join(' ').slice(0, 120)
  try {
    observer?.onSpawn({ pid, cmd: label, startedAt: Date.now() })
  } catch {
  }
  const untrack = () => {
    if (!live.delete(pid)) return
    try {
      observer?.onExit(pid)
    } catch {
    }
  }
  child.on('exit', untrack)
  child.on('close', untrack)
  child.on('error', untrack)
}

export function killAllEngineChildrenSync(): number {
  let count = 0
  for (const [pid, child] of live) {
    if (child.exitCode !== null || child.signalCode !== null) continue
    if (process.platform === 'win32') {
      try {
        spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 500, windowsHide: true })
      } catch {
      }
    }
    try {
      child.kill('SIGKILL')
    } catch {
    }
    count += 1
  }
  return count
}

export function killTree(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32' && child.pid !== undefined) {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => undefined)
    } catch {
    }
  }
  child.kill('SIGKILL')
}
export function spawnServerChild(cmd: string, args: string[], cwd: string): ChildProcess {
  const child = spawn(cmd, args, {
    cwd,
    env: { ...process.env },
    stdio: 'ignore',
    windowsHide: true,
  })
  track(child, cmd, args)
  return child
}
