import type { AgentLoopResult } from './agent-loop.js'
import { textsIn, withoutSecrets, withoutSecretsIn } from './secrets.js'
import { contextExcerpt } from './context-excerpt.js'

type DoneKind = 'part' | 'action' | 'file' | 'phase' | 'answer'
export interface JobPlan { phases: string[]; completed: number }
export interface JobRecord {
  done: { at: string; kind: DoneKind; text: string }[]
  at?: string
  request?: string
  next?: string
  plan?: JobPlan
  actions?: { tool: string; args: Record<string, unknown> }[]
  recent?: { tool: string; observation: string }[]
  last?: string
  collection?: string
  unread?: string[]
  resumes?: number
  resumedAt?: string
}
interface Recorded { record?: JobRecord }

const DONE_LINES = 40, DONE_CHARS = 300, NEXT_CHARS = 600, ACTIONS = 40, RECENT = 8, RECENT_CHARS = 3000, LAST_CHARS = 8000, REQUEST_CHARS = 6000
const RECORD_FIELDS: readonly string[] = ['done', 'done.*.at', 'done.*.kind', 'done.*.text', 'at', 'request', 'next', 'plan', 'plan.phases', 'plan.completed', 'actions', 'actions.*.tool', 'actions.*.args', 'recent', 'recent.*.tool', 'recent.*.observation', 'last', 'collection', 'unread', 'resumes', 'resumedAt']
export const TURN_STARTED = 'Turn started; inspect current state before resuming.'
export const TURN_INTERRUPTED = 'Interrupted work may have changed the app. Verify before repeating any action.'

const isText = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max
const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

export function readableRecord(value: unknown): JobRecord | undefined {
  if (!isObject(value)) return undefined
  const done = Array.isArray(value['done']) ? value['done'].filter(line => isObject(line) && isText(line['at'], 40) && ['part', 'action', 'file', 'phase', 'answer'].includes(line['kind'] as string) && isText(line['text'], DONE_CHARS)).slice(-DONE_LINES) as JobRecord['done'] : []
  const plan = value['plan']
  const out: JobRecord = { done }
  for (const [key, max] of [['at', 40], ['request', REQUEST_CHARS], ['next', NEXT_CHARS], ['last', LAST_CHARS], ['collection', 128_000], ['resumedAt', 40]] as const) if (isText(value[key], max)) out[key] = value[key]
  if (isObject(plan) && Array.isArray(plan['phases']) && plan['phases'].length <= 8 && plan['phases'].every(one => isText(one, 240)) && isCount(plan['completed']) && plan['completed'] <= plan['phases'].length) out.plan = { phases: plan['phases'] as string[], completed: plan['completed'] }
  if (Array.isArray(value['actions'])) out.actions = value['actions'].filter(one => isObject(one) && typeof one['tool'] === 'string' && isObject(one['args'])).slice(-ACTIONS) as JobRecord['actions']
  if (Array.isArray(value['recent'])) out.recent = value['recent'].filter(one => isObject(one) && typeof one['tool'] === 'string' && isText(one['observation'], RECENT_CHARS)).slice(-RECENT) as JobRecord['recent']
  if (Array.isArray(value['unread'])) out.unread = value['unread'].filter(one => isText(one, 20_000))
  if (isCount(value['resumes'])) out.resumes = value['resumes']
  return out
}

function sealed(record: JobRecord, sources: readonly string[] = []): JobRecord {
  return withoutSecretsIn(record, [...sources, ...textsIn(record)].join('\n'), RECORD_FIELDS)
}

const recordOf = (task: Recorded): JobRecord => task.record ??= { done: [] }

export function noteDone(task: Recorded, kind: DoneKind, text: string, at = new Date().toISOString()): void {
  const record = recordOf(task)
  record.done = [...record.done, { at, kind, text: text.slice(0, DONE_CHARS) }].slice(-DONE_LINES)
  task.record = sealed(record, [text])
}

export function noteAction(task: Recorded, tool: string, args: Record<string, unknown>): void {
  const record = recordOf(task)
  record.actions = [...record.actions ?? [], { tool, args }].slice(-ACTIONS)
  record.done = [...record.done, { at: new Date().toISOString(), kind: 'action' as const, text: tool }].slice(-DONE_LINES)
  task.record = sealed(record, [JSON.stringify(args)])
}

export function notePlan(task: Recorded, plan: JobPlan, finding?: string): void {
  const record = recordOf(task)
  const advanced = (record.plan?.completed ?? 0) < plan.completed
  record.plan = { phases: [...plan.phases], completed: plan.completed }
  task.record = sealed(record)
  if (advanced && finding) noteDone(task, 'phase', finding)
}

export function noteTurn(task: Recorded, request: string, result: AgentLoopResult): void {
  const record = recordOf(task)
  for (const file of result.files ?? []) if (!record.done.some(line => line.kind === 'file' && line.text === file.name)) record.done = [...record.done, { at: new Date().toISOString(), kind: 'file' as const, text: file.name.slice(0, DONE_CHARS) }].slice(-DONE_LINES)
  const collection = result.steps.filter(step => step.tool === 'collect_results' && !step.observation.startsWith('that did not work:')).at(-1)?.observation
  record.at = new Date().toISOString()
  record.request = contextExcerpt(request, REQUEST_CHARS)
  record.next = (result.incomplete ?? result.pending ?? (result.asked ? 'Waiting for the person’s answer.' : result.stopped ? `Stopped: ${result.stopped}.` : 'No pending work: that job ended. A later request is new work, even in the same words.')).slice(0, NEXT_CHARS)
  record.last = contextExcerpt(result.answer, LAST_CHARS)
  if (collection === undefined) delete record.collection; else record.collection = collection
  record.recent = result.steps.filter(step => !step.seeded).slice(-RECENT).map(step => ({ tool: step.tool, observation: contextExcerpt(step.told ?? step.observation, RECENT_CHARS) }))
  task.record = sealed(record, [request, result.answer, ...result.steps.map(step => step.observation)])
}

export function addUnread(task: Recorded, text: string): void {
  const record = recordOf(task)
  record.unread = [...new Set([...record.unread ?? [], text])]
  task.record = sealed(record, [text])
}

export function dropUnread(task: Recorded, read: readonly string[]): void {
  if (!task.record?.unread) return
  const left = task.record.unread.filter(text => !read.includes(text))
  if (left.length) task.record.unread = left; else delete task.record.unread
}

interface Job extends Recorded { botId: string; state: string }
export function latestRecord<T extends Job>(tasks: readonly T[], botId: string): T | undefined {
  return tasks.reduce<T | undefined>((best, t) => t.botId === botId && t.record?.at !== undefined && (!best || t.record.at >= best.record!.at!) ? t : best, undefined)
}

export function trimSuperseded(tasks: readonly Job[]): void {
  for (const t of tasks) {
    if (!t.record || !['done', 'failed', 'stopped'].includes(t.state) || latestRecord(tasks, t.botId) === t) continue
    delete t.record.recent
    delete t.record.collection
    delete t.record.unread
  }
}

export function resumeText(record: JobRecord | undefined, unread: readonly string[], history: readonly { role: string; text: string }[]): string {
  const context = record?.at === undefined ? '' : JSON.stringify({ at: record.at, request: record.request ?? '', remaining: record.next ?? '', lastResponse: record.last ?? '', collection: record.collection, committedActions: record.actions ?? [], recentResults: record.recent ?? [] })
  const saved = new Set(history.filter(turn => turn.role === 'user').map(turn => turn.text))
  const pending = unread.filter(text => !saved.has(withoutSecrets(text, text)))
  return [context, pending.length ? `User messages saved for this model call: ${JSON.stringify(pending)}` : ''].filter(Boolean).join('\n')
}
