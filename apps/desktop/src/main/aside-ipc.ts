import { conversationProgress } from './conversation-progress.js'
import { ipcMain } from 'electron'
import { appendBotTurn, readBotTranscript, wordsToRead, type InboxItem, type VaultPaths } from 'core'
import type { ChatRequestDto } from '../shared/types.js'
import type { Accepted } from './task-runner.js'
import { tapBroadcast } from './engine-health.js'
import { flog } from './flog.js'
import { asides, STEER_CAP, turnGoals, turnIds, workSoFar } from './turn-state.js'
import { stopAsked, stopLineIn } from './locale/stop-words.js'
import { botOfPlace, roomOfChannel } from '../shared/place.js'
import { turnId } from './chat-request.js'


interface AsideIpcDeps {
  paths: VaultPaths
  busy(channel: string): boolean
  reading(channel: string): boolean
  running(channel: string): Pick<InboxItem, 'kind' | 'room'> | undefined
  accept(request: ChatRequestDto, aside: boolean): Promise<Accepted>
  read(botId: string, id: string): Promise<void>
  followUp(channel: string, text: string): Promise<boolean>
  talk?(channel: string, text: string, attachments: string[], re?: string): Promise<boolean>
  stop?(channel: string, said: string): Promise<void>
}
type Said = { ok: boolean; reply?: string; action?: 'stop'; inbox?: string; waits?: boolean }

let stopListening: (() => void) | undefined

export function registerAsideIpc(deps: AsideIpcDeps): (channel: unknown, text: unknown, files?: unknown, replied?: unknown) => Promise<Said> {
  ipcMain.removeHandler('chat:say')
  stopListening?.()
  const progress = conversationProgress()
  stopListening = tapBroadcast((event) => {
    progress.observe(event)
    if (event.type === 'bot:step') workSoFar.set(event.channel, [...(workSoFar.get(event.channel) ?? []).slice(-29), event.line])
  })
  const stops = new Map<string, number>()
  const sayChain = new Map<string, Promise<unknown>>()
  const handed = new Set<string>()
  const say = async (channel: unknown, text: unknown, files?: unknown, replied?: unknown): Promise<Said> => {
    const attachments = Array.isArray(files) ? files.filter((one): one is string => typeof one === 'string') : []
    if (typeof channel !== 'string' || !channel.startsWith('bot-') || typeof text !== 'string' || (!text.trim() && !attachments.length) || text.length > STEER_CAP) return { ok: false }
    const re = turnId(replied) ? replied : undefined
    const busy = deps.busy(channel)
    if (busy && deps.stop && !attachments.length && stopAsked(text)) {
      stops.set(channel, (stops.get(channel) ?? 0) + 1)
      const reply = stopLineIn([text, turnGoals.get(channel) ?? '', ...(await readBotTranscript(deps.paths, roomOfChannel(channel) ?? '', 6).catch(() => [])).map(turn => turn.text)])
      await appendBotTurn(deps.paths, roomOfChannel(channel) ?? '', { role: 'user', text: text.trim(), at: new Date().toISOString(), aside: true })
      setImmediate(() => { void deps.stop!(channel, reply).catch(error => flog('aside', error)) })
      return { ok: true, action: 'stop', reply }
    }
    if (await deps.talk?.(channel, text.trim(), attachments, re)) return { ok: true }
    const queued = (sayChain.get(channel) ?? Promise.resolve()).then(() => store(channel, text.trim(), attachments, re))
    sayChain.set(channel, queued.catch(() => undefined))
    return (await queued).said
  }
  ipcMain.handle('chat:say', (_e, channel: unknown, text: unknown, files: unknown, replied: unknown) => say(channel, text, files, replied))
  const store = async (channel: string, said: string, attachments: string[], re: string | undefined): Promise<{ said: Said | Promise<Said> }> => {
    const botId = botOfPlace(channel) ?? ''
    const now = deps.running(channel), injects = !attachments.length && !now?.room && deps.reading(channel), steers = injects && now?.kind === 'user'
    const turn = steers ? turnIds.get(channel) : undefined, stopsBefore = stops.get(channel) ?? 0
    const accepted = await deps.accept({ engineId: '', botId, channel, message: said, history: [], ...(attachments.length ? { attachments } : {}), ...(turn ? { turn } : {}), ...(re ? { re } : {}) }, steers)
    if (!accepted.id) return { said: { ok: !accepted.queued } }
    const id = accepted.id
    const unread: Said = { ok: true, inbox: id, ...(accepted.queued && !steers ? { waits: true } : {}) }
    const reads = (): boolean => deps.reading(channel) && (stops.get(channel) ?? 0) === stopsBefore
    if (!accepted.queued || !injects || !reads()) return { said: unread }
    const words = (await wordsToRead(deps.paths, botId, steers ? { turn } : undefined)).filter(item => !handed.has(item.id))
    if (!reads()) return { said: unread }
    const read = Promise.all(words.map(async item => {
      handed.add(item.id)
      asides.set(channel, [...(asides.get(channel) ?? []), { role: 'user', text: item.text }])
      try { if (await deps.followUp(channel, item.text)) await deps.read(botId, item.id).catch(error => flog('aside', error)) }
      finally { handed.delete(item.id) }
    }))
    if (steers) return { said: read.then(() => unread) }
    read.catch(error => flog('aside', error))
    return { said: unread }
  }
  return say
}
