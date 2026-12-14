import { randomBytes, randomUUID } from 'node:crypto'
import type { Guarded } from './friend-exchange.js'
import { fingerprint, signedBy, type Identity } from './friends.js'

export interface Channel {
  readonly binding: string
  readonly remote: string
  send(frame: string): void
  listen(onFrame: (frame: string) => void, onClose: () => void): void
  close(): void
}

export interface Invitation { offer: string; open(answer: string): Promise<Channel | 'unreachable'>; drop(): void }

export interface Transport {
  invite(): Promise<Invitation>
  accept(offer: string): Promise<{ answer: string; channel: Promise<Channel | 'unreachable'> } | 'unreachable'>
  again(saved: string): Promise<Channel | 'unreachable'>
  standby(saved: string): void
  next(channel: Channel): string
  incoming(listener: (channel: Channel) => void): void
}

export const FRAME_BYTES = 65_536, HELLO_MS = 5_000, REPLY_MS = 10_000, QUESTION_CHARS = 8_000, ANSWER_CHARS = 16_000, PIECE_CHARS = 10_000, JOINED_BYTES = 1_572_864, JOIN_MS = 30_000
const HELLO_TAG = 'engram-friend-hello-1'
const KEPT_TASKS = 200

export function channelEnd(binding: string, remote: string, out: (frame: string) => void, shut: () => void): { channel: Channel; deliver(frame: string): void; ended(): void } {
  const waiting: string[] = []
  let onFrame: ((frame: string) => void) | undefined, onClose: (() => void) | undefined, open = true
  const ended = () => { if (!open) return; open = false; onClose?.() }
  return {
    channel: {
      binding, remote,
      send: frame => { if (open) out(frame) },
      listen: (frame, close) => { onFrame = frame; onClose = close; for (const one of waiting.splice(0)) frame(one); if (!open) close() },
      close: () => { if (!open) return; shut(); ended() },
    },
    deliver: frame => { if (!open) return; if (onFrame) onFrame(frame); else waiting.push(frame) },
    ended,
  }
}

export type Refusal = Guarded | 'not_text' | 'declined' | 'no_answer' | 'file_refused'
export interface FriendFile { name: string; bytes: Buffer }
export type Outcome = { answer: string } | { refused: Refusal }
export interface TaskView { id: string; state: string; answer?: string; refused?: string }
export interface Session {
  readonly id: string
  readonly remote: string
  send(message: { id: string; text: string; files?: readonly FriendFile[]; bot?: string }): Promise<TaskView>
  card(card: unknown): void
  wait(taskId: string, onWaiting?: () => void): Promise<TaskView>
  envelope(envelope: unknown): Promise<'delivered' | 'old' | 'failed'>
  close(): void
  readonly closed: Promise<void>
}

export const A2A = {
  send: 'SendMessage', get: 'GetTask', card: 'Card', envelope: 'Envelope',
  user: 'ROLE_USER', agent: 'ROLE_AGENT',
  working: 'TASK_STATE_WORKING', completed: 'TASK_STATE_COMPLETED', rejected: 'TASK_STATE_REJECTED',
  final: ['TASK_STATE_COMPLETED', 'TASK_STATE_FAILED', 'TASK_STATE_CANCELED', 'TASK_STATE_REJECTED'],
  notFound: -32001, notTaken: -32002, notSupported: -32005, noMethod: -32601, badParams: -32602,
} as const

export interface Part { text?: string; data?: { reason?: string }; raw?: string; filename?: string }
export interface Status { state: string; message?: { messageId: string; role: string; parts: Part[] }; timestamp: string }
export interface Task { id: string; contextId: string; status: Status }
export interface Served { tasks: Map<string, Task>; byMessage: Map<string, Task>; out?: (frame: string) => void }
export function servedMemory(): (friend: string) => Served {
  const all = new Map<string, Served>()
  return friend => all.get(friend) ?? all.set(friend, { tasks: new Map(), byMessage: new Map() }).get(friend)!
}

const view = (task: Task): TaskView => {
  const part = task.status.message?.parts[0]
  return { id: task.id, state: task.status.state, ...typeof part?.text === 'string' ? { answer: part.text } : {}, ...typeof part?.data?.reason === 'string' ? { refused: part.data.reason } : {} }
}

const statusOf = (outcome: Outcome | 'waiting' | undefined): Status => {
  const timestamp = new Date().toISOString()
  if (!outcome) return { state: A2A.working, timestamp }
  if (outcome === 'waiting') return { state: A2A.working, message: { messageId: randomUUID(), role: A2A.agent, parts: [{ data: { reason: outcome } }] }, timestamp }
  const part: Part = 'answer' in outcome ? { text: outcome.answer } : { data: { reason: outcome.refused } }
  return { state: 'answer' in outcome ? A2A.completed : A2A.rejected, message: { messageId: randomUUID(), role: A2A.agent, parts: [part] }, timestamp }
}

const parse = (frame: string): Record<string, unknown> | undefined => {
  try { const value = JSON.parse(frame) as unknown; return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined } catch { return undefined }
}

export interface Opened { id: string; key: string; session: Session }

export type Serve = (from: string, text: string, waiting: () => void, files: FriendFile[], bot?: string) => Promise<Outcome>

export function openSession(channel: Channel, me: Identity, expected: (id: string) => boolean, allowed: (address: string) => boolean, serve: Serve, ms = HELLO_MS, memory = servedMemory(), heard: (from: string, card: unknown) => void = () => {}, envelope?: (from: string, value: unknown) => Promise<void>): Promise<Opened | undefined> {
  if (!allowed(channel.remote)) { channel.close(); return Promise.resolve(undefined) }
  const nonce = randomBytes(32).toString('base64url')
  let theirs: { key: string; nonce: string } | undefined, proven = false, accepted = false
  let endClosed = () => {}
  const closed = new Promise<void>(done => { endClosed = done })
  let result: (opened: Opened | undefined) => void = () => {}
  const done = new Promise<Opened | undefined>(resolve => { result = resolve })
  const fail = () => { clearTimeout(timer); channel.close(); result(undefined) }
  const timer = setTimeout(fail, ms)
  const proof = (key: string, own: string, other: string) => [HELLO_TAG, channel.binding, own, other, key].join('\n')

  const tasks = new Map<string, Task>()
  const mine = () => memory(fingerprint(theirs!.key))
  const out = (frame: string) => channel.send(frame)
  const calls = new Map<number, (value: Record<string, unknown>) => void>()
  const watchers = new Map<string, (task: Task) => void>()
  let lastCall = 0
  const put = (frame: string) => {
    if (Buffer.byteLength(frame) <= FRAME_BYTES) return channel.send(frame)
    const id = randomUUID(), of = Math.ceil(frame.length / PIECE_CHARS)
    for (let n = 0; n < of; n++) channel.send(JSON.stringify({ piece: { id, n, of, data: frame.slice(n * PIECE_CHARS, (n + 1) * PIECE_CHARS) } }))
  }
  const joining = new Map<string, { parts: string[]; got: number; timer: NodeJS.Timeout }>()
  let joined = 0
  const reply = (id: unknown, body: Record<string, unknown>) => put(JSON.stringify({ jsonrpc: '2.0', id, ...body }))
  const keep = (messageId: string, task: Task) => {
    const { tasks: kept, byMessage } = mine()
    kept.set(task.id, task); byMessage.set(messageId, task)
    if (kept.size > KEPT_TASKS) { const [oldest] = kept.keys(); kept.delete(oldest!); for (const [key, one] of byMessage) if (one.id === oldest) byMessage.delete(key) }
  }

  const request = (frame: Record<string, unknown>) => {
    const { id, method } = frame, params = frame['params'] as Record<string, unknown> | undefined
    if (method === A2A.card && id === undefined) return heard(fingerprint(theirs!.key), params?.['card'])
    if (method === A2A.envelope && envelope) return void envelope(fingerprint(theirs!.key), params?.['envelope']).then(() => reply(id, { result: { ok: true } }), () => reply(id, { error: { code: A2A.notTaken, message: 'Not taken' } }))
    if (method === A2A.get) {
      const task = mine().tasks.get(String(params?.['id']))
      return reply(id, task ? { result: { task } } : { error: { code: A2A.notFound, message: 'Task not found' } })
    }
    if (method !== A2A.send) return reply(id, { error: { code: A2A.noMethod, message: 'Method not found' } })
    const message = params?.['message'] as { messageId?: unknown; parts?: Part[]; metadata?: { bot?: unknown } } | undefined
    if (typeof message?.messageId !== 'string' || !Array.isArray(message.parts)) return reply(id, { error: { code: A2A.badParams, message: 'Invalid params' } })
    const known = mine().byMessage.get(message.messageId)
    if (known) return reply(id, { result: { task: known } })
    const [first, ...rest] = message.parts
    const files = rest.every(part => typeof part?.raw === 'string' && typeof part.filename === 'string' && part.text === undefined && part.data === undefined) ? rest.map(part => ({ name: part.filename!, bytes: Buffer.from(part.raw!, 'base64') })) : undefined
    const text = typeof first?.text === 'string' && files ? first.text : undefined
    const task: Task = { id: randomUUID(), contextId: randomUUID(), status: statusOf(text === undefined ? { refused: 'not_text' } : undefined) }
    keep(message.messageId, task)
    reply(id, { result: { task } })
    if (text === undefined) return
    const served = mine()
    const push = () => served.out?.(JSON.stringify({ jsonrpc: '2.0', id, result: { statusUpdate: { taskId: task.id, contextId: task.contextId, status: task.status } } }))
    const bot = message.metadata?.bot
    void serve(fingerprint(theirs!.key), text, () => { task.status = statusOf('waiting'); push() }, files!, typeof bot === 'string' ? bot : undefined).catch((): Outcome => ({ refused: 'not_shared' })).then(outcome => {
      task.status = statusOf('answer' in outcome && outcome.answer.length > ANSWER_CHARS ? { refused: 'too_long' } : outcome)
      push()
    })
  }

  const response = (frame: Record<string, unknown>) => {
    const body = frame['result'] as { task?: Task; statusUpdate?: { taskId: string; status: Status } } | undefined
    if (body?.statusUpdate) {
      const task = tasks.get(body.statusUpdate.taskId)
      if (task) { task.status = body.statusUpdate.status; watchers.get(task.id)?.(task) }
      return
    }
    calls.get(Number(frame['id']))?.(frame)
    calls.delete(Number(frame['id']))
  }

  const exchange = (method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> => new Promise((resolve, reject) => {
    const id = ++lastCall, silent = setTimeout(() => channel.close(), REPLY_MS)
    calls.set(id, frame => { clearTimeout(silent); resolve(frame) })
    void closed.then(() => { clearTimeout(silent); if (calls.delete(id)) reject(new Error('closed')) })
    put(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
  })
  const call = async (method: string, params: Record<string, unknown>): Promise<Task> => {
    const frame = await exchange(method, params)
    const task = (frame['result'] as { task?: Task } | undefined)?.task
    if (!task) throw new Error(String((frame['error'] as { message?: string } | undefined)?.message ?? 'No task'))
    tasks.set(task.id, task)
    return task
  }

  const session: Session = {
    id: '', remote: channel.remote, closed,
    close: () => channel.close(),
    send: async message => view(await call(A2A.send, { message: { messageId: message.id, role: A2A.user, parts: [{ text: message.text }, ...(message.files ?? []).map(file => ({ raw: file.bytes.toString('base64'), filename: file.name }))], ...message.bot ? { metadata: { bot: message.bot } } : {} } })),
    card: card => put(JSON.stringify({ jsonrpc: '2.0', method: A2A.card, params: { card } })),
    envelope: async value => {
      const frame = await exchange(A2A.envelope, { envelope: value }).catch(() => undefined)
      const code = (frame?.['error'] as { code?: unknown } | undefined)?.code
      return (frame?.['result'] as { ok?: unknown } | undefined)?.ok === true ? 'delivered' : code === A2A.noMethod ? 'old' : 'failed'
    },
    wait: async (taskId, onWaiting) => {
      const task = await call(A2A.get, { id: taskId })
      if (A2A.final.includes(task.status.state as never)) return view(task)
      if (view(task).refused === 'waiting') onWaiting?.()
      return new Promise<TaskView>((resolve, reject) => {
        watchers.set(task.id, current => { if (A2A.final.includes(current.status.state as never)) { watchers.delete(task.id); resolve(view(current)) } else if (view(current).refused === 'waiting') onWaiting?.() })
        void closed.then(() => { if (watchers.delete(task.id)) reject(new Error('closed')) })
      })
    },
  }

  const helloFrame = (frame: Record<string, unknown>) => {
    const said = frame['hello'] as { key?: unknown; nonce?: unknown } | undefined
    if (!theirs) {
      if (typeof said?.key !== 'string' || typeof said.nonce !== 'string' || Buffer.from(said.key, 'base64url').length !== 32 || !expected(fingerprint(said.key))) return fail()
      theirs = { key: said.key, nonce: said.nonce }
      return channel.send(JSON.stringify({ proof: me.sign(proof(me.key, nonce, theirs.nonce)) }))
    }
    if (!proven) {
      if (typeof frame['proof'] !== 'string' || !signedBy(theirs.key, proof(theirs.key, theirs.nonce, nonce), frame['proof'])) return fail()
      proven = true
      return channel.send(JSON.stringify({ ok: true }))
    }
    if (frame['ok'] !== true) return fail()
    accepted = true
    clearTimeout(timer)
    mine().out = out
    result({ id: fingerprint(theirs.key), key: theirs.key, session: { ...session, id: fingerprint(theirs.key) } })
  }

  channel.send(JSON.stringify({ hello: { key: me.key, nonce } }))
  const piece = (one: unknown) => {
    const { id, n, of, data } = (one ?? {}) as { id?: unknown; n?: unknown; of?: unknown; data?: unknown }
    if (typeof id !== 'string' || typeof data !== 'string' || !Number.isInteger(n) || !Number.isInteger(of) || (n as number) < 0 || (n as number) >= (of as number)) return channel.close()
    joined += Buffer.byteLength(data)
    if (joined > JOINED_BYTES) return channel.close()
    const open = joining.get(id) ?? { parts: Array.from({ length: of as number }, () => ''), got: 0, timer: setTimeout(() => channel.close(), JOIN_MS) }
    joining.set(id, open)
    if (open.parts.length !== of || open.parts[n as number]) return channel.close()
    open.parts[n as number] = data
    if (++open.got < open.parts.length) return
    clearTimeout(open.timer)
    joining.delete(id)
    const whole = open.parts.join('')
    joined -= Buffer.byteLength(whole)
    const parsed = parse(whole)
    return parsed && !parsed['piece'] ? rpc(parsed) : channel.close()
  }
  const rpc = (parsed: Record<string, unknown>) => {
    if (parsed['jsonrpc'] !== '2.0') return channel.close()
    if (typeof parsed['method'] === 'string') request(parsed)
    else response(parsed)
  }
  channel.listen(frame => {
    const parsed = Buffer.byteLength(frame) <= FRAME_BYTES ? parse(frame) : undefined
    if (!parsed) return accepted ? channel.close() : fail()
    if (!accepted) return helloFrame(parsed)
    if ('piece' in parsed) return piece(parsed['piece'])
    rpc(parsed)
  }, () => { for (const one of joining.values()) clearTimeout(one.timer); clearTimeout(timer); if (theirs && mine().out === out) delete mine().out; endClosed(); result(undefined) })
  return done
}

export interface PairedHub {
  off(address: string): void
  on(address: string): void
  received(address: string): string[]
}

interface HubState extends PairedHub { listeners: Map<string, (channel: Channel) => void>; down: Set<string>; open: Map<string, Set<() => void>>; frames: Map<string, string[]>; pending: Map<string, (answer: { from: string; binding: string }) => Channel> }

export function pairedHub(): PairedHub {
  const state: HubState = {
    listeners: new Map(), down: new Set(), open: new Map(), frames: new Map(), pending: new Map(),
    off: address => { state.down.add(address); for (const end of state.open.get(address) ?? []) end() },
    on: address => { state.down.delete(address) },
    received: address => [...state.frames.get(address) ?? []],
  }
  return state
}

export function pairedTransport(hub: PairedHub, address: string, allowed: (address: string) => boolean): Transport {
  const state = hub as HubState
  const pair = (other: string, binding: string): [Channel, Channel] => {
    const halves: ReturnType<typeof channelEnd>[] = []
    const record = (at: string, frame: string) => state.frames.set(at, [...state.frames.get(at) ?? [], frame])
    const shut = () => { for (const half of halves) half.ended(); state.open.get(address)?.delete(shut); state.open.get(other)?.delete(shut) }
    const mine = channelEnd(binding, other, frame => queueMicrotask(() => { record(other, frame); theirs.deliver(frame) }), shut)
    const theirs = channelEnd(binding, address, frame => queueMicrotask(() => { record(address, frame); mine.deliver(frame) }), shut)
    halves.push(mine, theirs)
    for (const at of [address, other]) state.open.set(at, new Set([...state.open.get(at) ?? [], shut]))
    return [mine.channel, theirs.channel]
  }
  const reachable = (other: string) => allowed(other) && !state.down.has(other) && !state.down.has(address)
  const own = () => allowed(address) ? [address] : []
  return {
    async invite() {
      const token = randomBytes(9).toString('base64url')
      let settle: (channel: Channel | 'unreachable') => void = () => {}
      const opened = new Promise<Channel | 'unreachable'>(resolve => { settle = resolve })
      state.pending.set(token, answer => { const [mine, theirs] = pair(answer.from, answer.binding); settle(mine); return theirs })
      return {
        offer: JSON.stringify({ token, at: own() }),
        open: async answer => {
          const { at } = JSON.parse(answer) as { at: string[] }
          const other = at.find(reachable)
          if (!other || !state.pending.has(token)) return 'unreachable'
          const connect = state.pending.get(token)!
          state.pending.delete(token)
          const ready = state.listeners.get(`${token}@${other}`)
          state.listeners.delete(`${token}@${other}`)
          ready?.(connect({ from: other, binding: randomBytes(32).toString('base64url') }))
          return opened
        },
        drop: () => { state.pending.delete(token); settle('unreachable') },
      }
    },
    async accept(offer) {
      const { token, at } = JSON.parse(offer) as { token: string; at: string[] }
      if (!at.some(reachable) || !own().length) return 'unreachable'
      const channel = new Promise<Channel | 'unreachable'>(resolve => state.listeners.set(`${token}@${address}`, resolve))
      return { answer: JSON.stringify({ at: own() }), channel }
    },
    async again(saved) {
      const listener = state.listeners.get(saved)
      if (!listener || !reachable(saved)) return 'unreachable'
      const [mine, theirs] = pair(saved, randomBytes(32).toString('base64url'))
      listener(theirs)
      return mine
    },
    standby: () => {},
    next: channel => channel.remote,
    incoming: listener => { state.listeners.set(address, listener) },
  }
}
