import type { ChatAttachmentDto, EngramApi } from '../../../shared/types.js'
import { botChannel, type BotThreadsStore } from './botThreads.js'
import { ATTACHMENT_MAX_COUNT, type AttachmentRefusal } from '../../../shared/attachments.js'
import { t } from '../i18n.js'

export const refusalText = (refused: readonly { name: string; why: AttachmentRefusal }[]): string =>
  refused.map(one => t('composer.refusedFile', { name: one.name, why: one.why === 'count' ? t('composer.attachLimit', { count: ATTACHMENT_MAX_COUNT }) : t(`composer.refused.${one.why}`) })).join(' · ')

export function carriedThrough(before: string, after: string, held: readonly boolean[]): boolean[] {
  let start = 0, end = 0
  while (start < before.length && start < after.length && before[start] === after[start]) start++
  while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++
  return [...held.slice(0, start), ...Array<boolean>(after.length - start - end).fill(false), ...held.slice(before.length - end)]
}

export const withoutHeld = (text: string, held: readonly boolean[]): string => text.split('').filter((_, at) => !held[at]).join('')

export function chatMessage(draft: string, attachments: ChatAttachmentDto[]): string {
  return [draft.trim(), attachments.length ? `Attached: ${attachments.map(one => one.name).join(', ')}` : ''].filter(Boolean).join('\n\n')
}

export function putDraftBack(store: BotThreadsStore, botId: string, draft: string, attachments: readonly ChatAttachmentDto[]): void {
  const now = store.thread(botId), typed = !!now.draft || now.attachments.length > 0
  store.setAttachments(botId, [...attachments, ...now.attachments.filter(one => !attachments.some(kept => kept.id === one.id))])
  store.setDraft(botId, [draft, now.draft].filter(Boolean).join('\n'), !typed)
}

type ChatApi = Pick<EngramApi, 'chatSend' | 'chatSay' | 'onEvent'> & Partial<Pick<EngramApi, 'chatAbort'>>

export async function sendFriendMessage(api: Pick<EngramApi, 'roomSend'>, store: BotThreadsStore, room: string, draft: string, attachments: readonly ChatAttachmentDto[]): Promise<void> {
  store.setDraft(room, '')
  store.setAttachments(room, [])
  if (!await api.roomSend(room, draft, attachments.map(one => one.id)).catch(() => false)) putDraftBack(store, room, draft, attachments)
}

export async function sendBotMessage(api: ChatApi, store: BotThreadsStore, botId: string, draft: string, attachments: ChatAttachmentDto[] = []): Promise<void> {
  const said = chatMessage(draft, attachments)
  if (!said) return
  const re = store.thread(botId).reply
  if (!store.thread(botId).busy) return sendNow(api, store, botId, draft, attachments, re)
  const stopCount = store.thread(botId).stopCount, ids = attachments.map(file => file.id)
  store.noteUser(botId, said, ids, !attachments.length, re)
  if (store.thread(botId).draft.trim() === draft.trim()) store.setDraft(botId, '')
  if (attachments.length) store.setAttachments(botId, [])
  const answer = await api.chatSay(botChannel(botId), said, ids, ...re ? [re] : []).catch((): Awaited<ReturnType<ChatApi['chatSay']>> => ({ ok: false }))
  if (store.thread(botId).stopCount !== stopCount) { if (!answer.ok && !answer.action) putDraftBack(store, botId, draft, attachments); return }
  if (answer.action === 'stop') { store.stop(botId, answer.reply ?? '', answer.reply); await api.chatAbort?.(botChannel(botId)).catch(() => undefined); store.stopEnded(botId); return }
  if (answer.inbox) store.seatUser(botId, said, answer.inbox, answer.waits === true)
  if (answer.ok) return
  await api.chatSend({ engineId: '', message: said, history: [], attachments: ids, channel: botChannel(botId), botId, ...(re ? { re } : {}) }).catch(() => putDraftBack(store, botId, draft, attachments))
}

export async function resendFailed(api: ChatApi, store: BotThreadsStore, botId: string): Promise<void> {
  const asks = store.failedAsks(botId).map(ask => {
    const files = ask.attachments.map(id => ({ id, name: id.slice(37), size: 0 }))
    const suffix = chatMessage('', files)
    return { files, draft: suffix && ask.text.endsWith(suffix) ? ask.text.slice(0, -suffix.length).trim() : ask.text }
  })
  if (asks.length) await sendBotMessage(api, store, botId, asks.map(ask => ask.draft).filter(Boolean).join('\n\n'), asks.flatMap(ask => ask.files))
}

async function sendNow(api: ChatApi, store: BotThreadsStore, botId: string, draft: string, attachments: ChatAttachmentDto[], re: string | undefined): Promise<void> {
  const message = chatMessage(draft, attachments)
  const ids = attachments.map(one => one.id)
  const again = !!store.thread(botId).restored
  const history = store.begin(botId, message, ids, false, re), turn = store.thread(botId).turn
  let settled = false
  const putBack = () => {
    if (!again) putDraftBack(store, botId, draft, attachments)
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
    await api.chatSend({ engineId: '', message, history, attachments: ids, channel, botId, ...(turn ? { turn } : {}), ...(re ? { re } : {}) })
  } catch (cause) { fail(cause instanceof Error ? cause.message : String(cause)) }
  finally { unsubscribe() }
}
