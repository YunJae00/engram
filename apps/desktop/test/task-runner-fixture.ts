import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, vi } from 'vitest'
import { appendBotTurn, keptTurn, listTasks, putTurn, writeCapture, type VaultPaths } from 'core'
import type { ChatRequestDto, EngramEvent } from '../src/shared/types.js'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({ ipcMain: { handle: (name: string, fn: (...args: unknown[]) => unknown) => handlers.set(name, fn) } }))
vi.mock('../src/main/flog.js', () => ({ flog: () => {} }))
import { taskRunner, type TaskTurn, type TurnOutcome } from '../src/main/task-runner.js'
import { botChannel, roomOfChannel } from '../src/shared/place.js'

type Script = (request: ChatRequestDto, turn: number, extra: TaskTurn | undefined, runner: ReturnType<typeof taskRunner>) => Promise<TurnOutcome | undefined>
export const done = (answer: string, steps = 0): TurnOutcome => ({ answer, asked: false, unfinished: false, steps })
export async function setup(script: Script, offered?: (channel: string) => boolean, at?: VaultPaths, heard?: (event: EngramEvent) => void, closing?: () => boolean, failDelivery?: () => boolean | 'after', deliveryHook?: (phase: 'before' | 'after', runner: ReturnType<typeof taskRunner>) => Promise<void>) {
  const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(temporary, { recursive: true })
  const root = at?.root ?? await mkdtemp(join(temporary, 'engram-task-runner-')), paths = { root, workspace: root, cache: join(root, '.engram'), privateDir: join(root, 'private'), inbox: join(root, 'inbox') } as unknown as VaultPaths
  await mkdir(paths.inbox, { recursive: true })
  const sent: { request: ChatRequestDto; extra?: TaskTurn }[] = [], events: EngramEvent[] = [], remembered: string[] = [], notified: string[] = [], learned: string[][] = [], delivered: string[] = [], deliveredAsked: (string | undefined)[] = [], attemptedKeys: string[] = []
  let last: TurnOutcome | undefined
  const aborted: { resolve?: () => void } = {}
  const runner: ReturnType<typeof taskRunner> = taskRunner({
    paths,
    send: async (request, extra) => {
      sent.push({ request, extra }); last = await script(request, sent.length, extra, runner)
      if (!last) return
      if (!last.errored && last.answer.trim() && last.asked) { if (failDelivery?.()) throw new Error('scripted transcript failure'); await appendBotTurn(paths, request.botId!, { role: 'assistant', text: last.answer, at: new Date().toISOString() }); delivered.push(last.answer); deliveredAsked.push(extra?.asked); events.push({ type: 'chat:done', channel: request.channel ?? '', text: last.answer }) }
    },
    outcome: () => { const o = last; last = undefined; return o },
    abort: () => { aborted.resolve?.() },
    stop: async () => false,
    broadcast: (event) => { events.push(event); heard?.(event) },
    ...(offered ? { offered } : {}),
    remember: async (text) => { remembered.push(text); await writeCapture(paths.inbox, text) },
    notify: (task) => notified.push(`${task.state}: ${task.goal}`),
    learn: (question, answer) => learned.push([question, answer]),
    deliver: async (channel, text, asked, key, _files, allowed, _resend, _room, replace) => {
      if (key) attemptedKeys.push(key)
      await deliveryHook?.('before', runner)
      const fault = failDelivery?.()
      if (fault === true) throw new Error('scripted transcript failure')
      const added = (await putTurn(paths, roomOfChannel(channel)!, { role: 'assistant', text, at: new Date().toISOString(), ...(key ? { key } : {}) }, allowed, replace)).stored
      await deliveryHook?.('after', runner)
      if (fault === 'after') throw new Error('scripted transcript failure')
      if (added) { delivered.push(text); deliveredAsked.push(asked); events.push({ type: 'chat:done', channel, text }) }
      return added || !replace && !!(key && await keptTurn(paths, roomOfChannel(channel)!, key))
    },
    ...(closing ? { closing } : {}),
  })
  handlers.clear()
  runner.register()
  const call = (name: string, ...args: unknown[]) => handlers.get(name)!({}, ...args)
  const chat = (message: string, botId = 'bot-1') => runner.chat({ engineId: '', botId, channel: botChannel(botId), message, history: [] })
  const settle = async (state: string) => vi.waitFor(async () => {
    const task = (await listTasks(paths)).at(-1)!
    expect(task.state).toBe(state)
    return task
  })
  return { paths, runner, sent, events, remembered, notified, learned, delivered, deliveredAsked, attemptedKeys, aborted, call, chat, settle }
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
