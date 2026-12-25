import { botChannel, placeOf, roomOfChannel } from '../../../shared/place.js'
import type { ChatAttachmentDto, ChatTurnDto, EngramEvent } from '../../../shared/types.js'
import { askOrder } from './transcriptOrder.js'

export interface BotMessage extends ChatTurnDto {
  streaming?: boolean
  error?: boolean
  errorKind?: string
  provider?: string
}


export interface BotThread {
  turn?: string | undefined
  waiting: string[]
  messages: BotMessage[]
  loaded: boolean
  busy: boolean
  taskWorking?: boolean
  guest?: boolean
  lane?: string
  awaitingModel?: boolean
  workLines: string[]
  speakers?: Readonly<Record<string, SpeakerWork>>
  draft: string
  reply?: string | undefined
  restored?: boolean
  attachments: ChatAttachmentDto[]
  adopted: boolean
  stopped: boolean
  stopCount?: number
  stopping?: string | true
  startedAt: number | null
  doneSeen: number
  older: number; cursor: number; pageDone: boolean; pageLoading: boolean
  window: string[]; coverage: string[]; unseenAppend: number
}

export interface SpeakerWork { lines: string[]; awaiting: boolean }

interface BotThreadsSnapshot {
  selectedId: string | null
  threads: Readonly<Record<string, BotThread>>
}

export type BotThreadsStore = ReturnType<typeof createBotThreads>

const EMPTY: BotThread = { waiting: [], messages: [], loaded: false, busy: false, workLines: [], draft: '', attachments: [], adopted: false, stopped: false, startedAt: null, doneSeen: 0, older: 0, cursor: 0, pageDone: false, pageLoading: false, window: [], coverage: [], unseenAppend: 0 }
const WORK_LINES_KEPT = 64
const TRANSCRIPT_CAP = 400
const PAGE_SIZE = 100

type PageRead = (id: string, before: number, limit: number) => Promise<ChatTurnDto[]>

const identity = (turn: { role: string; at?: string; text: string }): string => `${turn.role}\n${turn.at ?? ''}\n${turn.text}`

const sameWords = (one: { text: string; attachments?: string[] }, other: { text: string; attachments?: string[] }): boolean => one.text === other.text && (one.attachments ?? []).join('\n') === (other.attachments ?? []).join('\n')

export const toMessage = (turn: ChatTurnDto): BotMessage => ({ role: turn.role, text: turn.text, ...(turn.id ? { id: turn.id } : {}), ...(turn.at ? { at: turn.at } : {}), ...(turn.attachments?.length ? { attachments: turn.attachments } : {}), ...(turn.scheduled ? { scheduled: true } : {}), ...(turn.aside ? { aside: true } : {}), ...(turn.inbox ? { inbox: turn.inbox } : {}), ...(turn.unresolved ? { unresolved: true } : {}), ...(turn.progress ? { progress: true } : {}), ...(turn.work ? { work: turn.work } : {}), ...(turn.evidence ? { evidence: turn.evidence } : {}), ...(turn.files?.length ? { files: turn.files } : {}), ...(turn.error ? { error: true, ...(turn.errorKind ? { errorKind: turn.errorKind } : {}), ...(turn.provider ? { provider: turn.provider } : {}) } : {}), ...(turn.by ? { by: turn.by } : {}), ...(turn.re ? { re: turn.re } : {}), ...(turn.options?.length ? { options: turn.options } : {}), ...(turn.turn ? { turn: turn.turn } : {}), ...(turn.key ? { key: turn.key } : {}), ...(turn.job ? { job: turn.job } : {}), ...(turn.part ? { part: turn.part } : {}), ...(turn.sent ? { sent: turn.sent } : {}), ...(turn.event ? { event: turn.event } : {}), ...(turn.card ? { card: turn.card } : {}), ...(turn.heard ? { heard: turn.heard } : {}) })

function alignAt(coverage: string[], next: string[]): number {
  for (let start = 0; start < coverage.length; start++) {
    let same = coverage[start] === next[0]
    for (let i = 1; start + i < coverage.length && i < next.length && same; i++) same = coverage[start + i] === next[i]
    if (same) return start
  }
  return -1
}

export function failedTurnAsks(list: readonly BotMessage[], at: number): BotMessage[] {
  const failure = list[at], above = list[at - 1]
  const asks = failure?.turn ? list.filter(m => m.role === 'user' && m.turn === failure.turn) : above?.role === 'user' && !above.aside ? [above] : []
  const words = asks.map(m => m.text).filter(Boolean).join('\n\n'), files = asks.flatMap(m => m.attachments ?? []).join('\n')
  return list.slice(at + 1).some(m => m.role === 'user' && !m.by && m.text === words && (m.attachments ?? []).join('\n') === files) ? [] : asks
}

export { botChannel }

export function botOfChannel(channel: string): string | null {
  return roomOfChannel(channel) ?? null
}

function streamingAt(list: BotMessage[]): number {
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i]
    if (m && m.role === 'assistant' && m.streaming && !m.by) return i
  }
  return -1
}

const stamp = (): string => new Date().toISOString()
const opening = (by?: BotMessage['by']): BotMessage => ({ role: 'assistant', text: '', streaming: true, at: stamp(), ...(by ? { by } : {}) })

function seated(list: BotMessage[]): BotMessage[] {
  let at = list.length
  while (at > 0 && list[at - 1]!.role === 'user') at--
  if (at < list.length) at++
  return [...list.slice(0, at), opening(), ...list.slice(at)]
}

const asidesEnd = (list: BotMessage[], at: number): number => { let to = at + 1; while (list[to]?.aside) to++; return to }
function underAsides(list: BotMessage[], at: number): BotMessage[] {
  const to = asidesEnd(list, at)
  return to === at + 1 ? list : [...list.slice(0, at), ...list.slice(at + 1, to), list[at]!, ...list.slice(to)]
}

const lined = (message: BotMessage): string | undefined => message.inbox ?? (message.key?.startsWith('inbox:') ? message.key.slice('inbox:'.length) : undefined)
function lineUp(list: BotMessage[], from: number, said: BotMessage): BotMessage[] {
  const rest = list.filter((_, at) => at !== from), live = streamingAt(rest), inbox = lined(said) ?? ''
  if (said.aside && live < 0) return list.map((one, at) => at === from ? said : one)
  let start = from, end = rest.length
  if (said.aside) {
    const under = !!rest[live]!.text.trim()
    start = under ? live + 1 : live
    end = under ? asidesEnd(rest, live) : live
    if (!under) while (rest[start - 1]?.aside) start--
  }
  const later = rest.findIndex((one, at) => at >= start && at < end && one.role === 'user' && !one.aside === !said.aside && (lined(one) ?? '~') > inbox)
  const at = later < 0 ? end : later
  return [...rest.slice(0, at), said, ...rest.slice(at)]
}

function pendingTail(list: BotMessage[]): BotMessage[] {
  const at = streamingAt(list)
  if (at < 0) return []
  const before = list[at - 1]
  return before && before.role === 'user' ? list.slice(at - 1) : list.slice(at)
}

type Spoken = Extract<EngramEvent, { type: 'chat:token' | 'chat:first' | 'chat:done' | 'chat:error' }> & { by: NonNullable<BotMessage['by']> }
const storedKey = (list: BotMessage[], key: string | undefined): boolean => !!key && list.some(m => !m.streaming && m.key === key)

function spoken(list: BotMessage[], event: Spoken): BotMessage[] {
  let at = list.length - 1
  while (at >= 0 && !(list[at]!.streaming && list[at]!.by?.id === event.by.id)) at--
  const row = list[at]
  const next = [...list]
  if (event.type === 'chat:error') return [...(row ? [...next.slice(0, at), ...next.slice(at + 1)] : next), { role: 'assistant', text: event.message, at: stamp(), error: true, by: event.by, ...(event.provider ? { provider: event.provider } : {}) }]
  if (event.type === 'chat:done') {
    if (!event.text.trim() || storedKey(next, event.key)) return next.filter((_, i) => i !== at)
    const kept = event.key ? { key: event.key } : {}
    if (row) return next.map((m, i) => i === at ? { ...m, ...kept, text: event.text, streaming: false } : m)
    return next.some(m => m.by?.id === event.by.id && m.text === event.text) ? next : [...next, { role: 'assistant', text: event.text, at: stamp(), by: event.by, ...kept }]
  }
  if (event.type === 'chat:first') {
    if (storedKey(next, event.key)) return row ? next.map((m, i) => i === at ? { ...m, text: '' } : m) : [...next, opening(event.by)]
    const kept: BotMessage = { role: 'assistant', text: event.text, at: stamp(), id: event.id, key: event.key, by: event.by }
    return [...(row ? [...next.slice(0, at), kept, ...next.slice(at + 1)] : [...next, kept]), opening(event.by)]
  }
  if (event.reset) return row ? next.map((m, i) => i === at ? { ...m, text: '' } : m) : next
  if (!row) return [...next, { role: 'assistant', text: event.text, at: stamp(), streaming: true, by: event.by }]
  next[at] = { ...row, text: row.text + event.text }
  return next
}

export function createBotThreads(initialSelected: string | null = null) {
  let snapshot: BotThreadsSnapshot = { selectedId: initialSelected, threads: {} }
  let queueSerial = 0
  let pageSerial = 0
  const pageTokens = new Map<string, number>()
  const listeners = new Set<() => void>()
  const emit = () => {
    for (const listener of listeners) listener()
  }
  const soon = (run: () => void): number => setTimeout(run, 80) as unknown as number
  const cancel = (handle: number): void => clearTimeout(handle)
  let framed = 0
  const emitSoon = () => {
    if (framed) return
    framed = soon(() => {
      framed = 0
      emit()
    })
  }
  const thread = (id: string | null): BotThread => (id ? (snapshot.threads[id] ?? EMPTY) : EMPTY)
  const patch = (id: string, next: Partial<BotThread>, soon = false) => {
    snapshot = { ...snapshot, threads: { ...snapshot.threads, [id]: { ...thread(id), ...next } } }
    if (soon) emitSoon()
    else {
      if (framed) {
        cancel(framed)
        framed = 0
      }
      emit()
    }
  }
  const settle = (id: string, messages: BotMessage[], extra: Partial<BotThread> = {}) =>
    patch(id, { busy: !!thread(id).taskWorking, adopted: false, workLines: [], startedAt: thread(id).taskWorking ? thread(id).startedAt : null, messages, doneSeen: thread(id).doneSeen + 1, turn: undefined, ...extra })
  const fail = (id: string, text: string, kind?: string, provider?: string) => {
    const kept = thread(id).messages.filter((m) => !(m.role === 'assistant' && m.streaming))
    const earlier = kept.at(-1)?.error ? kept.at(-1)! : undefined
    const turn = thread(id).turn
    const said: BotMessage = { role: 'assistant', text: text || earlier?.text || '', at: stamp(), error: true, ...(turn ? { turn } : {}), ...(kind ?? earlier?.errorKind ? { errorKind: kind ?? earlier?.errorKind } : {}), ...(provider ?? earlier?.provider ? { provider: provider ?? earlier?.provider } : {}) }
    settle(id, [...(earlier ? kept.slice(0, -1) : kept), said])
  }

  const draftListeners = new Set<() => void>()
  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    subscribeDraft(listener: () => void): () => void {
      draftListeners.add(listener)
      return () => { draftListeners.delete(listener) }
    },
    getSnapshot: (): BotThreadsSnapshot => snapshot,
    thread,
    setWaiting(id: string, waiting: readonly string[]): void {
      if (thread(id).waiting.join('\n') !== waiting.join('\n')) patch(id, { waiting: [...waiting] })
    },
    anyBusy: (): boolean => Object.values(snapshot.threads).some((one) => one.busy),
    select(id: string | null): void {
      if (id === snapshot.selectedId) return
      snapshot = { ...snapshot, selectedId: id }
      emit()
    },
    fresh(id: string): void {
      pageTokens.delete(id)
      patch(id, { ...EMPTY, loaded: true, pageDone: true, doneSeen: thread(id).doneSeen + 1 })
    },
    load(id: string, turns: ChatTurnDto[], seenDone?: number): void {
      const current = thread(id)
      if (seenDone !== undefined && seenDone !== current.doneSeen) return
      const waits = (turn: ChatTurnDto): boolean => !!turn.inbox && !turn.aside
      if (current.stopped && current.loaded && current.stopping && !turns.some(turn => turn.id === current.stopping)) return
      turns = [...turns.filter(turn => !waits(turn)), ...turns.filter(waits)]
      const stored = new Map(turns.flatMap(turn => turn.key ? [[turn.key, turn] as const] : []))
      const tail = current.busy ? pendingTail(current.messages).map(message => message.key && stored.has(message.key) ? toMessage(stored.get(message.key)!) : message) : []
      const speaking = current.stopped ? [] : current.messages.flatMap((message, at) => message.streaming && message.by && !tail.includes(message) ? [{ message, after: current.messages.slice(0, at).filter(one => !one.streaming).at(-1) }] : [])
      const last = turns.at(-1)
      const asked: ChatTurnDto[] = []
      for (let at = turns.length - 2; at >= 0 && turns[at]!.role === 'user'; at--) asked.push(turns[at]!)
      let shown = askOrder(turns)
      if (tail[0]?.role === 'user' && last?.role === 'assistant' && asked.some(turn => sameWords(turn, tail[0]!)) && turns.length >= current.messages.length) tail.length = 0
      else {
        const live = new Set(tail.flatMap(message => message.key ? [message.key] : []))
        shown = shown.filter(turn => !turn.key || !live.has(turn.key))
        let cut = shown.length
        for (let at = tail.length - 1; at >= 0 && cut > 0; at--) {
          if (tail[at]!.role !== 'user') continue
          if (shown[cut - 1]!.role !== 'user' || !sameWords(shown[cut - 1]!, tail[at]!)) break
          tail[at] = toMessage(shown[--cut]!)
        }
        shown = shown.slice(0, cut)
      }
      const window = turns.map(identity), fromDisk: BotMessage[] = []
      let firstShown: string | undefined
      for (const turn of shown) { fromDisk.push(toMessage(turn)); firstShown ??= identity(turn) }
      const start = current.older > 0 && window.length ? alignAt(current.coverage, window) : -1
      const keep = start >= 0 && firstShown !== undefined ? current.messages.findIndex((message, at) => at >= current.older && identity(message) === firstShown) : -1
      const arrived = window.length - (current.coverage.length - start)
      const paging: Partial<BotThread> = keep >= 0
        ? { cursor: current.cursor + Math.max(0, arrived - current.unseenAppend), coverage: [...current.coverage.slice(0, start), ...window], unseenAppend: 0 }
        : { older: 0, cursor: turns.length, pageDone: turns.length < TRANSCRIPT_CAP, coverage: window, unseenAppend: 0 }
      if (paging.cursor !== current.cursor || window.length !== current.window.length || window.some((one, at) => one !== current.window[at])) {
        pageTokens.delete(id)
        paging.pageLoading = false
      }
      const drawn = [...(keep >= 0 ? current.messages.slice(0, keep) : []), ...fromDisk]
      const placed = new Set<BotMessage>()
      for (const { message, after } of speaking) {
        const found = after ? drawn.map(one => !placed.has(one) && (one.id && after.id ? one.id === after.id : one.role === after.role && sameWords(one, after))).lastIndexOf(true) : -1
        let at = found < 0 ? drawn.length : found + 1
        while (at < drawn.length && placed.has(drawn[at]!)) at++
        drawn.splice(at, 0, message)
        placed.add(message)
      }
      patch(id, { messages: [...drawn, ...tail], loaded: true, window, ...paging })
    },
    async loadEarlier(id: string, read: PageRead, beforeCommit?: () => void): Promise<number> {
      const start = thread(id)
      if (!snapshot.threads[id] || !start.loaded || start.pageDone || start.pageLoading) return 0
      const token = ++pageSerial, before = start.cursor
      pageTokens.set(id, token)
      patch(id, { pageLoading: true })
      const page = await read(id, before, PAGE_SIZE).catch(() => null)
      if (!page) { if (pageTokens.get(id) === token && pageTokens.delete(id)) patch(id, { pageLoading: false }); return 0 }
      const current = thread(id)
      if (!snapshot.threads[id] || pageTokens.get(id) !== token || current.cursor !== before) return 0
      pageTokens.delete(id)
      const overlap = page.length ? current.coverage.indexOf(identity(page[page.length - 1]!)) + 1 : 0
      let fits = overlap <= page.length
      for (let at = 0; at < overlap && fits; at++) fits = identity(page[page.length - overlap + at]!) === current.coverage[at]
      if (!fits) { patch(id, { pageLoading: false }); return 0 }
      const had = new Set(current.messages.map(identity))
      const fresh = page.slice(0, page.length - overlap), seen = fresh.map(identity)
      const late: ChatTurnDto[] = []
      const ordered = askOrder(fresh, late)
      const added: BotMessage[] = []
      for (const turn of ordered) {
        if (!had.has(identity(turn))) { had.add(identity(turn)); added.push(toMessage(turn)) }
      }
      const waiting = late.filter(turn => !had.has(identity(turn))).map(toMessage), moved = waiting.length
      const rest: BotMessage[] = []
      let open = true
      for (const message of current.messages) {
        if (open && message.role === 'user') { open = false; rest.push(...waiting.splice(0)) }
        rest.push(message)
        if (open && waiting.length && message.role === 'assistant' && !message.progress) rest.push(waiting.shift()!)
      }
      rest.push(...waiting)
      if (added.length + moved) beforeCommit?.()
      patch(id, { messages: [...added, ...rest], older: current.older + added.length + moved, cursor: before + page.length, pageDone: page.length < PAGE_SIZE, pageLoading: false, coverage: [...seen, ...current.coverage], unseenAppend: current.unseenAppend + overlap })
      return added.length + moved
    },
    setDraft(id: string, draft: string, restored = false): void {
      const current = thread(id)
      if (current.draft === draft && !!current.restored === restored) return
      snapshot = { ...snapshot, threads: { ...snapshot.threads, [id]: { ...current, draft, restored } } }
      for (const listener of draftListeners) listener()
    },
    setAttachments(id: string, attachments: ChatAttachmentDto[]): void {
      const changed = thread(id).attachments.map(one => one.id).join('\n') !== attachments.map(one => one.id).join('\n')
      patch(id, { attachments, ...(changed && thread(id).restored ? { restored: false } : {}) })
      if (changed) for (const listener of draftListeners) listener()
    },
    put(id: string, message: BotMessage): void {
      const messages = thread(id).messages, keyed = message.key ? messages.findIndex(one => one.key === message.key) : -1
      const taken = lined(message)
      const at = keyed < 0 && message.role === 'user' && taken ? messages.map(one => one.role === 'user' && !one.key && sameWords(one, message) && (!one.inbox || one.inbox === taken)).lastIndexOf(true) : keyed
      const live = streamingAt(messages), joins = at >= 0 && message.role === 'user' && !!message.aside && !messages[at]!.aside
      patch(id, { messages: joins ? lineUp(messages, at, message) : at >= 0 ? messages.map((one, index) => index === at ? message : one) : live < 0 ? [...messages, message] : [...messages.slice(0, live), message, ...messages.slice(live)] })
    },
    forget(id: string): void {
      pageTokens.delete(id)
      const rest = Object.fromEntries(Object.entries(snapshot.threads).filter(([key]) => key !== id))
      snapshot = { ...snapshot, threads: rest, selectedId: snapshot.selectedId === id ? null : snapshot.selectedId }
      emit()
    },
    replyTo(id: string, re: string | undefined): void {
      if (thread(id).reply !== re) patch(id, { reply: re })
    },
    begin(id: string, message: string, attachments: string[] = [], scheduled = false, re?: string): ChatTurnDto[] {
      const current = thread(id), turn = `t-${Date.now().toString(36)}-${++queueSerial}`
      const history = current.messages
        .filter((m) => !m.streaming && !m.error && !m.progress)
        .map((m) => ({ role: m.role, text: m.text, ...(m.attachments?.length ? { attachments: m.attachments } : {}) }))
      patch(id, {
        busy: true,
        awaitingModel: false,
        adopted: false,
        stopped: false,
        startedAt: Date.now(),
        workLines: [],
        turn,
        ...(scheduled ? {} : { draft: '', attachments: [], restored: false, reply: undefined }),
        messages: [...current.messages, { role: 'user' as const, text: message, at: stamp(), turn, ...(attachments.length ? { attachments } : {}), ...(scheduled ? { scheduled: true } : {}), ...(re ? { re } : {}) }, opening()],
      })
      return history
    },
    carryOn(id: string): void {
      const current = thread(id)
      if (streamingAt(current.messages) >= 0) return
      patch(id, { busy: true, awaitingModel: false, adopted: false, stopped: false, startedAt: Date.now(), workLines: [], messages: [...current.messages, opening()] })
    },
    adopt(id: string): void {
      const current = thread(id)
      if (current.busy) return
      patch(id, {
        busy: true,
        adopted: true,
        stopped: false,
        startedAt: Date.now(),
        messages: seated(current.messages),
      })
    },
    quiet(id: string): void {
      const { messages, turn } = thread(id)
      const ask = messages.findIndex(m => m.role === 'user' && m.scheduled && !!turn && m.turn === turn)
      const from = ask < 0 ? streamingAt(messages) : ask
      settle(id, messages.filter((m, at) => at !== ask && !(from >= 0 && at >= from && m.role === 'assistant' && !m.by && (m.streaming || m.progress))))
    },
    noteDone(id: string): void {
      patch(id, { doneSeen: thread(id).doneSeen + 1 })
    },
    fail,
    failedAsks(id: string, failure?: BotMessage): { text: string; attachments: string[] }[] {
      const { messages, busy } = thread(id)
      const at = failure ? messages.indexOf(failure) : messages.length - 1
      if (busy || !messages[at]?.error) return []
      return failedTurnAsks(messages, at).map(m => ({ text: m.text, attachments: m.attachments ?? [] }))
    },
    noteUser(id: string, text: string, attachments: string[] = [], absorbed = false, re?: string): void {
      const current = thread(id), open = current.busy && absorbed ? streamingAt(current.messages) : -1
      const at = open >= 0 && current.messages[open]!.text.trim() ? asidesEnd(current.messages, open) : open
      const said: BotMessage = { role: 'user', text, at: stamp(), ...(attachments.length ? { attachments } : {}), ...(at >= 0 ? { aside: true } : {}), ...(current.busy && current.turn ? { turn: current.turn } : {}), ...(re ? { re } : {}) }
      const messages: BotMessage[] = at >= 0 ? [...current.messages.slice(0, at), said, ...current.messages.slice(at)] : [...current.messages, said]
      if (current.busy && streamingAt(messages) < 0) messages.push(opening())
      patch(id, { messages, reply: undefined })
    },
    seatUser(id: string, text: string, inbox: string, waits: boolean, attachments: string[] = []): void {
      const messages = [...thread(id).messages]
      let from = -1
      for (let i = messages.length - 1; i >= 0 && from < 0; i--) if (messages[i]!.role === 'user' && (messages[i]!.inbox === inbox || sameWords(messages[i]!, { text, attachments }) && !messages[i]!.inbox)) from = i
      if (from < 0) return
      const said = { ...messages[from]!, inbox }
      if (waits) delete said.aside
      messages[from] = said
      patch(id, { messages: waits ? lineUp(messages, from, said) : messages, ...(waits ? { waiting: [...thread(id).waiting, inbox] } : {}) })
    },
    noteWork(id: string, line: string): void {
      const current = thread(id)
      if (!current.busy) return
      patch(id, { workLines: [...current.workLines.slice(1 - WORK_LINES_KEPT), line] })
    },
    stop(id: string, fallback: string, marker?: string): string {
      const current = thread(id), at = streamingAt(current.messages)
      const cut = !!marker && at >= 0 && !!current.messages[at]!.text.trim()
      settle(
        id,
        cut
          ? [...current.messages.slice(0, at), { ...current.messages[at]!, streaming: false }, ...current.messages.slice(at + 1), { role: 'assistant' as const, text: marker!, at: stamp() }]
          : at >= 0 && !current.messages[at]!.text ? [...current.messages.slice(0, at), ...current.messages.slice(at + 1), { ...current.messages[at]!, streaming: false, text: fallback }]
          : current.messages.some(m => m.role === 'assistant' && m.streaming && !m.by) ? current.messages.map((m) => (m.role === 'assistant' && m.streaming && !m.by ? { ...m, streaming: false, text: m.text || fallback } : m))
          : [...current.messages.filter(m => !m.streaming || m.text).map(m => m.streaming ? { ...m, streaming: false } : m), { role: 'assistant' as const, text: fallback, at: stamp() }],
        { busy: false, taskWorking: false, awaitingModel: false, speakers: {}, startedAt: null, stopped: true, stopping: true, stopCount: (current.stopCount ?? 0) + 1, waiting: [] },
      )
      return cut ? marker! : fallback
    },
    stopEnded(id: string): void {
      if (thread(id).stopping === true) patch(id, { stopping: undefined })
    },
    handleEvent(event: EngramEvent): string | null {
      if (!('channel' in event) || !event.channel) return null
      const at = placeOf(event.channel)
      if (!at) return null
      const id = at.room
      if (at.botId !== at.room && thread(id).lane !== at.channel) patch(id, { lane: at.channel })
      const current = thread(id)
      const by = 'by' in event && event.by ? event.by : at.botId !== at.room ? { id: at.botId, name: '' } : undefined
      if (event.type === 'bot:working') {
        if (at.botId !== at.room) return null
        if (current.stopped && event.working) return id
        if (event.guest && (event.working ? current.busy && !current.guest : !current.guest)) return id
        patch(id, {
          guest: event.working && !!event.guest,
          taskWorking: event.working, busy: event.working,
          startedAt: event.working ? current.startedAt ?? Date.now() : null,
          doneSeen: current.doneSeen + 1,
          ...(event.working && !current.busy ? { adopted: true, messages: seated(current.messages) } : {}),
          ...(!event.working ? { workLines: [], speakers: {}, messages: current.messages.filter(m => !m.streaming || m.text).map(m => m.by ? m : { ...m, streaming: false }) } : {}),
        })
        return id
      }
      if ((event.type === 'chat:token' || event.type === 'chat:first' || event.type === 'chat:done' || event.type === 'chat:error') && by) {
        const ended = event.type === 'chat:done' || event.type === 'chat:error'
        patch(id, { messages: spoken(current.messages, { ...event, by }), ...ended && current.speakers?.[by.id] ? { speakers: Object.fromEntries(Object.entries(current.speakers).filter(([who]) => who !== by.id)) } : {} }, event.type === 'chat:token' && current.messages.some(row => row.streaming && row.by?.id === by.id && row.text.trim()))
        return id
      }
      if ((event.type === 'bot:step' || event.type === 'bot:observed') && at.botId !== at.room) {
        const held = current.speakers?.[at.botId] ?? { lines: [], awaiting: false }
        patch(id, { speakers: { ...current.speakers, [at.botId]: event.type === 'bot:step' ? { lines: [...held.lines.slice(1 - WORK_LINES_KEPT), event.line], awaiting: false } : { ...held, awaiting: true } } }, true)
        return id
      }
      if (event.type === 'chat:done' && event.stop && current.stopping === true) patch(id, { stopping: event.stop })
      if (!current.busy) return null
      if (event.type === 'bot:observed') {
        patch(id, { awaitingModel: true })
        return id
      }
      if (event.type === 'bot:step') {
        patch(id, { awaitingModel: false, workLines: [...current.workLines.slice(1 - WORK_LINES_KEPT), event.line] }, true)
        return id
      }
      if (event.type === 'chat:first') {
        const at = streamingAt(current.messages), next = [...current.messages]
        const kept: BotMessage = { role: 'assistant', text: event.text, at: stamp(), id: event.id, key: event.key }
        if (storedKey(next, event.key)) {
          if (at < 0) next.push(opening())
          else next[at] = { ...next[at]!, text: '' }
        }
        else if (at < 0) next.push(kept, opening())
        else { next[at] = kept; next.splice(asidesEnd(next, at), 0, opening()) }
        patch(id, { messages: next })
        return id
      }
      if (event.type === 'chat:token') {
        const at = streamingAt(current.messages)
        if (at < 0) return id
        const next = [...current.messages]
        if (event.reset) {
          next[at] = { ...next[at]!, text: '' }
          patch(id, { messages: underAsides(next, at) }, true)
          return id
        }
        const showing = !!next[at]!.text.trim()
        next[at] = { ...next[at]!, text: next[at]!.text + event.text }
        patch(id, { messages: next }, showing)
        return id
      }
      if (event.type === 'chat:done') {
        const kept = storedKey(current.messages, event.key), at = kept ? -1 : streamingAt(current.messages), next = current.messages.filter(m => !kept || !m.streaming || !!m.by)
        if (at >= 0) next[at] = { ...next[at]!, text: event.text || next[at]!.text, streaming: false, ...(event.id ? { id: event.id } : {}), ...(event.key ? { key: event.key } : {}), ...(event.evidence ? { evidence: event.evidence } : {}), ...(event.files?.length ? { files: event.files } : {}), ...(event.options?.length ? { options: event.options } : {}) }
        settle(id, at >= 0 ? underAsides(next, at) : next)
        return id
      }
      if (event.type === 'chat:error') {
        fail(id, event.message, event.kind, event.provider)
        return id
      }
      return null
    },
  }
}
