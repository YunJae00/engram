import { listTasks, readBotTranscript, updateTask, type VaultPaths } from 'core'
import { stopTurn } from './conversation-progress.js'
import { stopLine } from './aside-ipc.js'
import { closingLang } from './task-closing.js'
import { flog } from './flog.js'

export interface StopWork {
  ends(channel?: string): Promise<void>[]
  channels(): string[]
  goal(channel: string): string | undefined
  abort(channel?: string): void
  halt(channel: string): Promise<void>
}

const LIVE = ['queued', 'running', 'waiting']

export function stopper(paths: VaultPaths, work: StopWork): (channel?: string) => Promise<void> {
  const stopping = new Map<string, Promise<void>>()
  const once = (key: string, stop: () => Promise<void>): Promise<void> => {
    const running = stopping.get(key)
    if (running) return running
    const next = stop().finally(() => stopping.delete(key))
    stopping.set(key, next)
    return next
  }
  const liveJobs = async () => (await listTasks(paths).catch(() => [])).filter(task => LIVE.includes(task.state))
  const jobs = async (): Promise<string[]> => (await liveJobs()).map(task => `bot-${task.botId}`)
  const room = (channel: string): Promise<void> => once(channel, async () => {
    const ends = work.ends(channel)
    const goal = work.goal(channel)
    const listed = liveJobs()
    const halted = work.halt(channel)
    work.abort(channel)
    const held = (await listed).filter(task => `bot-${task.botId}` === channel).map(task => task.id)
    const live = ends.length > 0 || held.length > 0
    await halted
    await Promise.all(ends)
    if (!live) return
    const transcript = channel.startsWith('bot-') ? await readBotTranscript(paths, channel.slice(4), 6).catch(() => []) : []
    const line = stopLine(closingLang(transcript, goal ?? '') === 'ko')
    if (await stopTurn(paths, channel, line)) return
    for (const id of held) if ((await updateTask(paths, id, task => { if (task.state === 'stopped') { task.unshown = line; task.unshownKind = 'stop' } }).catch(error => { flog('chat-stop', error) }))?.state === 'stopped') return
  })
  const every = (): Promise<void> => once('', async () => {
    await Promise.all([...new Set([...work.channels(), ...await jobs()])].map(room))
    work.abort()
    await Promise.all(work.ends())
  })
  return channel => channel ? room(channel) : every()
}
