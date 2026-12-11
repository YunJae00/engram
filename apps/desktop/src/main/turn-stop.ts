import { listTasks, readBotTranscript, type VaultPaths } from 'core'
import { stopTurn } from './conversation-progress.js'
import { stopLine } from './aside-ipc.js'
import { closingLang } from './task-closing.js'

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
  const jobs = async (): Promise<string[]> => (await listTasks(paths).catch(() => [])).filter(task => LIVE.includes(task.state)).map(task => `bot-${task.botId}`)
  const room = (channel: string): Promise<void> => once(channel, async () => {
    const ends = work.ends(channel)
    const goal = work.goal(channel)
    const live = ends.length > 0 || (await jobs()).includes(channel)
    work.abort(channel)
    await work.halt(channel)
    await Promise.all(ends)
    if (!live) return
    const transcript = channel.startsWith('bot-') ? await readBotTranscript(paths, channel.slice(4), 6).catch(() => []) : []
    await stopTurn(paths, channel, stopLine(closingLang(transcript, goal ?? '') === 'ko'))
  })
  const every = (): Promise<void> => once('', async () => {
    await Promise.all([...new Set([...work.channels(), ...await jobs()])].map(room))
    work.abort()
    await Promise.all(work.ends())
  })
  return channel => channel ? room(channel) : every()
}
