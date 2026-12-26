import { AsyncLocalStorage } from 'node:async_hooks'
import { execFile } from 'node:child_process'
import os from 'node:os'
import { promisify } from 'node:util'
import type { ToolSessionJob } from 'core'
import { flog } from './flog.js'
import { apartFromTurn } from './model-call-metrics.js'

const MB = 1024 * 1024
const WORKER_BYTES = 600 * MB
const MAX_BASE = 8
const SIDE_BY_SIDE = 3

export function workerBase(totalBytes: number, cores: number): number {
  const memBase = Math.floor((totalBytes * 0.4) / WORKER_BYTES)
  const cpuBase = Math.max(1, cores - 1)
  return Math.min(MAX_BASE, Math.max(1, Math.min(memBase, cpuBase)))
}

export interface Sample { freePct: number; swapGrowthBytes: number; cpuBusyPct: number }
interface TargetState { target: number; healthy: number }

export const lowMemory = (s: Sample): boolean => s.freePct < 25 || s.swapGrowthBytes > 64 * MB

export function nextTarget(state: TargetState, base: number, s: Sample, jobParts = 0): TargetState {
  const clamp = (n: number): number => Math.min(base, Math.max(SIDE_BY_SIDE, n))
  if (lowMemory(s)) return { target: clamp(state.target - 1), healthy: 0 }
  if (s.cpuBusyPct > 90) return { target: clamp(Math.max(state.target - 1, Math.min(state.target, jobParts + 1))), healthy: 0 }
  if (s.freePct >= 40 && s.swapGrowthBytes <= 0 && s.cpuBusyPct < 70) {
    const healthy = state.healthy + 1
    if (healthy >= 2 && state.target < base) return { target: clamp(state.target + 1), healthy: 0 }
    return { target: clamp(state.target), healthy }
  }
  return { target: clamp(state.target), healthy: 0 }
}

export function cpuBusyFromTimes(prev: os.CpuInfo[], next: os.CpuInfo[]): number {
  if (prev.length !== next.length) return 0
  let total = 0
  let idle = 0
  next.forEach((cpu, i) => {
    const before = prev[i]!.times
    const t = cpu.times
    total += t.user + t.nice + t.sys + t.irq + t.idle - (before.user + before.nice + before.sys + before.irq + before.idle)
    idle += t.idle - before.idle
  })
  return total <= 0 ? 0 : 100 * (1 - idle / total)
}

export function parseMacSysctl(out: string): { freePct?: number; swapUsedBytes?: number } {
  const [level, swap] = out.split('\n')
  const parsed: { freePct?: number; swapUsedBytes?: number } = {}
  const pct = Number.parseInt(level?.trim() ?? '', 10)
  if (Number.isFinite(pct) && pct >= 0 && pct <= 100) parsed.freePct = pct
  const used = /used = ([\d.]+)([KMG])/.exec(swap ?? '')
  if (used) parsed.swapUsedBytes = Number(used[1]) * { K: 1024, M: MB, G: 1024 * MB }[used[2] as 'K' | 'M' | 'G']
  return parsed
}

export function idleBeyond(rows: { key: string; busy: boolean; lastUsed: number }[], cap: number, idleMax = Infinity): string[] {
  const idle = rows.filter(row => !row.busy).sort((a, b) => a.lastUsed - b.lastUsed)
  const keep = Math.min(idleMax, Math.max(0, cap - (rows.length - idle.length)))
  return idle.slice(0, Math.max(0, idle.length - keep)).map(row => row.key)
}

export const waitLine = (korean: boolean): string => (korean ? '앞 일 끝나는 대로 바로 할게요.' : 'I will start as soon as the current job finishes.')

interface SamplerDeps {
  platform?: NodeJS.Platform
  os?: Pick<typeof os, 'freemem' | 'totalmem' | 'cpus'>
  sysctl?: () => Promise<string>
  cacheMs?: number
  now?: () => number
}

const macSysctl = async (): Promise<string> => (await promisify(execFile)('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_level', 'vm.swapusage'], { timeout: 1000 })).stdout

export function sampler(deps: SamplerDeps = {}): () => Promise<Sample> {
  const sys = deps.os ?? os
  const sysctl = deps.sysctl ?? macSysctl
  let prevSwap: number | undefined
  let prevCpus: os.CpuInfo[] | undefined
  const now = deps.now ?? Date.now
  const cacheMs = deps.cacheMs ?? 1000
  let cached: { at: number; sample: Sample } | undefined
  return async () => {
    const platform = deps.platform ?? process.platform
    const freePct = (sys.freemem() / sys.totalmem()) * 100
    const cpuBusy = (): number => {
      const cpus = sys.cpus(), busy = prevCpus ? cpuBusyFromTimes(prevCpus, cpus) : 0
      prevCpus = cpus
      return busy
    }
    if (platform !== 'darwin') return { freePct, swapGrowthBytes: 0, cpuBusyPct: cpuBusy() }
    if (cached && now() - cached.at < cacheMs) return cached.sample
    const mac = await sysctl().then(parseMacSysctl, () => ({}) as ReturnType<typeof parseMacSysctl>)
    const swapGrowthBytes = mac.swapUsedBytes !== undefined && prevSwap !== undefined ? Math.max(0, mac.swapUsedBytes - prevSwap) : 0
    if (mac.swapUsedBytes !== undefined) prevSwap = mac.swapUsedBytes
    const sample = { freePct: mac.freePct ?? freePct, swapGrowthBytes, cpuBusyPct: cpuBusy() }
    cached = { at: now(), sample }
    return sample
  }
}

type Rank = 0 | 1 | 2
interface TurnScope { interactive: boolean; job?: boolean; korean?: boolean; say?: (line: string) => void; waited?: (ms: number) => void; inside?: boolean; lease?: Lease }
const scope = new AsyncLocalStorage<TurnScope>()
export function withTurnPriority<T>(value: Omit<TurnScope, 'inside' | 'lease'>, run: () => T): T { return scope.run(value, run) }
export function asBackground<T>(run: () => T): T { return scope.run({ interactive: false }, run) }
export function asPersonJob<T>(run: () => T): T { return scope.run({ interactive: false, job: true }, run) }
export function asChore<T>(run: () => T): T { return asBackground(() => apartFromTurn(run)) }
const rankOf = (store: TurnScope | undefined): Rank => store?.interactive ? 2 : store?.lease ? store.lease.rank : store?.job ? 1 : 0
const ranked = (rank: Rank): Pick<TurnScope, 'interactive' | 'job'> => ({ interactive: rank === 2, job: rank === 1 })
export function insideSlot<T>(run: () => T): T { return scope.run({ interactive: false, inside: true, lease: scope.getStore()?.lease }, run) }
export function inCallerSlot<T>(run: () => T): T { return scope.run({ interactive: false, inside: true }, run) }
export const currentLease = (): Lease | undefined => scope.getStore()?.lease
export function inTurnSlot<T>(lease: Lease | undefined, run: () => T): T { return lease ? withLease(lease, run) : insideSlot(run) }
export function withLease<T>(lease: Lease, run: () => T): T { return scope.run({ interactive: false, inside: true, lease }, run) }
export function slotted(job: ToolSessionJob, lease: Lease): ToolSessionJob {
  const native = job.native
  return {
    ...job,
    tools: job.tools.map(tool => ({ ...tool, run: args => inTurnSlot(lease, () => tool.run(args)) })),
    ...(native ? { native: { ...native, decide: (name, input, signal) => inTurnSlot(lease, () => native.decide(name, input, signal)) } } : {}),
  }
}
export async function whileWaitingForPerson<T>(run: () => Promise<T>): Promise<T> {
  const lease = scope.getStore()?.lease
  if (!lease) return run()
  lease.pause()
  try { return await run() } finally { await lease.resume() }
}

export const lendingSlot = <A extends unknown[], R>(ask: (...args: A) => Promise<R>) => (...args: A): Promise<R> => whileWaitingForPerson(() => ask(...args))

const NO_SLOT = (): void => undefined
export class Lease {
  private free: (() => void) | null
  private pauses = 0
  private ended = false
  private readonly children = new Set<Lease>()
  private chain: Promise<void> = Promise.resolve()
  private regain: Promise<void> | null = null
  constructor(private readonly pool: WorkerPool, free: (() => void) | null, readonly rank: Rank, private readonly signal?: AbortSignal, private readonly parent?: Lease, private readonly unlock?: () => void) {
    this.free = free
    parent?.children.add(this)
  }
  private get root(): Lease { return this.parent ? this.parent.root : this }
  private working(): boolean { return !this.ended && this.pauses === 0 && this.children.size === 0 }
  private needed(): boolean { return this.working() || [...this.children].some(child => child.needed()) }
  get held(): boolean { return !this.ended && this.root.free !== null }
  pause(): void { this.pauses++; this.root.settle() }
  async resume(): Promise<void> {
    if (this.pauses > 0) this.pauses--
    this.root.settle()
    if (this.pauses === 0 && !this.ended) await this.root.regain
  }
  borrow(): Promise<() => void> {
    let unlock!: () => void
    const next = new Promise<void>(resolve => { unlock = resolve })
    const ready = this.chain
    this.chain = ready.then(() => next)
    return ready.then(() => { let done = false; return () => { if (!done) { done = true; unlock() } } })
  }
  end(): void {
    if (this.ended) return
    this.ended = true
    const root = this.root
    this.detach()
    root.settle()
  }
  private detach(): void {
    if (!this.ended || this.children.size > 0 || !this.parent?.children.has(this)) return
    this.parent.children.delete(this)
    this.unlock?.()
    this.parent.detach()
  }
  private settle(): void {
    if (this.free === NO_SLOT) return
    const need = this.needed()
    if (!need && this.free) { const free = this.free; this.free = null; free(); return }
    if (!need || this.free || this.regain || this.signal?.aborted) return
    this.regain = (async () => {
      const free = await scope.run(ranked(this.rank), () => this.pool.acquire(this.signal))
      this.regain = null
      if (free && this.needed() && !this.free) this.free = free
      else free?.()
    })()
  }
}

interface Waiter { rank: Rank; ready: boolean; grant(release: () => void): void; timer?: NodeJS.Timeout }

export class WorkerPool {
  readonly base: number
  target: number
  running = 0
  private people = 0
  private jobParts = 0
  private healthy = 0
  private readonly waiters: Waiter[] = []
  private sampling: Promise<void> | null = null
  private ticker: NodeJS.Timeout | undefined
  private readonly sample: () => Promise<Sample>
  private readonly intervalMs: number
  private readonly log: (line: string) => void
  private readonly watchers = new Set<(s: Sample, from: number, to: number) => void>()
  private building = 0
  private readonly builders: (() => void)[] = []

  constructor(opts: { base: number; sample: () => Promise<Sample>; intervalMs?: number; log?: (line: string) => void }) {
    this.base = opts.base
    this.target = opts.base
    this.sample = opts.sample
    this.intervalMs = opts.intervalMs ?? 5000
    this.log = opts.log ?? (line => flog('worker-pool', line))
  }

  get queued(): number { return this.waiters.length }

  watch(listener: (s: Sample, from: number, to: number) => void): void { this.watchers.add(listener) }

  buildSlot(): Promise<() => void> {
    return new Promise(resolve => {
      const grant = (): void => {
        this.building++
        let done = false
        resolve(() => { if (done) return; done = true; this.building--; this.builders.shift()?.() })
      }
      if (this.building < buildCap(this)) grant()
      else this.builders.push(grant)
    })
  }

  acquire(signal?: AbortSignal): Promise<(() => void) | null> {
    if (signal?.aborted) return Promise.resolve(null)
    const store = scope.getStore()
    if (store?.inside) return this.lease(signal).then(lease => lease && (() => lease.end()))
    if (!this.ticker) {
      this.ticker = setInterval(() => void this.sampleNow(), this.intervalMs).unref()
      this.log(`base ${this.base}`)
    }
    const since = Date.now()
    return new Promise(resolve => {
      const onAbort = (): void => {
        const at = this.waiters.indexOf(waiter)
        if (at < 0) return
        this.waiters.splice(at, 1)
        clearTimeout(waiter.timer)
        resolve(null)
        this.pump()
      }
      const waiter: Waiter = { rank: rankOf(store), ready: false, grant: release => { signal?.removeEventListener('abort', onAbort); store?.waited?.(Date.now() - since); resolve(release) } }
      const say = store?.say
      if (waiter.rank === 2 && say) waiter.timer = setTimeout(() => say(waitLine(store.korean === true)), 2000)
      this.waiters.push(waiter)
      signal?.addEventListener('abort', onAbort, { once: true })
      void this.sampleNow().finally(() => { waiter.ready = true; this.pump() })
    })
  }

  sampleNow(): Promise<void> {
    this.sampling ??= (async () => {
      try {
        const s = await this.sample()
        const old = this.target
        const next = nextTarget({ target: this.target, healthy: this.healthy }, this.base, s, this.jobParts + this.waiters.filter(w => w.rank === 1).length)
        this.target = next.target
        this.healthy = next.healthy
        if (old !== next.target) {
          this.log(`target ${old} -> ${next.target} (free ${Math.round(s.freePct)}%, swap +${Math.round(s.swapGrowthBytes / MB)} MB, cpu ${Math.round(s.cpuBusyPct)}%)`)
        }
        for (const listener of this.watchers) listener(s, old, next.target)
      } catch (err) {
        this.log(`sample failed, target held at ${this.target}: ${err instanceof Error ? err.message : String(err)}`)
      } finally {
        this.sampling = null
      }
      this.pump()
    })()
    return this.sampling
  }

  stop(): void {
    clearInterval(this.ticker)
    this.ticker = undefined
  }

  private pump(): void {
    for (;;) {
      const ready = this.waiters.filter(w => w.ready)
      const next = ready.find(w => w.rank === 2) ?? ready.find(w => w.rank === 1) ?? ready[0]
      if (!next) return
      if (this.running >= this.target && !(next.rank === 2 && this.people === 0)) return
      this.waiters.splice(this.waiters.indexOf(next), 1)
      clearTimeout(next.timer)
      next.grant(this.take(next.rank))
    }
  }

  private take(rank: Rank): () => void {
    this.running++
    if (rank === 2) this.people++
    if (rank === 1) this.jobParts++
    let done = false
    return () => {
      if (done) return
      done = true
      this.running--
      if (rank === 2) this.people--
      if (rank === 1) this.jobParts--
      this.pump()
    }
  }

  async lease(signal?: AbortSignal): Promise<Lease | null> {
    if (signal?.aborted) return null
    const store = scope.getStore()
    const rank = rankOf(store)
    const parent = store?.inside ? store.lease : undefined
    if (store?.inside && !parent) return new Lease(this, NO_SLOT, rank, signal)
    if (parent) {
      if (this.running < this.target && this.waiters.length === 0) return new Lease(this, this.take(rank), rank, signal)
      if (parent.held) {
        const unlock = await parent.borrow()
        if (signal?.aborted) { unlock(); return null }
        if (parent.held) return new Lease(this, null, rank, signal, parent, unlock)
        unlock()
      }
    }
    const free = await scope.run({ ...ranked(rank), waited: store?.waited }, () => this.acquire(signal))
    return free ? new Lease(this, free, rank, signal) : null
  }
}

export const liveCap = (pool: Pick<WorkerPool, 'base'>): number => pool.base
export const buildCap = (pool: Pick<WorkerPool, 'base'>): number => Math.max(1, Math.floor(liveCap(pool) / 2))

export const workerPool = new WorkerPool({ base: workerBase(os.totalmem(), os.cpus().length), sample: sampler() })
