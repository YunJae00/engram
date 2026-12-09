import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  killAllEngineChildrenSync,
  killTree,
  setSpawnObserver,
  spawnServerChild,
  type SpawnedEngineProcess,
} from '../src/engine/spawn.js'

async function sleeperScript(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'engram-sleeper-'))
  const file = join(dir, 'sleeper.cjs')
  await writeFile(file, 'setInterval(function () {}, 1000)\n')
  return file
}

const dead = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return false
  } catch {
    return true
  }
}

afterEach(() => {
  setSpawnObserver(null)
  killAllEngineChildrenSync()
})

describe('engine child registry', () => {
  it('a spawned child appears in the registry and leaves it on exit', async () => {
    const file = await sleeperScript()
    const events: string[] = []
    const before = Date.now()
    setSpawnObserver({
      onSpawn: (p: SpawnedEngineProcess) => {
        events.push(`spawn:${p.pid}`)
        expect(p.cmd).toContain('node')
        expect(p.startedAt).toBeGreaterThanOrEqual(before)
        expect(p.startedAt).toBeLessThanOrEqual(Date.now())
      },
      onExit: (pid: number) => events.push(`exit:${pid}`),
    })
    const child = spawnServerChild('node', [file], process.cwd())
    killTree(child)
    expect(events.some((e) => e.startsWith('spawn:'))).toBe(true)
    await vi.waitFor(() => expect(events.some((e) => e.startsWith('exit:'))).toBe(true))
  })

  it('AN OBSERVER THAT THROWS NEVER BREAKS THE SPAWN PATH', async () => {
    const file = await sleeperScript()
    setSpawnObserver({
      onSpawn: () => {
        throw new Error('observer bug')
      },
      onExit: () => {
        throw new Error('observer bug')
      },
    })
    const child = spawnServerChild('node', [file], process.cwd())
    expect(child.pid).toBeGreaterThan(0)
    killTree(child)
    await vi.waitFor(() => expect(dead(child.pid!)).toBe(true))
  })

  it('killAllEngineChildrenSync ends every live child before returning', async () => {
    const file = await sleeperScript()
    const children = [spawnServerChild('node', [file], process.cwd()), spawnServerChild('node', [file], process.cwd())]
    expect(children.every((child) => child.pid! > 0 && !dead(child.pid!))).toBe(true)
    const killed = killAllEngineChildrenSync()
    expect(killed).toBeGreaterThanOrEqual(2)
    await vi.waitFor(() => expect(children.every((child) => dead(child.pid!))).toBe(true))
  })
})
