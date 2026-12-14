import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, vi } from 'vitest'
import { listTasks, settleMember, updateTask, writeCapture, type DelegatedTask, type TeamMember, type VaultPaths } from 'core'
import type { ChatRequestDto, EngramEvent } from '../src/shared/types.js'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({ ipcMain: { handle: (name: string, fn: (...args: unknown[]) => unknown) => handlers.set(name, fn) } }))
vi.mock('../src/main/flog.js', () => ({ flog: () => {} }))
import { taskRunner, type TaskTurn, type TurnOutcome } from '../src/main/task-runner.js'
import { fakeClock } from './helpers/fake-clock.js'

type Script = (request: ChatRequestDto, turn: number, extra: TaskTurn | undefined, runner: ReturnType<typeof taskRunner>) => Promise<TurnOutcome | undefined>
export const done = (answer: string, steps = 0): TurnOutcome => ({ answer, asked: false, unfinished: false, steps })
export async function setup(script: Script, offered?: (channel: string) => boolean, at?: VaultPaths, heard?: (event: EngramEvent) => void, closing?: () => boolean, failDelivery?: () => boolean) {
  const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(temporary, { recursive: true })
  const root = at?.root ?? await mkdtemp(join(temporary, 'engram-task-runner-')), paths = { root, workspace: root, cache: join(root, '.engram'), privateDir: join(root, 'private'), inbox: join(root, 'inbox') } as unknown as VaultPaths
  await mkdir(paths.inbox, { recursive: true })
  const sent: { request: ChatRequestDto; extra?: TaskTurn }[] = [], events: EngramEvent[] = [], remembered: string[] = [], notified: string[] = [], learned: string[][] = [], delivered: string[] = [], deliveredAsked: (string | undefined)[] = []
  let last: TurnOutcome | undefined
  const aborted: { resolve?: () => void } = {}
  const runner: ReturnType<typeof taskRunner> = taskRunner({
    paths,
    send: async (request, extra) => {
      sent.push({ request, extra }); last = await script(request, sent.length, extra, runner)
      if (!last) return
      if (!last.errored && last.answer.trim()) { if (failDelivery?.()) throw new Error('scripted transcript failure'); delivered.push(last.answer); deliveredAsked.push(extra?.asked); events.push({ type: 'chat:done', channel: request.channel ?? '', text: last.answer }) }
    },
    outcome: () => { const o = last; last = undefined; return o },
    abort: () => { aborted.resolve?.() },
    broadcast: (event) => { events.push(event); heard?.(event) },
    ...(offered ? { offered } : {}),
    remember: async (text) => { remembered.push(text); await writeCapture(paths.inbox, text) },
    notify: (task) => notified.push(`${task.state}: ${task.goal}`),
    learn: (question, answer) => learned.push([question, answer]),
    deliver: async (channel, text, asked) => { if (failDelivery?.()) throw new Error('scripted transcript failure'); delivered.push(text); deliveredAsked.push(asked); events.push({ type: 'chat:done', channel, text }) },
    ...(closing ? { closing } : {}),
  })
  handlers.clear()
  runner.register()
  const call = (name: string, ...args: unknown[]) => handlers.get(name)!({}, ...args)
  const chat = (message: string, botId = 'bot-1') => runner.chat({ engineId: '', botId, channel: `bot-${botId}`, message, history: [] })
  const settle = async (state: string) => vi.waitFor(async () => {
    const task = (await listTasks(paths)).at(-1)!
    expect(task.state).toBe(state)
    return task
  })
  return { paths, runner, sent, events, remembered, notified, learned, delivered, deliveredAsked, aborted, call, chat, settle }
}

export const pressed = (target: string, committed = true) => ({ tool: 'press', args: { target }, observation: `pressed "${target}"`, ...(committed ? { committed: true } : {}) })
export const readback = (answer: string): TurnOutcome => ({ ...done(answer, 1), trail: [{ tool: 'read_open_page', args: {}, observation: 'Current saved fields read back' }] })

export const command = (text: string, folder = 'file:///tmp/work') => ({ words: `Run this command outside the sandbox?\n${text}`, url: `${folder}#${Buffer.from(text).toString('hex')}` })
export const cards = (paths: VaultPaths, n: number, not?: string) => vi.waitFor(async () => {
  const task = (await listTasks(paths)).at(-1)!
  expect(task.id).not.toBe(not)
  expect(task.approvals).toHaveLength(n)
  return task
})

type PartScript = { who: string; outcome: 'working' | 'done' | 'partial' | 'nothing'; after?: number; answer?: string; sources?: string[] }
type ModelScript = string | TurnOutcome | { startAfter?: number; silenceAfter?: number; result: string | TurnOutcome }
type JobScript = { parts?: PartScript[]; model?: ModelScript[]; transcriptFailure?: boolean; dueAfter?: number }

export async function scriptedJob(script: JobScript) {
  fakeClock(0)
  const model = [...(script.model ?? [])]
  const decisions: { id: string; question: string }[] = []
  let dueFinished = false
  const world = await setup(async (_request, turn) => {
    if (turn === 1 && script.parts?.length) {
      const task = (await listTasks(world.paths)).at(-1)!
      await updateTask(world.paths, task.id, current => {
        current.team = { members: script.parts!.map((part, index): TeamMember => ({ id: `part-${index + 1}`, parentId: null, depth: 1, role: part.who, brief: current.goal, botId: `mate-${index + 1}`, lookup: true, background: true, state: 'working', sessionKey: `script-${index + 1}`, hiredAt: new Date().toISOString() })), ask: current.goal, hires: script.parts!.length, maxHires: 6, maxDepth: 2, big: false }
      })
    }
    let answer = model.shift() ?? ''
    if (typeof answer === 'object' && 'result' in answer) {
      if (answer.startAfter) await new Promise(resolve => setTimeout(resolve, answer.startAfter))
      if (answer.silenceAfter) await new Promise(resolve => setTimeout(resolve, answer.silenceAfter))
      answer = answer.result
    }
    return typeof answer === 'string' ? done(answer) : answer
  }, undefined, undefined, undefined, undefined, () => !!script.transcriptFailure)
  const task = async (): Promise<DelegatedTask> => (await listTasks(world.paths))[0]!
  const recordDecision = async () => {
    const current = await task()
    if (current.question) decisions.push({ id: `${current.id}:${current.turns}`, question: current.question })
    return current
  }
  const end = async (index: number) => {
    const part = script.parts?.[index]
    if (!part || part.outcome === 'working') return
    await updateTask(world.paths, (await task()).id, current => {
      settleMember(current.team!.members[index]!, { answer: '', handBack: { items: part.outcome === 'nothing' ? [] : [{ text: part.answer ?? `${part.who}의 결과`, sources: part.sources ?? ['https://example.org/source'] }], status: part.outcome } }, new Date().toISOString())
    })
  }
  return {
    ...world,
    decisions,
    task,
    start: async (ask: string) => {
      await world.chat(ask)
      const current = await recordDecision()
      for (const [index, part] of (script.parts ?? []).entries()) if (part.after !== undefined) setTimeout(() => { void end(index) }, part.after)
      if (script.dueAfter !== undefined) setTimeout(() => { void world.runner.report(current.id, 'bot-bot-1').then(() => { dueFinished = true }) }, script.dueAfter)
    },
    reply: async (answer: string) => {
      await world.chat(answer)
      await recordDecision()
    },
    reports: () => world.sent.filter(one => one.extra?.report),
    dueFinished: () => dueFinished,
    answers: () => world.delivered,
    advance: (ms: number) => vi.advanceTimersByTimeAsync(ms),
    end,
  }
}
