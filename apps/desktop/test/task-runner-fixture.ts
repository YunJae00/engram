import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, vi } from 'vitest'
import { appendBotTurn, listTasks, readBotTranscript, writeCapture, type VaultPaths } from 'core'
import type { ChatRequestDto, EngramEvent } from '../src/shared/types.js'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({ ipcMain: { handle: (name: string, fn: (...args: unknown[]) => unknown) => handlers.set(name, fn) } }))
vi.mock('../src/main/flog.js', () => ({ flog: () => {} }))
import { taskRunner, type TaskTurn, type TurnOutcome } from '../src/main/task-runner.js'

type Script = (request: ChatRequestDto, turn: number, extra: TaskTurn | undefined, runner: ReturnType<typeof taskRunner>) => Promise<TurnOutcome | undefined>
export const done = (answer: string, steps = 0): TurnOutcome => ({ answer, asked: false, unfinished: false, steps })
export async function setup(script: Script, offered?: (channel: string) => boolean, at?: VaultPaths, heard?: (event: EngramEvent) => void, closing?: () => boolean, persistDelivery = false, readTranscript?: typeof readBotTranscript, deliveryFailures = 0, stopOnDelivery = false, closingStorageFailures = 0) {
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
      if (extra?.closing && extra.credit?.some(name => !last?.answer.includes(name))) last = { ...last, unkept: true, delivered: false }
      if (extra?.closing && !last.errored && !last.asked && !last.unfinished && !last.budgetExhausted && last.answer.trim()) {
        try { if (!last.unkept) { if (closingStorageFailures-- > 0) throw new Error('closing storage unavailable'); await appendBotTurn(paths, request.botId!, { role: 'assistant', text: last.answer, at: new Date().toISOString() }) } }
        catch { last = { ...last, unkept: true } }
      }
      if (!last.errored && (!extra?.closing || !last.unkept && !last.asked && !last.unfinished && !last.budgetExhausted) && last.answer.trim()) { if (extra?.closing) last = { ...last, delivered: true }; delivered.push(last.answer); deliveredAsked.push(extra?.asked); events.push({ type: 'chat:done', channel: request.channel ?? '', text: last.answer }) }
    },
    outcome: () => { const o = last; last = undefined; return o },
    abort: () => { aborted.resolve?.() },
    broadcast: (event) => { events.push(event); heard?.(event) },
    ...(offered ? { offered } : {}),
    remember: async (text) => { remembered.push(text); await writeCapture(paths.inbox, text) },
    notify: (task) => notified.push(`${task.state}: ${task.goal}`),
    learn: (question, answer) => learned.push([question, answer]),
    deliver: async (channel, answer, asked, live) => { if (stopOnDelivery) await runner.stopChannel(channel); if (live && !live()) throw new Error('closing stopped'); if (deliveryFailures-- > 0) throw new Error('delivery unavailable'); if (persistDelivery) await appendBotTurn(paths, channel.replace(/^bot-/, ''), { role: 'assistant', text: answer.text, at: new Date().toISOString() }); delivered.push(answer.text); deliveredAsked.push(asked); events.push({ type: 'chat:done', channel, text: answer.text }) },
    ...(closing ? { closing } : {}),
    ...(readTranscript ? { readTranscript } : {}),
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
