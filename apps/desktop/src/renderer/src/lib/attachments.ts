import type { ChatAttachmentDto, EngramApi } from '../../../shared/types.js'
import { botChannel, type BotThreadsStore } from './botThreads.js'
import { threadLang, threadT } from './threadLang.js'

export function chatMessage(draft: string, attachments: ChatAttachmentDto[]): string {
  return [draft.trim(), attachments.length ? `Attached: ${attachments.map(one => one.name).join(', ')}` : ''].filter(Boolean).join('\n\n')
}

type ChatApi = Pick<EngramApi, 'chatSend' | 'onEvent'> & Partial<Pick<EngramApi, 'chatActive' | 'chatAbort' | 'chatSay' | 'chatQueued'>>
const active = new WeakMap<BotThreadsStore, Set<string>>()
const draining = new WeakMap<BotThreadsStore, Set<string>>()
const seats = (map: WeakMap<BotThreadsStore, Set<string>>, store: BotThreadsStore) => { let set = map.get(store); if (!set) { set = new Set(); map.set(store, set) } return set }

const shownCounts = new WeakMap<object, number>()
const bubbleCount = (store: BotThreadsStore, botId: string, text: string) => store.thread(botId).messages.filter(one => one.role === 'user' && one.text === text).length
function enqueueShown(store: BotThreadsStore, botId: string, draft: string, attachments: ChatAttachmentDto[]): void {
  store.enqueue(botId, draft, attachments, true)
  const item = store.thread(botId).queued.at(-1)
  if (item) shownCounts.set(item, bubbleCount(store, botId, chatMessage(draft, attachments)))
}

const queueWatches = new WeakMap<BotThreadsStore, () => void>()
function watchQueue(api: ChatApi, store: BotThreadsStore): void {
  if (!api.chatQueued || queueWatches.has(store)) return
  const sent = new Map<string, boolean>()
  const report = () => {
    const threads = store.getSnapshot().threads
    for (const id of new Set([...sent.keys(), ...Object.keys(threads)])) {
      const pending = !!threads[id]?.queued.length || seats(draining, store).has(id)
      if (sent.get(id) === pending) continue
      sent.set(id, pending)
      void api.chatQueued!(id, pending).catch(() => sent.delete(id))
    }
  }
  queueWatches.set(store, report)
  store.subscribe(report)
  report()
}

export async function flushQueuedBotMessages(api: ChatApi, store: BotThreadsStore, botId: string): Promise<void> {
  watchQueue(api, store)
  const current = store.thread(botId)
  if (current.busy || !current.queued.length || seats(active, store).has(botId) || seats(draining, store).has(botId)) return
  seats(draining, store).add(botId)
  let retry = false
  try {
    if (api.chatActive && (await api.chatActive()).includes(botChannel(botId))) {
      retry = true
      return
    }
    if (store.thread(botId).busy) return
    const message = store.takeQueued(botId)
    if (!message) return
    const still = !!message.shown && bubbleCount(store, botId, chatMessage(message.draft, message.attachments)) >= (shownCounts.get(message) ?? Infinity)
    await sendNow(api, store, botId, message.draft, message.attachments, true, still)
  } catch {}
  finally { seats(draining, store).delete(botId); queueWatches.get(store)?.(); if (!store.thread(botId).busy && store.thread(botId).queued.length) setTimeout(() => void flushQueuedBotMessages(api, store, botId), retry ? 500 : 0) }
}

export async function sendBotMessage(api: ChatApi, store: BotThreadsStore, botId: string, draft: string, attachments: ChatAttachmentDto[] = [], choiceSource?: 'picked'): Promise<void> {
  watchQueue(api, store)
  if (!chatMessage(draft, attachments)) return
  if (store.thread(botId).busy) {
    const stopCount = store.thread(botId).stopCount
    const said = chatMessage(draft, attachments)
    const words = threadT(threadLang(store.thread(botId).messages))
    const joins = !attachments.length && !!api.chatSay
    store.noteUser(botId, said, attachments.map(file => file.id), joins)
    if (store.thread(botId).draft.trim() === draft.trim()) store.setDraft(botId, '')
    if (attachments.length || !api.chatSay) {
      if (attachments.length) store.setAttachments(botId, [])
      store.noteWork(botId, `said: ${words('aside.next')}`)
      enqueueShown(store, botId, draft, attachments)
      return
    }
    const answer = await api.chatSay(botChannel(botId), draft.trim()).catch(() => ({ ok: false as const }))
    if (store.thread(botId).stopCount !== stopCount) return
    if (!answer.ok) {
      store.sinkUser(botId, said)
      store.noteWork(botId, `said: ${words('aside.next')}`)
      enqueueShown(store, botId, draft, [])
      void flushQueuedBotMessages(api, store, botId)
      return
    }
    if (answer.action === 'stop' && store.thread(botId).busy) { store.stop(botId, answer.reply ?? '', answer.reply); await api.chatAbort?.(botChannel(botId)).catch(() => undefined); return }
    void flushQueuedBotMessages(api, store, botId)
    return
  }
  if (store.thread(botId).queued.length || seats(active, store).has(botId) || seats(draining, store).has(botId)) {
    store.noteUser(botId, chatMessage(draft, attachments), attachments.map(file => file.id))
    if (store.thread(botId).draft.trim() === draft.trim()) store.setDraft(botId, '')
    if (attachments.length) store.setAttachments(botId, [])
    enqueueShown(store, botId, draft, attachments)
    void flushQueuedBotMessages(api, store, botId)
    return
  }
  await sendNow(api, store, botId, draft, attachments, false, false, choiceSource)
}

export async function resendFailed(api: ChatApi, store: BotThreadsStore, botId: string): Promise<void> {
  const asks = store.failedAsks(botId).map(ask => {
    const files = ask.attachments.map(id => ({ id, name: id.slice(37), size: 0 }))
    const suffix = chatMessage('', files)
    return { files, draft: suffix && ask.text.endsWith(suffix) ? ask.text.slice(0, -suffix.length).trim() : ask.text }
  })
  if (asks.length) await sendBotMessage(api, store, botId, asks.map(ask => ask.draft).filter(Boolean).join('\n\n'), asks.flatMap(ask => ask.files))
}

async function sendNow(api: ChatApi, store: BotThreadsStore, botId: string, draft: string, attachments: ChatAttachmentDto[], queued = false, shown = false, choiceSource?: 'picked'): Promise<void> {
  const message = chatMessage(draft, attachments)
  seats(active, store).add(botId)
  const ids = attachments.map(one => one.id)
  const again = !!store.thread(botId).restored
  const nextDraft = store.thread(botId).draft
  const nextFiles = store.thread(botId).attachments
  const history = store.begin(botId, message, ids, false, shown, choiceSource), turn = store.thread(botId).turn
  if (queued) { store.setDraft(botId, nextDraft); store.setAttachments(botId, nextFiles) }
  let settled = false
  const putBack = () => {
    if (!again && !store.thread(botId).draft && !store.thread(botId).attachments.length) { store.setAttachments(botId, attachments); store.setDraft(botId, draft, true) }
  }
  const fail = (reason: string) => {
    if (settled) return
    settled = true
    if (store.thread(botId).busy) store.fail(botId, reason)
    putBack()
  }
  const channel = botChannel(botId)
  const unsubscribe = api.onEvent(event => {
    if (event.type === 'chat:done' && event.channel === channel) { if (event.resend && !settled) putBack(); settled = true }
    else if (event.type === 'chat:error' && event.channel === channel) fail(event.message)
  })
  try {
    await api.chatSend({ engineId: '', message, history, attachments: ids, channel, botId, ...(turn ? { turn } : {}), ...(choiceSource ? { choiceSource } : {}) })
  } catch (cause) { fail(cause instanceof Error ? cause.message : String(cause)) }
  finally { unsubscribe(); seats(active, store).delete(botId); void flushQueuedBotMessages(api, store, botId) }
}
