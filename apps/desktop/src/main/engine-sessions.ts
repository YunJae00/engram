import { idleBeyond, warmCap, workerPool } from './worker-pool.js'

export interface PooledSession {
  readonly busy: boolean
  readonly stale: boolean
  readonly lastUsed: number
  readonly signature: string
  close(): void
}

export interface Spare { session: PooledSession; drop(): void }

const tables = new Set<{ sweep(): void; trim(cap: number): void }>()

export function sweepSessions(): void {
  for (const table of tables) { table.sweep(); table.trim(warmCap(workerPool)) }
}

setInterval(sweepSessions, 60_000).unref()

export class SessionTable<S extends PooledSession> {
  private readonly held = new Map<string, S>()
  private readonly loose = new Set<S>()

  constructor(private readonly spares: () => Spare[] = () => []) { tables.add(this) }

  entries(): [string, S][] { return [...this.held] }

  busy(key: string): boolean { return !!this.held.get(key)?.busy }

  reuse(key: string, signature: string, fresh: boolean | undefined, fits: (session: S) => boolean = () => true): S | undefined {
    const session = this.held.get(key)
    if (!session || !fresh && !session.stale && session.signature === signature && fits(session)) return session
    this.closeOne(key)
    return undefined
  }

  keep(key: string | undefined, session: S): void {
    if (key === undefined) this.loose.add(session)
    else this.held.set(key, session)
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
    for (const [key, session] of [...this.held]) if (session.stale && !session.busy) this.closeOne(key)
  }

  trim(cap: number): void {
    const spares = new Map(this.spares().map((spare, at) => [`\n${at}`, spare]))
    const rows = [...this.held, ...[...spares].map(([key, spare]) => [key, spare.session] as const)].map(([key, one]) => ({ key, busy: one.busy, lastUsed: one.lastUsed }))
    for (const key of idleBeyond(rows, cap)) { const spare = spares.get(key); if (spare) spare.drop(); else this.closeOne(key) }
  }
}
