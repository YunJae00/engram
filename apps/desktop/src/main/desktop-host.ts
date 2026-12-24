import { rememberAccessibilityTrust } from './desktop-permission.js'
import { desktopFailure } from './desktop-failure.js'
import { app } from 'electron'
import { execFile } from 'node:child_process'
import { ProcessClient } from './process-client.js'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { flog } from './flog.js'
import { recoverableDesktopFailure } from './desktop-recovery.js'
import type { SpeechState } from '../shared/types.js'

export type DesktopMethod = 'unhideApp' | 'listApps' | 'openApp' | 'inputState' | 'listWindows' | 'inspectWindow' | 'activateWindow' | 'applicationFrame' | 'observe' | 'capture' | 'prepare' | 'bind' | 'work' | 'idle' | 'click' | 'type' | 'replace' | 'scroll' | 'key' | 'stop' | 'documentRead' | 'documentEdit' | 'documentCompose'
  | 'quietState' | 'quietScan' | 'quietRead' | 'quietSet' | 'quietPress' | 'applicationFrameHide' | 'permissionState' | 'listen' | 'speechAsset'
const METHODS = new Set<DesktopMethod>(['unhideApp', 'listApps', 'openApp', 'inputState', 'listWindows', 'inspectWindow', 'activateWindow', 'applicationFrame', 'observe', 'capture', 'prepare', 'bind', 'work', 'idle', 'click', 'type', 'replace', 'scroll', 'key', 'stop', 'documentRead', 'documentEdit', 'documentCompose',
  'quietState', 'quietScan', 'quietRead', 'quietSet', 'quietPress', 'applicationFrameHide', 'permissionState', 'listen', 'speechAsset'])
const UNSCOPED = new Set<DesktopMethod>(['unhideApp', 'listApps', 'openApp', 'inputState', 'listWindows', 'stop', 'permissionState', 'listen', 'speechAsset'])
const REQUEST_MS = 30_000, ASSET_MS = 30 * 60_000

let escapePressed: () => void = () => undefined
export function onDesktopEscape(pressed: () => void): void { escapePressed = pressed }

export type SpeechEvent = { onset: true } | { final: boolean; text: string } | { asset: number }

interface PendingRequest {
  method: DesktopMethod
  generation: number
  sent?: boolean
  preview?: boolean
  cancel?(): void
  resolve(value: unknown): void
  reject(error: Error): void
  timer?: ReturnType<typeof setTimeout>
}

function nativeLease(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 100 && value.trim() === value && !value.includes('\0')
}

export class DesktopHost {
  private ended = false
  private child?: ProcessClient
  private ready?: Promise<void>
  private readyTimer?: ReturnType<typeof setTimeout>
  private rejectReady?: (error: Error) => void
  private serial = 0
  private generation = 0
  private currentNative?: string
  private speechReady: SpeechState = 'unavailable'
  private escapeSeen = false
  private revoked = new Map<string, string>()
  private pending = new Map<number, PendingRequest>()
  private previewInFlight = new Set<number>()
  private previewWaits = new Map<number, number>()
  private withdrawnReads = new Map<number, ReturnType<typeof setTimeout>>()

  constructor(private onRevoked: (reason: string) => void = () => undefined, private onSpeech: (event: SpeechEvent) => void = () => undefined, private speechModel?: string) {}
  get busy(): boolean { return [...this.pending.values()].some(request => !request.preview) }
  get closed(): boolean { return this.ended }
  async speech(): Promise<SpeechState> { await this.start(); return this.speechReady }
  static available(): boolean { return (process.platform === 'win32' || process.platform === 'darwin') && existsSync(DesktopHost.path()) }
  private static path(): string {
    const name = process.platform === 'darwin' ? 'EngramDesktop' : 'EngramDesktop.exe'
    return app.isPackaged ? join(process.resourcesPath, 'bin', 'desktop', name)
      : fileURLToPath(new URL(`../../native-bin/desktop/${name}`, import.meta.url))
  }

  private start(): Promise<void> {
    if (this.ended) throw new Error('Computer access ended. Reconnect the window to continue.')
    if (this.ready) return this.ready
    if (!DesktopHost.available()) throw new Error('The native computer-control helper is missing from this build.')
    const child = new ProcessClient(DesktopHost.path(), ['--owner-pid', String(process.pid), ...this.speechModel ? ['--speech-model', this.speechModel] : []])
    this.child = child
    child.stderr.resume()
    this.ready = new Promise<void>((resolve, reject) => {
      this.rejectReady = reject
      const fail = (cause?: unknown) => {
        if (this.ended) return
        const detail = cause instanceof Error ? cause.message.slice(0, 500) : 'The native process or its pipe exited.'
        flog('desktop-native-connection', desktopFailure(detail).error)
        this.close(new Error(`The computer connection closed. ${detail}`))
      }
      this.readyTimer = setTimeout(() => fail(new Error('The native helper did not become ready within 25 seconds.')), 25000)
      child.once('error', fail)
      child.once('exit', fail)
      child.stdin.once('error', fail)
      child.stdout.once('error', fail)
      child.stderr.once('error', fail)
      createInterface({ input: child.stdout }).on('error', fail).on('line', (line) => {
        if (this.ended) return
        if (line.length > 524288) { fail(); return }
        let message: { id?: number; type?: string; protocol?: number; control?: boolean; result?: unknown; error?: string; reason?: string; lease?: unknown; speech?: unknown; onset?: unknown; final?: unknown; text?: unknown; asset?: unknown }
        try { message = JSON.parse(line) as typeof message } catch { return }
        if (!message || typeof message !== 'object' || Array.isArray(message)) return
        if (message.type === 'ready') {
          if (message.protocol !== 2 || message.control !== true) { fail(); return }
          clearTimeout(this.readyTimer)
          this.rejectReady = undefined
          if (message.speech === 'ready' || message.speech === 'download') this.speechReady = message.speech
          resolve()
          return
        }
        if (message.type === 'speech') {
          if (message.onset === true) this.onSpeech({ onset: true })
          else if (typeof message.asset === 'number') this.onSpeech({ asset: message.asset })
          else if (typeof message.final === 'boolean' && typeof message.text === 'string') this.onSpeech({ final: message.final, text: message.text.slice(0, 2000) })
          return
        }
        if (message.type === 'escape') { this.escapeSeen = true; escapePressed(); return }
        if (message.type === 'fatal') { fail(new Error(typeof message.error === 'string' ? message.error : 'Native startup failed.')); return }
        if (message.type === 'revoked') {
          if (!nativeLease(message.lease)) { fail(); return }
          const reason = typeof message.reason === 'string' ? message.reason.slice(0, 500) : 'Computer control stopped.'
          flog('desktop-native-revoked', desktopFailure(reason).error)
          if (!this.rememberRevoked(message.lease, reason)) return
          if (message.lease === this.currentNative) {
            this.invalidate(reason)
            this.onRevoked(reason)
          }
          return
        }
        if (!Number.isSafeInteger(message.id)) return
        if (this.previewInFlight.delete(message.id!) && !this.previewInFlight.size) {
          for (const [id, started] of this.previewWaits) if (this.pending.has(id)) flog('work-preview', JSON.stringify({ waitedMs: Date.now() - started }))
          this.previewWaits.clear()
        }
        this.previewWaits.delete(message.id!)
        clearTimeout(this.withdrawnReads.get(message.id!))
        this.withdrawnReads.delete(message.id!)
        const pending = this.pending.get(message.id!)
        if (!pending) return
        clearTimeout(pending.timer)
        this.pending.delete(message.id!)
        if (pending.generation !== this.generation) { pending.reject(new Error('Computer action was cancelled.')); return }
        if ('error' in message && message.error !== undefined) {
          const error = new Error(typeof message.error === 'string' && message.error.trim() ? message.error.slice(0, 500) : 'The desktop request failed.')
          flog('desktop-native-error', JSON.stringify({ method: pending.method, code: desktopFailure(error).error }))
          pending.reject(error)
          if ((pending.method === 'bind' || pending.method === 'prepare') && !recoverableDesktopFailure(error.message)) this.close(error)
          return
        }
        if (pending.method === 'bind') {
          const result = message.result as { lease?: unknown } | null
          const id = result && typeof result === 'object' && !Array.isArray(result) ? result.lease : undefined
          if (!nativeLease(id) || this.revoked.has(id)) {
            const reason = nativeLease(id) ? this.revoked.get(id) : undefined
            const error = new Error(reason ? `Desktop control was revoked: ${reason}` : 'Desktop control was revoked or its native lease could not be verified.')
            pending.reject(error)
            this.close(error)
            return
          }
          this.currentNative = id
        }
        void rememberAccessibilityTrust(pending.method).catch(() => flog('desktop-permission-state', 'write-failed'))
        pending.resolve(message.result)
      })
    })
    return this.ready
  }

  private rememberRevoked(id: string, reason: string): boolean {
    if (!this.revoked.has(id) && this.revoked.size >= 128) {
      this.close(new Error('The desktop revocation history is full. Reconnect the window.'))
      return false
    }
    this.revoked.set(id, reason)
    return true
  }

  private invalidate(reason: string): void {
    this.generation++
    const prior = this.currentNative
    this.currentNative = undefined
    if (prior) this.rememberRevoked(prior, reason)
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      this.pending.delete(id)
      pending.reject(new Error(reason))
    }
  }

  private cancelNative(id: number, method?: DesktopMethod): void {
    if (method && ['observe', 'quietScan', 'quietRead', 'inspectWindow', 'listWindows', 'listApps'].includes(method) && !this.withdrawnReads.has(id)) {
      this.withdrawnReads.set(id, setTimeout(() => {
        this.close(new Error('The app provider did not return after cancellation. Its connection was retired; no action will be replayed. Read the app again to reconnect and check any uncertain actions.'))
      }, 30000))
    }
    try { this.child?.stdin.write(JSON.stringify({ id: ++this.serial, method: 'cancel', target: id }) + '\n', error => { if (error) this.close(error) }) }
    catch (error) { this.close(error instanceof Error ? error : new Error('The desktop connection failed.')) }
  }

  async request<T>(method: DesktopMethod, args: Record<string, unknown>, signal?: AbortSignal, options?: { preview?: boolean }): Promise<T> {
    signal?.throwIfAborted()
    if (!METHODS.has(method)) throw new Error('Unsupported computer action.')
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Invalid computer action.')
    if (!UNSCOPED.has(method) && (typeof args['window'] !== 'string' || !/^\d{1,20}$/.test(args['window']) || !Number.isSafeInteger(args['pid']) || Number(args['pid']) < 0)) throw new Error('Choose a valid app window.')
    if (method === 'activateWindow') flog('desktop-foreground', JSON.stringify({ lane: args['lane'] ?? null, tool: method, app: args['app'] ?? args['window'], restored: false }))
    if (this.escapeSeen && (method === 'quietSet' || method === 'quietPress')) {
      this.escapeSeen = false
      await this.request('inputState', { fresh: true }, signal)
    }
    if (method === 'stop') this.invalidate('Computer action was cancelled by Stop.')
    if (this.ended) throw new Error('Computer access ended. Reconnect the window to continue.')
    if (this.pending.size >= 32) throw new Error('Too many desktop requests are in flight.')
    if (method === 'bind' && (this.currentNative || [...this.pending.values()].some((request) => request.method === 'bind'))) throw new Error('A native control grant is already active or pending.')
    if (!options?.preview) for (const request of this.pending.values()) if (request.preview) request.cancel?.()
    const generation = this.generation
    const id = ++this.serial
    const limit = method === 'speechAsset' ? ASSET_MS : REQUEST_MS
    let line = JSON.stringify({ ...args, id, method }) + '\n'
    if (line.length > 65536) throw new Error('The desktop request is too large.')
    let cancel: () => void = () => {}
    const result = new Promise<T>((resolve, reject) => {
      const pending: PendingRequest = { method, generation, ...(options?.preview ? { preview: true } : {}), resolve: (value) => resolve(value as T), reject }
      this.pending.set(id, pending)
      const withdraw = (preempt = false) => {
        if (this.pending.get(id) !== pending) return
        this.pending.delete(id)
        clearTimeout(pending.timer)
        if (pending.sent) this.cancelNative(id, pending.preview ? undefined : method)
        const reason = signal?.reason instanceof Error ? signal.reason.message : 'Computer action was cancelled.'
        const error = new Error(`${reason} ${pending.sent ? 'It may have partly happened; read the app before retrying.' : 'The request was not sent.'}`)
        if (preempt) error.name = 'PreviewPreempted'
        else if (signal?.reason instanceof Error) error.name = signal.reason.name
        reject(error)
      }
      cancel = () => withdraw()
      pending.cancel = () => withdraw(true)
      signal?.addEventListener('abort', cancel, { once: true })
      let ready: Promise<void>
      try { ready = this.start() }
      catch (error) { this.close(error instanceof Error ? error : new Error('The desktop helper could not start.')); return }
      void ready.then(async () => {
        if ((method === 'bind' || method === 'activateWindow') && this.pending.get(id) === pending && this.child?.pid) {
          const pid = this.child.pid
          if (method === 'bind') {
            const input = await this.request<{ intervention: string }>('prepare', args)
            if (!/^\d{1,20}$/.test(input.intervention)) throw new Error('Desktop input monitoring could not be verified.')
            if (this.pending.get(id) !== pending || this.ended) return
            line = JSON.stringify({ ...args, id, method, intervention: input.intervention }) + '\n'
          }
          if (process.platform === 'win32') await new Promise<void>((done) => {
            execFile(DesktopHost.path(), ['--owner-pid', String(process.pid), '--grant-foreground', String(pid)],
              { windowsHide: true, timeout: 1500 }, (error) => {
                if (error) flog('desktop-foreground-grant', 'Foreground delegation was unavailable; checking native activation.')
                done()
              })
          })
        }
        if (this.pending.get(id) !== pending) return
        if (generation !== this.generation || this.ended || !this.child || this.child.stdin.destroyed) {
          this.pending.delete(id)
          reject(new Error('Computer action was cancelled.'))
          return
        }
        pending.timer = setTimeout(() => {
          if (this.pending.get(id) !== pending) return
          this.pending.delete(id)
          this.cancelNative(id, pending.preview ? undefined : method)
          if (method === 'bind') {
            try { this.child?.stdin.write(JSON.stringify({ id: ++this.serial, method: 'stop' }) + '\n', error => { if (error) this.close(error) }) }
            catch (error) { this.close(error instanceof Error ? error : new Error('The desktop connection failed.')) }
          }
          reject(new DOMException('This app stopped responding to this request within 30 seconds. It may have partly happened; read the app before retrying.', 'TimeoutError'))
        }, limit)
        try {
          pending.sent = true
          if (pending.preview) this.previewInFlight.add(id)
          else if (this.previewInFlight.size) this.previewWaits.set(id, Date.now())
          line = JSON.stringify({ ...JSON.parse(line), expiresAt: Date.now() + limit }) + '\n'
          this.child.stdin.write(line, (error) => { if (error) this.close(error) })
        } catch (error) { this.close(error instanceof Error ? error : new Error('The desktop request could not be sent.')) }
      }, (error: unknown) => {
        if (this.pending.get(id) !== pending) return
        this.pending.delete(id)
        reject(error instanceof Error ? error : new Error('The desktop helper could not start.'))
      }).catch((error: unknown) => {
        if (this.pending.get(id) !== pending) return
        if (error instanceof Error && (error.name === 'TimeoutError' || recoverableDesktopFailure(error.message))) {
          this.pending.delete(id)
          reject(error)
        } else this.close(error instanceof Error ? error : new Error('Foreground delegation failed.'))
      })
    })
    return signal ? result.finally(() => signal.removeEventListener('abort', cancel)) : result
  }

  close(error = new Error('Computer access ended.')): void {
    if (this.ended) return
    this.ended = true
    this.generation++
    this.currentNative = undefined
    clearTimeout(this.readyTimer)
    this.rejectReady?.(error)
    this.rejectReady = undefined
    const child = this.child
    this.child = undefined
    if (child) {
      try { child.stdin.end() } catch {}
      try { child.kill() } catch {}
    }
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error) }
    this.pending.clear()
    this.previewInFlight.clear(); this.previewWaits.clear()
    for (const timer of this.withdrawnReads.values()) clearTimeout(timer)
    this.withdrawnReads.clear()
    this.onRevoked(error.message)
  }
}
