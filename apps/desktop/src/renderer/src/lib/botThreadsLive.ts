import { api } from '../api.js'
import { botChannel, botOfChannel, createBotThreads } from './botThreads.js'
import { webPane } from './webPane.js'
import { flushQueuedBotMessages } from './attachments.js'

export const botThreads = createBotThreads()
const pendingReloads = new Set<string>()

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
  if (!botThreads.thread(id).stopped && active.includes(botChannel(id)) && botThreads.thread(id).doneSeen === seenBefore) {
    botThreads.adopt(id)
    if (tasks.some(task => task.botId === id && ['running', 'queued'].includes(task.state)))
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
    void reloadFromDisk(event.botId)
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
  const adoptedBefore = 'channel' in event && event.channel ? botThreads.thread(botOfChannel(event.channel)).adopted : false
  const handled = botThreads.handleEvent(event)
  if (handled) {
    if (event.type === 'chat:done' && adoptedBefore) {
      if (botThreads.thread(handled).taskWorking) pendingReloads.add(handled)
      void reloadFromDisk(handled).then(() => flushQueuedBotMessages(api, botThreads, handled))
    }
    if (event.type === 'bot:working' && !event.working && pendingReloads.delete(handled) && !botThreads.thread(handled).stopped)
      void reloadFromDisk(handled).then(() => flushQueuedBotMessages(api, botThreads, handled))
    else if ((event.type === 'chat:done' && !adoptedBefore) || (event.type === 'bot:working' && !event.working))
      void flushQueuedBotMessages(api, botThreads, handled)
    return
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
