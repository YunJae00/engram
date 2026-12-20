import { COMMANDS_ALLOWED, rateWait, RETRY_STEP, SESSION_BASE, STEP_IDLE_MS, stalledEnd, TURN_SETTLE_MS, type NativeDecision, type NativeTools, type ToolSessionCall, type ToolSessionJob, type ToolSessionResult } from 'core'
import { DevRpc } from './dev-rpc.js'
import { flog } from './flog.js'
import { logCallInputs } from './session-diagnostics.js'
import { providerErrorKind } from './usage-limit.js'
import { dirname } from 'node:path'

type Data = Record<string, unknown>
const object = (value: unknown): Data => value && typeof value === 'object' && !Array.isArray(value) ? value as Data : {}
const text = (value: unknown): string => typeof value === 'string' ? value : ''
const commandOf = (data: Data): string => (Array.isArray(data['commandActions']) ? data['commandActions'] : []).map(action => text(object(action)['command'])).filter(Boolean).join('; ') || text(data['command'])
const IDLE_MS = 60 * 60_000

export interface CodexRpc {
  initialize(): Promise<void>
  send(method: string, params: Data, timeout?: number): Promise<Data>
  shutdown(): Promise<void>
  recordBaseline?(): Promise<void>
  endCommands?(): Promise<boolean>
  kill?(): void
}
export type CodexRpcFactory = (
  options: { cwd: string; env: NodeJS.ProcessEnv; config: string[] },
  notify: (method: string, params: Data) => void,
  request: (method: string, params: Data) => Promise<unknown>,
  ended: (error: Error) => void,
) => CodexRpc

export const appServer = (binary: string): CodexRpcFactory => (options, notify, request, ended) =>
  new DevRpc(binary, { cwd: options.cwd, env: options.env, config: options.config }, notify, request, ended)

interface CodexNativeSpec {
  rpc: CodexRpcFactory
  env: NodeJS.ProcessEnv
  config: string[]
  instructions: string
  model?: string
  serve(tools: ToolSessionCall[]): void
}

type NativeResult = ToolSessionResult & { commandsDenied?: true }
type TurnResult = ToolSessionResult & { resend?: true; reopen?: string }
export interface CodexSpare { readonly stale: boolean; close(): void }

interface Turn {
  job: ToolSessionJob
  answer: string
  note?: string
  turnId: string
  settled: boolean
  ready: boolean
  restart?: string
  reopen?: string
  reported?: () => void
  ending?: Promise<boolean>
  commanded: boolean
  refused: boolean
  acted: boolean
  fresh: boolean
  maxInput: number
  startedAt: number
  firstAt?: number
  recorded: Set<string>
  running: Set<string>
  asking: number
  idle?: ReturnType<typeof setTimeout>
  stalled?: boolean
  retried?: boolean
  rateTries?: number
  changes: Map<string, string[]>
  controller: AbortController
  cancel(): void
  resolve(result: TurnResult): void
}

class CodexSession {
  private totalTokens = 0
  private firstLogged = false
  private readonly rpc: CodexRpc
  private threadId = ''
  private turn: Turn | null = null
  private closed = false
  private initialized: Promise<void> | undefined
  private readonly completedTurns = new Set<string>()
  private hushed: (() => void) | undefined
  quiet: Promise<void> = Promise.resolve()
  lastUsed = Date.now()

  constructor(private spec: CodexNativeSpec, private readonly cwd: string, public signature: string, public onEnd: () => void, private readonly hands: boolean) {
    this.rpc = spec.rpc({ cwd, env: spec.env, config: spec.config }, (method, params) => this.notify(method, params), (method, params) => this.request(method, params), (error) => this.end(error))
  }

  get busy(): boolean { return this.turn !== null }
  get stale(): boolean { return this.closed || Date.now() - this.lastUsed > IDLE_MS }

  initialize(): Promise<void> { return this.initialized ??= this.rpc.initialize() }

  adopt(spec: CodexNativeSpec, signature: string, onEnd: () => void): void {
    this.spec = spec
    this.signature = signature
    this.onEnd = onEnd
  }

  async open(ready: boolean): Promise<void> {
    await this.initialize()
    const rules = this.hands
      ? { approvalPolicy: ready ? 'never' : 'untrusted', approvalsReviewer: 'user', sandbox: 'workspace-write', developerInstructions: this.spec.instructions }
      : { approvalPolicy: 'never', sandbox: 'read-only', baseInstructions: SESSION_BASE }
    const thread = await this.rpc.send('thread/start', { cwd: this.cwd, ...rules, ephemeral: true, ...(this.spec.model ? { model: this.spec.model } : {}) })
    this.threadId = text(object(thread['thread'])['id'])
    if (!this.threadId) throw new Error('The ChatGPT runtime did not open a session.')
    await this.rpc.recordBaseline?.()
  }

  run(job: ToolSessionJob, fresh: boolean): Promise<TurnResult> {
    if (this.closed || job.signal?.aborted) return Promise.resolve({ answer: '', error: job.signal?.aborted ? 'canceled' : 'the session was closed' })
    return new Promise<TurnResult>((resolve) => {
      const turn: Turn = {
        job, answer: '', turnId: '', settled: false, ready: job.native?.ready?.() ?? false, commanded: false, refused: false, acted: false, fresh, maxInput: 0, startedAt: Date.now(),
        recorded: new Set(), running: new Set(), asking: 0, changes: new Map(), controller: new AbortController(), resolve,
        cancel: () => this.stop(turn),
      }
      this.turn = turn
      this.lastUsed = Date.now()
      if (job.signal?.aborted) { turn.cancel(); return }
      this.spec.serve(job.tools)
      job.signal?.addEventListener('abort', turn.cancel, { once: true })
      this.startTurn(turn, [fresh && !this.hands ? this.spec.instructions : undefined, fresh ? job.opening : undefined, job.prompt].filter(Boolean).join('\n\n'))
        .catch((error: unknown) => { this.finish(turn, { answer: turn.answer, error: error instanceof Error ? error.message : String(error) }); this.close() })
    })
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.onEnd()
    const turn = this.turn
    if (turn) {
      if (this.threadId && turn.turnId) void this.rpc.send('turn/interrupt', { threadId: this.threadId, turnId: turn.turnId }, 5_000).catch(() => undefined)
      this.finish(turn, { answer: turn.answer, error: 'canceled' })
    }
    void this.rpc.shutdown().catch(() => undefined)
  }

  private stop(turn: Turn): void {
    if (turn.settled) return
    if (!turn.turnId) { this.close(); return }
    void this.rpc.send('turn/interrupt', { threadId: this.threadId, turnId: turn.turnId }, 5_000).catch(() => undefined)
    this.finish(turn, { answer: turn.answer, error: 'canceled' })
    const ended = new Promise<boolean>(done => { this.hushed = () => done(true); setTimeout(() => done(false), TURN_SETTLE_MS) })
    this.quiet = Promise.all([(this.rpc.endCommands?.() ?? Promise.resolve(true)).catch(() => false), ended]).then(([clean, ok]) => {
      this.hushed = undefined
      if (clean && ok) return
      this.rpc.kill?.()
      this.close()
    })
  }

  private end(error: Error): void {
    if (this.turn) this.finish(this.turn, { answer: this.turn.answer, error: error.message, ...(!this.hands && !this.turn.acted && this.turn.firstAt === undefined ? { resend: true as const } : {}) })
    this.close()
  }

  private finish(turn: Turn, result: TurnResult): void {
    if (turn.settled) return
    turn.settled = true
    clearTimeout(turn.idle)
    logCallInputs('codex', turn.job, turn.maxInput)
    flog('engine-turn-latency', `first_token_ms=${turn.firstAt === undefined ? 'none' : turn.firstAt - turn.startedAt} reused=${!turn.fresh}`)
    if (turn.turnId) this.completedTurns.add(turn.turnId)
    turn.controller.abort()
    turn.job.onSteerable?.(null)
    turn.job.signal?.removeEventListener('abort', turn.cancel)
    if (this.turn === turn) { this.turn = null; this.spec.serve([]) }
    this.lastUsed = Date.now()
    turn.resolve(result)
  }

  private async startTurn(turn: Turn, words: string): Promise<void> {
    turn.job.onResponseStart?.()
    turn.job.onStart?.()
    const started = await this.rpc.send('turn/start', {
      threadId: this.threadId, input: [{ type: 'text', text: words, text_elements: [] }], approvalPolicy: turn.ready || !this.hands ? 'never' : 'untrusted',
      sandboxPolicy: this.hands ? { type: 'workspaceWrite', writableRoots: [this.cwd], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true } : { type: 'readOnly' },
      ...(turn.job.effort ? { effort: turn.job.effort } : {}),
    })
    turn.turnId = text(object(started['turn'])['id'])
    if (turn.turnId && !turn.settled) turn.job.onSteerable?.((words) => this.cut(turn, words))
    this.watch(turn)
  }

  private watch(turn: Turn): void {
    clearTimeout(turn.idle)
    if (turn.settled || turn.stalled || !turn.turnId || turn.running.size || turn.asking) return
    turn.idle = setTimeout(() => {
      if (this.turn !== turn || turn.settled || turn.running.size || turn.asking) return
      turn.stalled = true
      flog('engine-stall', JSON.stringify({ engine: 'codex', idle_ms: STEP_IDLE_MS, turn_ms: Date.now() - turn.startedAt }))
      void this.rpc.send('turn/interrupt', { threadId: this.threadId, turnId: turn.turnId }, 5_000).catch(() => undefined)
    }, STEP_IDLE_MS)
  }

  private next(turn: Turn, words: string, ending: Promise<boolean> = Promise.resolve(true)): void {
    if (turn.turnId) this.completedTurns.add(turn.turnId)
    turn.turnId = ''
    turn.stalled = false
    void ending.then(go => go ? this.startTurn(turn, words) : undefined)
      .catch((error: unknown) => { this.finish(turn, { answer: turn.answer, error: error instanceof Error ? error.message : String(error) }); this.close() })
  }

  private async cut(turn: Turn, words: string): Promise<boolean> {
    if (turn.settled || this.turn !== turn || !turn.turnId) return false
    const first = turn.reported === undefined
    turn.restart = turn.restart === undefined ? words : `${turn.restart}\n\n${words}`
    turn.reopen = turn.reopen === undefined ? words : `${turn.reopen}\n\n${words}`
    flog('input-delivery', JSON.stringify({ engine: 'codex', accepted: true }))
    if (!first) return true
    void this.rpc.send('turn/interrupt', { threadId: this.threadId, turnId: turn.turnId }, 5_000).catch(() => undefined)
    turn.ending = new Promise<boolean>(done => { turn.reported = () => done(true); setTimeout(() => done(false), TURN_SETTLE_MS) }).then(async ok => {
      const clean = !turn.commanded || await (this.rpc.endCommands?.() ?? true)
      if (turn.settled) return false
      if (clean && ok) return true
      await this.rpc.endCommands?.()
      this.rpc.kill?.()
      this.finish(turn, { answer: turn.answer, error: 'the session ended', reopen: turn.reopen ?? '' })
      this.close()
      return false
    })
    return true
  }

  private async decide(turn: Turn, name: string, input: Data): Promise<NativeDecision> {
    const call = new AbortController()
    let stop!: () => void
    const canceled = new Promise<NativeDecision>(resolve => {
      stop = () => { call.abort(); resolve({ behavior: 'deny', message: 'The call was canceled.' }) }
      turn.controller.signal.addEventListener('abort', stop, { once: true })
      if (turn.controller.signal.aborted) stop()
    })
    turn.asking++
    clearTimeout(turn.idle)
    try {
      if (call.signal.aborted) return await canceled
      if (!turn.job.native) return { behavior: 'deny', message: 'This turn has no commands.' }
      const result = await Promise.race([turn.job.native.decide(name, input, call.signal), canceled])
      if (call.signal.aborted) return { behavior: 'deny', message: 'The call was canceled.' }
      if (result.behavior === 'deny') flog('native-tools', `denied ${name}: ${result.message ?? ''}`)
      return result
    } catch { return { behavior: 'deny', message: 'The permission check failed.' } }
    finally { turn.controller.signal.removeEventListener('abort', stop); turn.asking--; this.watch(turn) }
  }

  private notify(method: string, params: Data): void {
    if (params['threadId'] && params['threadId'] !== this.threadId) return
    const eventTurn = text(params['turnId']) || text(object(params['turn'])['id'])
    if (method === 'turn/completed' && eventTurn && this.completedTurns.has(eventTurn)) this.hushed?.()
    const turn = this.turn
    if (!turn || turn.settled) return
    if (eventTurn && (this.completedTurns.has(eventTurn) || turn.turnId && eventTurn !== turn.turnId)) return
    const { job, recorded } = turn
    const item = object(params['item']), id = text(item['id']), type = text(item['type'])
    const acting = type !== '' && type !== 'agentMessage' && type !== 'userMessage' && type !== 'reasoning'
    if (acting && method === 'item/started') turn.running.add(id)
    if (method === 'item/completed') turn.running.delete(id)
    this.watch(turn)
    if (method === 'thread/tokenUsage/updated') {
      const usage = object(object(params['tokenUsage'])['total'])
      const input = object(object(params['tokenUsage'])['last'])['inputTokens'] ?? usage['inputTokens']
      if (!this.firstLogged && typeof input === 'number' && Number.isSafeInteger(input) && input >= 0) { this.firstLogged = true; flog('session-tools', JSON.stringify({ engine: 'codex', firstCallInput: input })) }
      const last = object(object(params['tokenUsage'])['last'])['inputTokens']
      if (typeof last === 'number' && Number.isSafeInteger(last) && last > 0) { turn.maxInput = Math.max(turn.maxInput, last); job.onCallInput?.(last) }
      job.onResponseStart?.()
      const reasoned = object(object(params['tokenUsage'])['last'])['reasoningOutputTokens']
      if (typeof reasoned === 'number' && reasoned > 0) job.onThinking?.(reasoned)
      const total = usage['totalTokens'], cached = usage['cachedInputTokens']
      if (typeof total === 'number' && Number.isSafeInteger(total) && total >= 0) {
        const fresh = total - (typeof cached === 'number' && Number.isSafeInteger(cached) && cached >= 0 && cached <= total ? cached : 0)
        const delta = Math.max(0, fresh - this.totalTokens)
        this.totalTokens = Math.max(this.totalTokens, fresh)
        if (delta) { flog('token-usage', JSON.stringify({ engine: 'codex', freshDelta: delta, freshTotal: fresh, contextTotal: total, cachedTotal: cached, last: object(params['tokenUsage'])['last'] })); job.onUsage?.(delta) }
      }
      return
    }
    job.onProgress?.()
    if (method === 'item/agentMessage/delta') { turn.firstAt ??= Date.now(); job.onToken?.(text(params['delta'])); return }
    const paths = (): string => (Array.isArray(item['changes']) ? item['changes'] : []).map(change => text(object(change)['path'])).join(', ')
    if (method === 'item/started') {
      if (type === 'agentMessage' && turn.answer) job.onReset?.()
      if (acting) { turn.acted = true; job.onReset?.(text(item['tool']) || undefined); if (turn.answer) { turn.note = turn.answer; turn.answer = '' } }
      if (type === 'fileChange') turn.changes.set(id, (Array.isArray(item['changes']) ? item['changes'] : []).map(change => text(object(change)['path'])))
      if (type === 'commandExecution') turn.commanded = true
      if (type === 'commandExecution' || type === 'fileChange') {
        recorded.add(id)
        const refused = job.native?.onCall?.(type === 'commandExecution' ? 'Bash' : 'Write', type === 'commandExecution' ? { command: commandOf(item) } : { file_path: paths() })
        if (refused && turn.restart === undefined) { turn.restart = refused; void this.rpc.send('turn/interrupt', { threadId: this.threadId, turnId: turn.turnId }, 5_000).catch(() => undefined) }
      }
      return
    }
    if (method === 'item/completed') {
      if (type === 'agentMessage' && item['phase'] === 'commentary') { turn.note = text(item['text']) || turn.note; turn.answer = ''; job.onReset?.() }
      else if (type === 'agentMessage') turn.answer = text(item['text']) || turn.answer
      if (type === 'commandExecution' || type === 'fileChange') {
        const name = type === 'commandExecution' ? 'Bash' : 'Write'
        if (!recorded.has(id)) job.native?.onCall?.(name, type === 'commandExecution' ? { command: commandOf(item) } : { file_path: paths() })
        recorded.delete(id)
        job.native?.onResult?.(name, text(item['status']) === 'completed' && (type !== 'commandExecution' || item['exitCode'] === 0))
      }
      return
    }
    if (method === 'turn/completed') {
      const status = text(object(params['turn'])['status'])
      if ((status === 'interrupted' || status === 'completed' && turn.reported) && turn.restart !== undefined) {
        const words = turn.restart, ending = turn.ending
        turn.restart = turn.ending = undefined
        turn.reported?.()
        turn.reported = undefined
        job.onReset?.()
        this.next(turn, words, ending)
        return
      }
      if (status === 'interrupted' && turn.stalled) {
        if (turn.retried) { this.finish(turn, stalledEnd(turn.answer)); return }
        turn.retried = true
        this.next(turn, job.give?.('step', RETRY_STEP) ?? RETRY_STEP)
        return
      }
      if (status === 'completed') { this.finish(turn, { answer: turn.answer, ...(!turn.answer && turn.note ? { note: turn.note } : {}) }); return }
      const failed = object(object(params['turn'])['error']), said = text(failed['message']), errorKind = providerErrorKind({ code: failed['codexErrorInfo'], said })
      const wait = status === 'interrupted' || !turn.acted ? undefined : rateWait(said, errorKind, turn.rateTries = (turn.rateTries ?? 0) + 1)
      if (wait !== undefined) { this.next(turn, job.give?.('step', RETRY_STEP) ?? RETRY_STEP, new Promise(go => setTimeout(() => go(this.turn === turn && !turn.settled), wait))); return }
      this.finish(turn, status === 'interrupted' ? { answer: turn.answer, error: 'canceled' } : { answer: turn.answer, error: said || 'The ChatGPT turn failed.', errorKind })
      this.close()
      return
    }
    if (method === 'error' && !params['willRetry']) {
      const failed = object(params['error']), said = text(failed['message']), errorKind = providerErrorKind({ code: failed['codexErrorInfo'], said })
      if (turn.acted && errorKind === 'rate') return
      this.finish(turn, { answer: turn.answer, error: said || 'The ChatGPT runtime reported an error.', errorKind })
      this.close()
    }
  }

  private async request(method: string, params: Data): Promise<unknown> {
    const turn = this.turn
    if (!turn || turn.settled || params['threadId'] !== this.threadId) throw new Error('This request does not belong to the active turn.')
    const requestedTurn = text(params['turnId'])
    if (requestedTurn && (this.completedTurns.has(requestedTurn) || turn.turnId && requestedTurn !== turn.turnId)) throw new Error('This request belongs to a previous turn.')
    if (!this.hands && method.endsWith('/requestApproval')) return { decision: 'decline' }
    if (method === 'item/commandExecution/requestApproval') {
      const command = commandOf(params)
      if (turn.ready || turn.restart !== undefined || turn.refused || params['kind'] !== 'command' || params['reason'] || params['networkApprovalContext'] || !command) return { decision: 'decline' }
      if ((await this.decide(turn, 'Bash', { command })).behavior !== 'allow' || turn.settled) { turn.refused = true; return { decision: 'decline' } }
      turn.ready = true
      turn.restart = turn.job.give?.('step', COMMANDS_ALLOWED) ?? COMMANDS_ALLOWED
      void this.rpc.send('turn/interrupt', { threadId: this.threadId, turnId: turn.turnId }, 5_000).catch(() => undefined)
      return { decision: 'decline' }
    }
    if (method === 'item/fileChange/requestApproval') {
      const paths = turn.changes.get(text(params['itemId']))
      if (params['grantRoot'] || !paths?.length) return { decision: 'decline' }
      for (const path of paths) if ((await this.decide(turn, 'Write', { file_path: path })).behavior !== 'allow') return { decision: 'decline' }
      return { decision: 'accept' }
    }
    if (method === 'item/tool/requestUserInput') throw new Error('Ask with ask_person instead.')
    throw new Error('This permission request is not supported; nothing was granted.')
  }
}

const sessions = new Map<string, CodexSession>()
const spares = new Map<string, { session: CodexSession; cwd: string; opening: Promise<boolean>; owner?: string }>()
const claimed = new Map<string, string>()
const sweep = (): void => {
  for (const [cwd, spare] of spares) if (spare.session.stale) { spare.session.close(); spares.delete(cwd) }
  for (const [key, session] of sessions) if (session.stale && !session.busy) { session.close(); sessions.delete(key) }
}
const signatureOf = (native: NativeTools, spec: CodexNativeSpec): string => JSON.stringify([native.cwd, native.mode, native.readRoots, spec.config, spec.instructions, spec.model, spec.env])

export function claimCodexWorkFolder(channel: string, fallback: string): string {
  const key = `${dirname(fallback)}:${channel}`
  const held = claimed.get(key)
  if (held) return held
  const spare = [...spares.values()].find(one => dirname(one.cwd) === dirname(fallback) && (!one.owner || one.owner === channel) && !one.session.stale && !one.session.busy)
  if (!spare) { claimed.set(key, fallback); return fallback }
  spare.owner = channel
  claimed.set(key, spare.cwd)
  return spare.cwd
}
export function codexSpareFolders(): string[] { sweep(); return [...spares.keys()] }
export const codexSpareCount = (): number => [...spares.values()].filter(one => !one.owner && !one.session.stale && !one.session.busy).length

export async function warmCodexSession(spec: CodexNativeSpec, native: NativeTools): Promise<boolean> {
  sweep()
  if (spares.has(native.cwd) || spares.size >= 4) return false
  const session = new CodexSession(spec, native.cwd, signatureOf(native, spec), () => { if (spares.get(native.cwd)?.session === session) spares.delete(native.cwd) }, true)
  let failure: unknown
  const opening = session.open(false).then(() => true, (error: unknown) => { failure = error; session.close(); return false })
  spares.set(native.cwd, { session, cwd: native.cwd, opening })
  flog('engine-codex', `warming a spare session in ${native.cwd}`)
  if (!(await opening)) throw failure
  return true
}

export function openCodexSpare(spec: Omit<CodexNativeSpec, 'instructions'>, cwd: string): CodexSpare {
  const session = new CodexSession({ ...spec, instructions: '' }, cwd, '', () => undefined, false)
  session.initialize().catch(() => session.close())
  flog('engine-codex', `warming a spare tool session in ${cwd}`)
  return session
}

export function closeCodexSession(key: string): void {
  for (const [stored, session] of sessions) if (stored === key || stored.endsWith(`:${key}`)) { session.close(); sessions.delete(stored) }
}

export function closeCodexSessions(): void {
  for (const session of sessions.values()) session.close()
  sessions.clear()
  for (const spare of spares.values()) spare.session.close()
  spares.clear()
  claimed.clear()
}

export async function runCodexNative(job: ToolSessionJob, spec: CodexNativeSpec, spare?: CodexSpare, resent = false): Promise<NativeResult> {
  if (job.signal?.aborted) return { answer: '', error: 'canceled' }
  const native = job.native, key = job.sessionKey, cwd = native?.cwd ?? job.workdir
  if (native?.mode === 'each') return { answer: '', error: 'ChatGPT uses Openus tools in Ask every time mode; native commands are disabled.', commandsDenied: true }
  const signature = native ? signatureOf(native, spec) : JSON.stringify([cwd, spec.config, spec.instructions, spec.model, spec.env])
  sweep()
  const prior = key ? sessions.get(key) : undefined
  if (prior) await prior.quiet
  let session = key ? sessions.get(key) : undefined
  if (session && (job.fresh || session.stale || session.busy || session.signature !== signature)) { session.close(); session = undefined }
  const fresh = !session
  let opened = !!session
  let opening: Promise<boolean> | undefined
  const forget = (one: CodexSession) => () => { if (key && sessions.get(key) === one) sessions.delete(key) }
  let ahead = native ? spares.get(native.cwd) : undefined
  if (native && ahead && ahead.session.signature !== signature) { ahead.session.close(); spares.delete(native.cwd); ahead = undefined }
  if (!session && key && native && ahead && ahead.cwd === native.cwd && !ahead.session.busy && !ahead.session.stale) {
    const taken = ahead
    spares.delete(native.cwd)
    session = taken.session
    sessions.set(key, session)
    opening = taken.opening
    opened = true
  }
  if (!session && !native && spare && !spare.stale) {
    const taken = spare as CodexSession
    taken.adopt(spec, signature, forget(taken))
    session = taken
    if (key) sessions.set(key, taken)
    flog('engine-codex', `${key ?? 'one turn'} takes the spare tool session`)
  } else spare?.close()
  if (!session) {
    const created: CodexSession = new CodexSession(spec, cwd, signature, () => forget(created)(), !!native)
    session = created
    if (key) sessions.set(key, created)
    flog('engine-codex', `opening a session for ${key ?? 'one turn'}`)
  }
  const current = session
  if (job.signal?.aborted) { current.close(); return { answer: '', error: 'canceled' } }
  const cancel = () => { if (!current.busy) current.close() }
  job.signal?.addEventListener('abort', cancel, { once: true })
  try {
    if (opening) {
      if (!(await opening)) { current.close(); return runCodexNative(job, spec) }
      flog('engine-codex', `${key} takes the spare session`)
    }
    if (!opened) await current.open(native?.ready?.() ?? false)
    const { resend, reopen, ...result } = await current.run(job, fresh)
    if (!key) current.close()
    if (reopen !== undefined && !job.signal?.aborted) return runCodexNative({ ...job, fresh: true, prompt: `${job.prompt}\n\n${reopen}` }, spec)
    if (resend && !resent && !job.signal?.aborted) {
      flog('engine-codex', `the runtime ended before a tool ran; ${key ?? 'one turn'} is sent again on a fresh session`)
      return runCodexNative(job, spec, undefined, true)
    }
    return result
  } catch (error) {
    current.close()
    return { answer: '', error: job.signal?.aborted ? 'canceled' : error instanceof Error ? error.message : String(error) }
  } finally { job.signal?.removeEventListener('abort', cancel) }
}
