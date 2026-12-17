import { roomOfChannel, workChannel } from '../shared/place.js'
import { listTasks, readBotTranscript, updateTask, type VaultPaths } from 'core'
import { stopTurn } from './conversation-progress.js'
import { stopLineIn } from './locale/stop-words.js'
import { flog } from './flog.js'

export interface StopWork {
  ends(channel?: string): Promise<void>[]
  channels(): string[]
  goal(channel: string): string | undefined
  abort(channel?: string): void
  halt(channel: string): Promise<boolean | void>
}

const LIVE = ['queued', 'running', 'waiting']
export const liveJobs = async (paths: VaultPaths) => (await listTasks(paths).catch(() => [])).filter(task => LIVE.includes(task.state))

export function stopper(paths: VaultPaths, work: StopWork): (channel?: string) => Promise<void> {
  const stopping = new Map<string, Promise<void>>()
  const once = (key: string, stop: () => Promise<void>): Promise<void> => {
    const running = stopping.get(key)
    if (running) return running
    const next = stop().finally(() => stopping.delete(key))
    stopping.set(key, next)
    return next
  }
  const jobs = async (): Promise<string[]> => (await liveJobs(paths)).map(workChannel)
  const room = (channel: string): Promise<void> => once(channel, async () => {
    const ends = work.ends(channel)
    const goal = work.goal(channel)
    const listed = liveJobs(paths)
    const halted = work.halt(channel)
    work.abort(channel)
    const held = (await listed).filter(task => workChannel(task) === channel).map(task => task.id)
    const live = (await halted) === true || ends.length > 0 || held.length > 0
    await Promise.all(ends)
    if (!live) return
    const room = roomOfChannel(channel), transcript = room ? await readBotTranscript(paths, room, 6).catch(() => []) : []
    const line = stopLineIn([goal ?? '', ...transcript.map(turn => turn.text)])
    if (await stopTurn(paths, channel, line)) return
    for (const id of held) if ((await updateTask(paths, id, task => { if (task.state === 'stopped') task.unshown = line }).catch(error => { flog('chat-stop', error) }))?.state === 'stopped') return
  })
  const every = (): Promise<void> => once('', async () => {
    await Promise.all([...new Set([...work.channels(), ...await jobs()])].map(room))
    work.abort()
    await Promise.all(work.ends())
  })
  return channel => channel ? room(channel) : every()
}
