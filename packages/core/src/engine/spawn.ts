import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import os from 'node:os'

export interface SpawnedEngineProcess {
  pid: number
  cmd: string
  startedAt: number
  group?: number
}

export interface SpawnObserver {
  onSpawn(p: SpawnedEngineProcess): void
  onExit(pid: number): void
}

let observer: SpawnObserver | null = null
const live = new Map<number, SpawnedEngineProcess>()

export function setSpawnObserver(next: SpawnObserver | null): void {
  observer = next
}

export const spawnLabel = (cmd: string, args: readonly string[]): string => [cmd, ...args.filter((a) => a.startsWith('-'))].join(' ').slice(0, 120)

export function noteSpawn(spawned: SpawnedEngineProcess): void {
  live.set(spawned.pid, spawned)
  try {
    observer?.onSpawn(spawned)
  } catch {
  }
}

export function noteExit(pid: number): void {
  if (!live.delete(pid)) return
  try {
    observer?.onExit(pid)
  } catch {
  }
}

function track(child: ChildProcess, cmd: string, args: string[]): void {
  const pid = child.pid
  if (pid === undefined) return
  try {
    os.setPriority(pid, os.constants.priority.PRIORITY_BELOW_NORMAL)
  } catch {
  }
  noteSpawn({ pid, cmd: spawnLabel(cmd, args), startedAt: Date.now() })
  const untrack = () => noteExit(pid)
  child.on('exit', untrack)
  child.on('close', untrack)
  child.on('error', untrack)
}

export function killAllEngineChildrenSync(): number {
  let count = 0
  for (const { pid, group } of live.values()) {
    if (process.platform === 'win32') {
      try {
        spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 500, windowsHide: true })
      } catch {
      }
    }
    try {
      process.kill(group ? -group : pid, 'SIGKILL')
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
