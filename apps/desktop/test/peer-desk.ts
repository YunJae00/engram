import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { vi } from 'vitest'
import { appendBotTurn, createBot, initVault, keptTurn, listTasks, loadBots, openItems, putTurn, readBotTranscript, sendPeer, type AgentTool, type Bot, type DelegatedTask, type HandBack, type InboxItem, type VaultPaths } from 'core'
import { updateBot } from 'core/src/bots'
import type { ChatRequestDto, EngramEvent } from '../src/shared/types.js'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({ ipcMain: { handle: (name: string, fn: (...args: unknown[]) => unknown) => handlers.set(name, fn), removeHandler: (name: string) => handlers.delete(name) } }))
vi.mock('../src/main/flog.js', () => ({ flog: () => {} }))
vi.mock('../src/main/engine-health.js', () => ({ broadcast: () => undefined, tapBroadcast: () => undefined }))
import { taskRunner, type TaskTurn, type TurnOutcome } from '../src/main/task-runner.js'
import { teamRunner, type TurnKit } from '../src/main/team-runner.js'
import { botChannel, placeOf } from '../src/shared/place.js'
import { closeFollowUps, openFollowUps, takeFollowUps } from '../src/main/midstream-followup.js'
import { pageDown } from '../src/main/page-reads.js'

export interface Step { bot: string; request: ChatRequestDto; extra: TaskTurn | undefined; nth: number; use(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>>; heard(): string[]; stopped: AbortSignal }
export type Script = (step: Step) => Promise<TurnOutcome | undefined>
export const said = (answer: string): TurnOutcome => ({ answer, asked: false, unfinished: false, steps: 0, delivered: true })
export const handedBack = (text: string, source = 'https://found.example/it'): TurnOutcome => { const handBack: HandBack = { items: [{ text, sources: [source] }], status: 'done' }; return { ...said(text), handBack } }

export async function peerDesk(names: readonly string[], script: Script, at?: VaultPaths, make?: TurnKit['make'], engine = {} as TurnKit['engine']) {
  const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(temporary, { recursive: true })
  const paths = at ?? await initVault(await mkdtemp(join(temporary, 'engram-peer-desk-')), { git: false })
  const bots: Record<string, Bot> = {}
  if (!at) for (const [index, name] of names.entries()) bots[name] = await updateBot(paths, (await createBot(paths, { name })).id, index ? { label: `${name} 일` } : { primary: true })
  else for (const bot of await loadBots(paths)) bots[bot.name] = bot
  const nameOf = (id: string): string => Object.values(bots).find(bot => bot.id === id)?.name ?? id
  const events: EngramEvent[] = [], turns: { bot: string; message: string; peer: boolean; report: boolean }[] = [], outcomes = new Map<string, TurnOutcome | undefined>(), aborts = new Map<string, AbortController>(), counts = new Map<string, number>()
  let closed = false
  const rooms: { heardBy?(item: InboxItem, spoke: boolean): Promise<void> } = {}
  const kit: TurnKit = { engine, workdir: {} as TurnKit['workdir'], guided: false, said: () => '', toolsFor: async lane => team.tools(lane, kit, () => undefined), ...(make ? { make } : {}) }
  const team: ReturnType<typeof teamRunner> = teamRunner({
    paths, askFor: (channel, confirm, waitMs) => tasks.askFor(channel, confirm, waitMs), partCards: job => tasks.partCards(job), closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined,
    stop: async channel => { await tasks.stopChannel(channel) },
    closing: () => closed,
    pageDown,
    sendPeer: async send => { const sent = await sendPeer(paths, send); if (sent.ok && !sent.existing && !send.note) tasks.wake(send.to.id); return sent },
    peers: { reads: (job, part) => tasks.peers.reads(job, part), brief: (job, part, line) => tasks.peers.brief(job, part, line), note: (job, part, line) => tasks.peers.note(job, part, line), drop: (job, parts) => tasks.peers.drop(job, parts) },
  })
  const tasks: ReturnType<typeof taskRunner> = taskRunner({
    paths,
    send: async (request, extra) => {
      const channel = request.channel ?? '', bot = nameOf(request.botId), control = new AbortController(), nth = (counts.get(bot) ?? 0) + 1
      counts.set(bot, nth)
      aborts.set(channel, control)
      turns.push({ bot, message: request.message, peer: !!extra?.peer, report: !!extra?.report })
      if (!extra?.quiet && !extra?.stored) await appendBotTurn(paths, request.botId, { role: 'user', text: request.message, at: new Date().toISOString() })
      const tools = async (): Promise<AgentTool[]> => [...team.tools(channel, kit, () => undefined), ...(extra?.peer ? await team.asking(channel) : [])]
      const use = async (name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => JSON.parse(await (await tools()).find(tool => tool.name === name)!.run(args, { task: request.message })) as Record<string, unknown>
      team.tools(channel, kit, () => undefined)
      openFollowUps(channel)
      const out = await Promise.race([script({ bot, request, extra, nth, use, heard: () => takeFollowUps(channel), stopped: control.signal }), new Promise<never>((_, reject) => control.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))]).finally(() => closeFollowUps(channel))
      outcomes.set(channel, out)
      if (out?.asked && out.answer.trim()) await appendBotTurn(paths, request.botId, { role: 'assistant', text: out.answer, at: new Date().toISOString() })
    },
    closing: () => closed,
    pageDown,
    heardBy: async (item, spoke) => rooms.heardBy?.(item, spoke),
    outcome: channel => { const out = outcomes.get(channel); outcomes.delete(channel); return out },
    abort: channel => { aborts.get(channel)?.abort(); void team.stop(channel) },
    stop: async () => false,
    broadcast: event => { events.push(event) },
    remember: async () => undefined,
    notify: task => { void team.settled(task) },
    deliver: async (channel, text, _asked, key, _files, allowed, _resend, room, replace) => {
      const at = placeOf(channel)!, where = room?.id ?? at.room, by = room ? { id: at.botId, name: nameOf(at.botId) } : undefined
      const added = (await putTurn(paths, where, { role: 'assistant', text, at: new Date().toISOString(), ...(key ? { key } : {}), ...(by ? { by, ...(room?.turn ? { turn: room.turn } : {}) } : {}) }, allowed, replace)).stored
      return added || !replace && !!(key && await keptTurn(paths, where, key))
    },
    peer: { state: (job, part, state) => team.peerState(job, part, state), back: (job, part, back) => team.peerBack(job, part, back), stop: async (channel, running, task) => { if (running) aborts.get(channel)?.abort(); if (task) await team.stop(channel, task) } },
  })
  team.reportTo((channel, id) => { void tasks.report(id, channel) })
  handlers.clear()
  tasks.register()
  const chat = (to: string, message: string, attachments?: string[]) => tasks.chat({ engineId: '', botId: bots[to]!.id, channel: botChannel(bots[to]!.id), message, history: [], ...(attachments ? { attachments } : {}) })
  const room = async (name: string): Promise<string[]> => (await readBotTranscript(paths, bots[name]!.id)).map(turn => turn.card ? `card:${turn.card.words}:${turn.card.fate ?? 'open'}` : turn.sent ? `→${turn.sent.to?.name ?? 'helpers'}:${turn.sent.state}` : `${turn.role === 'user' ? turn.by ? `${turn.by.name}>` : '나>' : ''}${turn.text}`)
  const jobs = async (name: string): Promise<DelegatedTask[]> => (await listTasks(paths)).filter(task => task.botId === bots[name]!.id)
  const use = async (name: string, tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => JSON.parse(await team.tools(botChannel(bots[name]!.id), kit, () => undefined).find(one => one.name === tool)!.run(args, { task: '' })) as Record<string, unknown>
  const stop = (name: string): Promise<boolean> => tasks.stopChannel(botChannel(bots[name]!.id))
  const idle = (): Promise<void> => vi.waitFor(async () => { if (tasks.activeChannels().length || (await openItems(paths)).length) throw new Error('still working') })
  return { paths, bots, team, tasks, rooms, events, turns, chat, room, jobs, use, stop, idle, quit: () => { closed = true }, call: (name: string, ...args: unknown[]) => handlers.get(name)!({}, ...args) }
}
