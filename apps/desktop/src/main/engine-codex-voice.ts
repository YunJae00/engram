import { HAND_OFF_TOOL, type ReasoningEffort } from 'core'
import type { CodexRpc, CodexRpcFactory } from './codex-native.js'
import { flog } from './flog.js'

type Data = Record<string, unknown>
const object = (value: unknown): Data => value && typeof value === 'object' && !Array.isArray(value) ? value as Data : {}
const text = (value: unknown): string => typeof value === 'string' ? value : ''
const IDLE_MS = 60 * 60_000
export const VOICE_RULES = 'Answer from the words you are given.'
const decisionSchema = () => ({ type: 'object', properties: { text: { type: 'string' }, [HAND_OFF_TOOL.name]: { description: HAND_OFF_TOOL.description, anyOf: [{ ...HAND_OFF_TOOL.argsSchema, additionalProperties: false }, { type: 'null' }] } }, required: ['text', HAND_OFF_TOOL.name], additionalProperties: false })

interface CodexVoiceSpec { rpc: CodexRpcFactory; env: NodeJS.ProcessEnv; config: string[]; cwd: string; handsOff?: boolean }
export interface VoiceAsk {
  timeoutMs?: number
  signal?: AbortSignal
  effort?: ReasoningEffort
  model?: string
  images?: string[]
  outputSchema?: unknown
  onText?(delta: string): void
  onHandOff?(said: string): void
}
export interface VoiceReply { text: string; handOff?: string }
export class VoiceLost extends Error {}

function decision(answer: string): VoiceReply | undefined {
  try {
    const parsed = object(JSON.parse(answer)), call = parsed[HAND_OFF_TOOL.name]
    if (typeof parsed['text'] !== 'string') return undefined
    if (call === null) return { text: parsed['text'].trim() }
    const brief = object(call)['brief']
    return typeof brief === 'string' ? { text: parsed['text'].trim(), handOff: brief.trim() } : undefined
  } catch { return undefined }
}

interface Asking { turnId: string; said: string; answer: string; options: VoiceAsk; done(reply: VoiceReply | Error): void }

export class CodexVoice {
  private readonly rpc: CodexRpc
  private readonly opened: Promise<void>
  private ahead: Promise<string>
  private readonly asks = new Map<string, Asking>()
  private idle: NodeJS.Timeout | undefined
  closed = false

  get busy(): boolean { return this.asks.size > 0 }

  constructor(private readonly spec: CodexVoiceSpec) {
    this.rpc = spec.rpc({ cwd: spec.cwd, env: spec.env, config: spec.config }, (method, params) => this.notify(method, params),
      async () => ({ decision: 'decline' }), (error) => { flog('voice', error.message); this.close(error.message) })
    this.opened = this.rpc.initialize()
    this.opened.catch(() => this.close())
    this.ahead = this.thread()
    this.rest()
  }

  ask(words: string, options: VoiceAsk = {}): Promise<VoiceReply> {
    if (this.closed) return Promise.reject(new VoiceLost('The voice closed.'))
    this.rest()
    const thread = this.ahead
    this.ahead = this.thread()
    return new Promise<VoiceReply>((resolve, reject) => {
      let threadId = '', settled = false
      const asking: Asking = {
        turnId: '', said: '', answer: '', options,
        done: (reply) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          options.signal?.removeEventListener('abort', stop)
          if (this.asks.get(threadId) === asking) this.asks.delete(threadId)
          if (!(reply instanceof Error)) { resolve(reply); return }
          reject(reply)
          this.interrupt(threadId, asking.turnId)
        },
      }
      const stop = (): void => asking.done(new Error('canceled'))
      const timer = options.timeoutMs === undefined ? undefined : setTimeout(() => asking.done(new Error('The voice took too long.')), options.timeoutMs)
      if (options.signal?.aborted) { stop(); return }
      options.signal?.addEventListener('abort', stop, { once: true })
      void (async () => {
        try {
          threadId = await thread
          if (settled) return
          this.asks.set(threadId, asking)
          const started = await this.rpc.send('turn/start', {
            threadId, input: [{ type: 'text', text: words, text_elements: [] }, ...(options.images ?? []).map(path => ({ type: 'localImage', path }))],
            approvalPolicy: 'never', sandboxPolicy: { type: 'readOnly' },
            ...(options.effort ? { effort: options.effort } : {}), ...(options.model ? { model: options.model } : {}), ...(this.spec.handsOff || options.outputSchema ? { outputSchema: this.spec.handsOff ? decisionSchema() : options.outputSchema } : {}),
          })
          asking.turnId = text(object(started['turn'])['id'])
          if (settled) this.interrupt(threadId, asking.turnId)
        } catch (error) {
          asking.done(this.closed && !asking.said ? new VoiceLost('The voice closed.') : error instanceof Error ? error : new Error(String(error)))
        }
      })()
    })
  }

  close(reason?: string): void {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.idle)
    for (const asking of [...this.asks.values()]) asking.done(reason !== undefined && !asking.said ? new VoiceLost(reason) : new Error('The voice closed.'))
    this.asks.clear()
    void this.rpc.shutdown().catch(() => undefined)
  }

  private thread(): Promise<string> {
    const opening = (async () => {
      await this.opened
      const started = await this.rpc.send('thread/start', { cwd: this.spec.cwd, approvalPolicy: 'never', sandbox: 'read-only', ephemeral: true, baseInstructions: VOICE_RULES })
      const id = text(object(started['thread'])['id'])
      if (!id) throw new Error('The ChatGPT runtime did not open a session.')
      return id
    })()
    opening.catch(() => undefined)
    return opening
  }

  private interrupt(threadId: string, turnId: string): void {
    if (threadId && turnId && !this.closed) void this.rpc.send('turn/interrupt', { threadId, turnId }, 5_000).catch(() => undefined)
  }

  private notify(method: string, params: Data): void {
    const asking = this.asks.get(text(params['threadId']))
    if (!asking) return
    if (method === 'item/agentMessage/delta') {
      const delta = text(params['delta'])
      asking.said += delta
      if (delta) asking.options.onText?.(delta)
      return
    }
    const item = object(params['item']), type = text(item['type'])
    if (method === 'item/completed' && type === 'agentMessage') asking.answer = text(item['text']) || asking.answer
    if (method !== 'turn/completed') return
    if (text(object(params['turn'])['status']) !== 'completed') { asking.done(new Error('The voice could not answer.')); return }
    if (!this.spec.handsOff) { asking.done({ text: asking.answer || asking.said }); return }
    const decided = decision(asking.answer || asking.said)
    if (!decided) { asking.done(new Error('The voice could not answer.')); return }
    if (decided.handOff !== undefined) asking.options.onHandOff?.(decided.text)
    asking.done(decided)
  }

  private rest(): void {
    clearTimeout(this.idle)
    this.idle = setTimeout(() => this.close(), IDLE_MS)
    this.idle.unref?.()
  }
}
