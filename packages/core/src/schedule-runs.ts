import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { renameWithRetry } from './rename-with-retry.js'
import type { VaultPaths } from './vault.js'

export type RunState = 'started' | 'done' | 'failed' | 'stopped' | 'missed' | 'capped' | 'unread'
export interface RunLine { task: string; bot: string; what: string; due?: string; at: string; state: RunState; late?: true; missed?: number; fresh?: number }

export const RUN_LINES = 400
const STATES: RunState[] = ['started', 'done', 'failed', 'stopped', 'missed', 'capped', 'unread']
const runsPath = (paths: VaultPaths) => join(paths.cache, 'schedule-runs.json')

const isLine = (value: unknown): value is RunLine => {
  const line = value as RunLine | null
  return typeof line === 'object' && line !== null && typeof line.task === 'string' && typeof line.bot === 'string' && typeof line.what === 'string' && typeof line.at === 'string' && !Number.isNaN(Date.parse(line.at)) && STATES.includes(line.state) && (line.due === undefined || typeof line.due === 'string')
}

async function readStored(paths: VaultPaths): Promise<{ runs: unknown[]; broken?: Buffer }> {
  let bytes: Buffer
  try { bytes = await readFile(runsPath(paths)) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { runs: [] }
    throw error
  }
  try {
    const runs = (JSON.parse(bytes.toString('utf8')) as { runs?: unknown })?.runs
    if (Array.isArray(runs)) return { runs }
  } catch {}
  return { runs: [], broken: bytes }
}

export async function readRuns(paths: VaultPaths): Promise<RunLine[]> {
  return (await readStored(paths).catch((): { runs: unknown[] } => ({ runs: [] }))).runs.filter(isLine)
}

let queue: Promise<unknown> = Promise.resolve()

function changeRuns(paths: VaultPaths, work: (runs: unknown[]) => void): Promise<void> {
  const next = queue.then(async () => {
    const stored = await readStored(paths)
    const target = runsPath(paths)
    if (stored.broken) {
      const copy = `${target}.corrupt-${createHash('sha256').update(stored.broken).digest('hex').slice(0, 16)}`
      if (!(await readFile(copy).catch(() => undefined))?.equals(stored.broken)) await writeFile(copy, stored.broken)
    }
    work(stored.runs)
    await mkdir(paths.cache, { recursive: true })
    const scratch = `${target}.${process.pid}.tmp`
    await writeFile(scratch, JSON.stringify({ runs: stored.runs.slice(-RUN_LINES) }, null, 2))
    await renameWithRetry(scratch, target)
  })
  queue = next.catch(() => undefined)
  return next
}

export function noteRuns(paths: VaultPaths, lines: RunLine[]): Promise<void> {
  return changeRuns(paths, runs => { runs.push(...lines) })
}

export function endRun(paths: VaultPaths, task: string, at: string, state: 'done' | 'failed' | 'stopped'): Promise<void> {
  return changeRuns(paths, runs => {
    const line = runs.find(one => isLine(one) && one.task === task && one.at === at && one.state === 'started') as RunLine | undefined
    if (line) line.state = state
  })
}
