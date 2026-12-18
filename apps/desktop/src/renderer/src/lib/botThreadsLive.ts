import { api } from '../api.js'
import { botChannel, botOfChannel, createBotThreads, toMessage } from './botThreads.js'
import { webPane } from './webPane.js'
import { runsIn } from './sentTurn.js'

export const botThreads = createBotThreads()
const pendingReloads = new Set<string>()
const partBusy = new Set<string>()
const changedWhileBusy = new Set<string>()

const readQueue = (id: string) => api.queueList(id).then(waiting => botThreads.setWaiting(id, waiting)).catch(() => undefined)

const reloadFromDisk = (id: string) => {
  const seenBefore = botThreads.thread(id).doneSeen
  void readQueue(id)
  return api
    .botTranscript(id)
    .then((turns) => botThreads.load(id, turns, seenBefore))
    .catch(() => undefined)
}

export const loadEarlierTurns = (id: string, beforeCommit?: () => void) =>
  botThreads.loadEarlier(id, (bot, before, limit) => api.botTranscriptPage(bot, before, limit), beforeCommit)

export async function loadBotThread(id: string): Promise<void> {
  let seenBefore: number
  do {
    seenBefore = botThreads.thread(id).doneSeen
    botThreads.load(id, await api.botTranscript(id), seenBefore)
  } while (!botThreads.thread(id).loaded)
  const active = await api.chatActive().catch(() => [] as string[])
  const tasks = await api.tasksList().catch(() => [])
  const jobs = await (api.roomJobs?.(id) ?? Promise.resolve({ jobs: [] })).catch(() => ({ jobs: [] }))
  const running = runsIn(jobs, id)
  if (!botThreads.thread(id).stopped && botThreads.thread(id).doneSeen === seenBefore && (running || active.includes(botChannel(id)))) {
    if (running) {
      botThreads.handleEvent({ type: 'bot:working', channel: botChannel(id), working: true })
      partBusy.add(id)
    }
    else botThreads.adopt(id)
    if (!running && tasks.some(task => task.botId === id && ['running', 'queued'].includes(task.state)))
      botThreads.handleEvent({ type: 'bot:working', channel: botChannel(id), working: true })
  }
  await readQueue(id)
}

api.onEvent((event) => {
  if (event.type === 'inbox:changed') {
    if (botThreads.getSnapshot().threads[event.botId]) void (botThreads.thread(event.botId).busy ? readQueue(event.botId) : reloadFromDisk(event.botId))
    return
  }
  if (event.type === 'bot:quick') {
    const { draft, attachments } = botThreads.thread(event.botId)
    botThreads.begin(event.botId, event.message, event.attachments)
    botThreads.setDraft(event.botId, draft)
    botThreads.setAttachments(event.botId, attachments)
    return
  }
  if (event.type === 'bot:scheduled') {
    botThreads.begin(event.botId, event.message, [], true)
    return
  }
  if (event.type === 'bot:quiet') {
    botThreads.quiet(event.botId)
    return
  }
  if (event.type === 'bot:continue') {
    botThreads.carryOn(event.botId)
    return
  }
  if (event.type === 'routine:chat') {
    botThreads.fresh(event.botId)
    botThreads.begin(event.botId, event.message)
    return
  }
  webPane.handleEvent(event)
  const before = 'channel' in event && event.channel ? botThreads.thread(botOfChannel(event.channel)) : undefined
  const adoptedBefore = before?.adopted
  const busyBefore = before?.busy
  const handled = botThreads.handleEvent(event)
  if (handled) {
    const now = botThreads.thread(handled)
    const adoptedDone = event.type === 'chat:done' && !!adoptedBefore
    if (adoptedDone && now.taskWorking) pendingReloads.add(handled)
    if (event.type === 'bot:working' && event.working && !busyBefore && now.busy) partBusy.add(handled)
    const released = event.type === 'bot:working' && !event.working && (event.guest || (pendingReloads.delete(handled) || partBusy.delete(handled)) && !now.stopped) && !now.busy
    const changed = !now.busy && !now.stopped && changedWhileBusy.delete(handled)
    if (adoptedDone || released || changed) void reloadFromDisk(handled)
    return
  }
  if (event.type === 'room:changed' && event.room && botThreads.getSnapshot().threads[event.room]) {
    const id = event.room
    if (!botThreads.thread(id).busy) { void reloadFromDisk(id); return }
    changedWhileBusy.add(id)
    void api.botTranscript(id).then(turns => {
      for (const turn of turns) if (turn.key) botThreads.put(id, toMessage(turn))
    }).catch(() => undefined)
  }
  if (event.type === 'chat:done' || event.type === 'chat:error') {
    const id = botOfChannel(event.channel)
    if (!id || !botThreads.getSnapshot().threads[id]) return
    botThreads.noteDone(id)
    if (botThreads.thread(id).stopped) {
      return
    }
    void reloadFromDisk(id)
  }
})
