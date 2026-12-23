import { idleBeyond, liveCap, lowMemory, workerPool } from './worker-pool.js'

export interface PooledSession {
  readonly busy: boolean
  readonly stale: boolean
  readonly lastUsed: number
  readonly signature: string
  readonly quiet: Promise<void>
  close(): void
}

export interface Spare { session: PooledSession; drop(): void }

export interface LiveProcess { readonly busy: boolean; readonly lastUsed: number }
interface LiveRow { process: LiveProcess; close(): void }

const tables = new Set<{ sweep(): void }>()
const counted = new Set<() => LiveRow[]>()
const claims = new Set<LiveProcess>()
const holding = (process: LiveProcess): boolean => process.busy || claims.has(process)

export function claim(process: LiveProcess): () => void {
  claims.add(process)
  return () => { claims.delete(process) }
}

export function countLive(rows: () => LiveRow[]): void { counted.add(rows) }

export function trimSessions(idleMax = Infinity, opened?: LiveProcess): void {
  const rows = [...counted].flatMap(source => source())
  const keyed = rows.map((row, at) => ({ key: String(at), busy: holding(row.process) || row.process === opened, lastUsed: row.process.lastUsed }))
  for (const key of idleBeyond(keyed, liveCap(workerPool), idleMax)) rows[Number(key)]!.close()
}

export const liveRoom = (): number => liveCap(workerPool) - [...counted].reduce((n, rows) => n + rows().length, 0)

export function sweepSessions(): void {
  for (const table of tables) table.sweep()
  trimSessions()
}

setInterval(sweepSessions, 60_000).unref()
workerPool.watch(sample => { if (lowMemory(sample)) trimSessions(1) })

export class SessionTable<S extends PooledSession> {
  private readonly held = new Map<string, S>()
  private readonly loose = new Set<S>()

  constructor(private readonly spares: () => Spare[] = () => []) {
    tables.add(this)
    countLive(() => [...[...this.held].map(([key, process]) => ({ process, close: () => this.closeOne(key) })), ...[...this.loose].map(process => ({ process, close: () => process.close() })), ...this.spares().map(spare => ({ process: spare.session, close: spare.drop }))])
  }

  entries(): [string, S][] { return [...this.held] }

  quiet(key: string): Promise<void> | undefined { return this.held.get(key)?.quiet }

  busy(key: string): boolean { const session = this.held.get(key); return !!session && holding(session) }

  reuse(key: string, signature: string, fresh: boolean | undefined, fits: (session: S) => boolean = () => true): S | undefined {
    const session = this.held.get(key)
    if (!session || !fresh && !session.stale && session.signature === signature && fits(session)) return session
    this.closeOne(key)
    return undefined
  }

  keep(key: string | undefined, session: S): void {
    if (key === undefined) this.loose.add(session)
    else this.held.set(key, session)
    trimSessions(Infinity, session)
  }

  forget(key: string | undefined, session: S): void {
    if (key === undefined) this.loose.delete(session)
    else if (this.held.get(key) === session) this.held.delete(key)
  }

  closeOne(key: string): void {
    this.held.get(key)?.close()
    this.held.delete(key)
  }

  close(key: string): void {
    for (const stored of [...this.held.keys()]) if (stored === key || stored.endsWith(`:${key}`)) this.closeOne(stored)
  }

  closeAll(): void {
    for (const session of [...this.held.values(), ...this.loose]) session.close()
    this.held.clear()
    this.loose.clear()
  }

  sweep(): void {
    for (const spare of this.spares()) if (spare.session.stale) spare.drop()
    for (const [key, session] of [...this.held]) if (session.stale && !holding(session)) this.closeOne(key)
  }
}
