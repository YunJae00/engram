import { api } from '../api.js'
import { botChannel, botOfChannel, createBotThreads, toMessage } from './botThreads.js'
import { webPane } from './webPane.js'
import { flushQueuedBotMessages } from './attachments.js'

export const botThreads = createBotThreads()
const pendingReloads = new Set<string>()
const partBusy = new Set<string>()

const reloadFromDisk = (id: string) => {
  const seenBefore = botThreads.thread(id).doneSeen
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
  const running = jobs.jobs.some(job => job.parts.some(part => part.receiver?.id === id && part.state === 'running'))
  if (!botThreads.thread(id).stopped && botThreads.thread(id).doneSeen === seenBefore && (running || active.includes(botChannel(id)))) {
    if (running) {
      botThreads.handleEvent({ type: 'bot:working', channel: botChannel(id), working: true })
      partBusy.add(id)
    }
    else botThreads.adopt(id)
    if (!running && tasks.some(task => task.botId === id && ['running', 'queued'].includes(task.state)))
      botThreads.handleEvent({ type: 'bot:working', channel: botChannel(id), working: true })
  }
  void flushQueuedBotMessages(api, botThreads, id)
}

api.onEvent((event) => {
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
    if (event.type === 'chat:done' && adoptedBefore) {
      if (botThreads.thread(handled).taskWorking) pendingReloads.add(handled)
      void reloadFromDisk(handled).then(() => flushQueuedBotMessages(api, botThreads, handled))
    }
    if (event.type === 'bot:working' && event.working && !busyBefore && botThreads.thread(handled).busy) partBusy.add(handled)
    if (event.type === 'bot:working' && !event.working && (pendingReloads.delete(handled) || partBusy.delete(handled)) && !botThreads.thread(handled).stopped)
      void reloadFromDisk(handled).then(() => flushQueuedBotMessages(api, botThreads, handled))
    else if ((event.type === 'chat:done' && !adoptedBefore) || (event.type === 'bot:working' && !event.working))
      void flushQueuedBotMessages(api, botThreads, handled)
    return
  }
  if (event.type === 'room:changed' && event.room && botThreads.getSnapshot().threads[event.room]) {
    const id = event.room
    if (!botThreads.thread(id).busy) { void reloadFromDisk(id); return }
    void api.botTranscript(id).then(turns => {
      for (const turn of turns) if (turn.sent && turn.key && !botThreads.thread(id).messages.some(message => message.key === turn.key)) botThreads.append(id, toMessage(turn))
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
