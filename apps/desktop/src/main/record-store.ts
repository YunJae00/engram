import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { renameWithRetry, addUnread, changeTasks, dropUnread, latestRecord, listTasks, noteAction, notePlan, noteTurn, readableRecord, resumeText, TURN_INTERRUPTED, TURN_STARTED, type AgentLoopResult, type AgentLoopStep, type DelegatedTask, type JobPlan, type VaultPaths } from 'core'
import { flog } from './flog.js'

const OPEN = ['queued', 'running', 'waiting']
const mine = (tasks: readonly DelegatedTask[], botId: string) => tasks.filter(t => t.botId === botId)
const currentJob = (tasks: readonly DelegatedTask[], botId: string): DelegatedTask | undefined => mine(tasks, botId).filter(t => t.state === 'running').at(-1) ?? mine(tasks, botId).filter(t => OPEN.includes(t.state)).at(-1)
const unreadOf = (tasks: readonly DelegatedTask[], botId: string): string[] => [...new Set(mine(tasks, botId).flatMap(t => t.record?.unread ?? []))]
const exists = (path: string): Promise<boolean> => stat(path).then(() => true, () => false)

const moves = new Map<string, Promise<void>>()
export function checkpointsMoved(paths: VaultPaths): Promise<void> {
  let move = moves.get(paths.cache)
  if (!move) { move = moveCheckpoints(paths).catch(error => flog('record', error)); moves.set(paths.cache, move) }
  return move
}

async function moveCheckpoints(paths: VaultPaths): Promise<void> {
  const from = join(paths.cache, 'checkpoints'), kept = join(paths.cache, 'checkpoints.pre-step4'), marker = join(kept, '.moved')
  try { await renameWithRetry(from, kept) } catch (error) { if (!['ENOENT', 'EEXIST', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error }
  if (!await exists(kept) || await exists(marker)) return
  const found: { botId: string; context?: Record<string, unknown>; unread: string[] }[] = []
  for (const name of (await readdir(kept)).filter(one => one.endsWith('.json'))) {
    try {
      const value = JSON.parse(await readFile(join(kept, name), 'utf8')) as { context?: unknown; pending?: unknown; returned?: unknown }
      const texts = (list: unknown) => Array.isArray(list) ? list.filter((one): one is string => typeof one === 'string') : []
      const context = typeof value.context === 'string' ? JSON.parse(value.context) as unknown : undefined
      found.push({ botId: name.slice(0, -'.json'.length), ...(context && typeof context === 'object' ? { context: context as Record<string, unknown> } : {}), unread: [...new Set([...texts(value.pending), ...texts(value.returned)])] })
    } catch { flog('record', `unreadable checkpoint kept: ${name}`) }
  }
  await changeTasks(paths, tasks => {
    for (const one of found) {
      const own = mine(tasks, one.botId), job = own.filter(t => OPEN.includes(t.state)).at(-1) ?? own.at(-1)
      if (!job) continue
      const c = one.context ?? {}
      job.record = readableRecord({ ...job.record, at: c['at'], request: c['request'], next: c['remaining'], last: c['lastResponse'], collection: c['collection'], actions: c['committedActions'], recent: c['recentResults'], ...(one.unread.length ? { unread: one.unread } : {}) })
    }
  })
  await writeFile(marker, '')
}

export async function readResume(paths: VaultPaths, botId: string, history: readonly { role: string; text: string }[]): Promise<{ text: string; unread: string[]; plan?: JobPlan }> {
  await checkpointsMoved(paths)
  const tasks = await listTasks(paths), unread = unreadOf(tasks, botId), plan = currentJob(tasks, botId)?.record?.plan
  return { text: resumeText(latestRecord(tasks, botId)?.record, unread, history), unread, ...(plan ? { plan } : {}) }
}

export const hasUnread = async (paths: VaultPaths, botId: string): Promise<boolean> => unreadOf(await listTasks(paths), botId).length > 0

export async function saveUnread(paths: VaultPaths, botId: string, text: string, dropped: () => boolean): Promise<boolean> {
  await checkpointsMoved(paths)
  return changeTasks(paths, tasks => { const job = currentJob(tasks, botId); if (job && !dropped()) addUnread(job, text); return unreadOf(tasks, botId).length > 0 })
}

export function clearUnread(paths: VaultPaths, botId: string): Promise<void> {
  return changeTasks(paths, tasks => { for (const t of mine(tasks, botId)) dropUnread(t, t.record?.unread ?? []) })
}

export function turnRecord(paths: VaultPaths, botId: string, request: string) {
  let job: string | undefined, timer: ReturnType<typeof setTimeout> | undefined, noted = 0
  const observed: AgentLoopStep[] = []
  const interrupted = (): AgentLoopResult => ({ answer: '', steps: observed.slice(), fellBack: false, incomplete: TURN_INTERRUPTED })
  const write = (change: (task: DelegatedTask) => void, read: readonly string[] = []): Promise<void> => changeTasks(paths, tasks => {
    const task = tasks.find(t => t.id === job)
    if (task) { change(task); task.updatedAt = new Date().toISOString() }
    if (read.length) for (const t of mine(tasks, botId)) dropUnread(t, read)
  }).catch(error => flog('record', error))
  const flush = (): Promise<void> => { clearTimeout(timer); timer = undefined; const now = interrupted(); return write(t => noteTurn(t, request, now)) }
  return {
    async start(): Promise<void> {
      job = currentJob(await listTasks(paths), botId)?.id
      await write(t => noteTurn(t, request, { answer: '', steps: [], fellBack: false, incomplete: TURN_STARTED }))
    },
    observe(tool: string, observation: string, committed?: Record<string, unknown>): Promise<void> | undefined {
      observed.push({ tool, args: {}, observation })
      if (observed.length > 8) observed.shift()
      if (!committed) { timer ??= setTimeout(() => void flush(), 500); return undefined }
      noted++
      clearTimeout(timer); timer = undefined
      const now = interrupted()
      return write(t => { noteAction(t, tool, committed); noteTurn(t, request, now) })
    },
    plan(plan: JobPlan, finding?: string): void { void write(t => notePlan(t, plan, finding)) },
    end(result: AgentLoopResult, read: readonly string[]): Promise<void> {
      clearTimeout(timer); timer = undefined
      return write(t => { for (const step of result.steps.filter(one => one.committed).slice(noted)) noteAction(t, step.tool, step.args); noteTurn(t, request, result) }, read)
    },
  }
}
