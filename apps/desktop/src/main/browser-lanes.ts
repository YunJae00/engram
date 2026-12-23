import type { Page } from 'playwright-core'

export class BrowserLanes {
  private current = new Map<string, Page>()
  private members = new Map<string, Set<Page>>()
  private owners = new WeakMap<Page, string>()
  private lastUrls = new Map<string, string>()

  constructor(private restored: (page: Page, lane: string) => void, private changed: () => void = () => undefined) {}

  get size(): number { return this.current.size }
  open(): string[] { return [...this.current.keys()] }
  get(lane: string): Page | undefined { return this.current.get(lane) }
  lastUrl(lane: string): string | undefined {
    const current = this.current.get(lane)?.url()
    return current && current !== 'about:blank' ? current : this.lastUrls.get(lane)
  }
  owner(page: Page): string | null { return this.owners.get(page) ?? null }
  pages(lane: string): Page[] { return [...(this.members.get(lane) ?? [])] }

  set(lane: string, page: Page): void {
    if (page.isClosed()) return
    const owner = this.owners.get(page)
    if (owner && owner !== lane) throw new Error('This browser page belongs to another conversation')
    const fresh = !this.current.has(lane)
    this.current.set(lane, page)
    if (fresh) this.changed()
    if (this.owners.has(page)) return
    this.owners.set(page, lane)
    const members = this.members.get(lane) ?? new Set<Page>()
    members.add(page)
    this.members.set(lane, members)
    page.once('close', () => {
      if (this.owners.get(page) !== lane) return
      this.owners.delete(page)
      members.delete(page)
      if (this.current.get(lane) !== page) return
      this.lastUrls.set(lane, page.url())
      const previous = [...members].reverse().find((one) => !one.isClosed())
      if (previous) {
        this.current.set(lane, previous)
        this.restored(previous, lane)
      } else {
        this.current.delete(lane)
        this.members.delete(lane)
        this.changed()
      }
    })
  }

  delete(lane: string): void {
    this.drop(lane)
    this.lastUrls.delete(lane)
  }

  drop(lane: string): void {
    const page = this.current.get(lane)
    if (page) this.lastUrls.set(lane, page.url())
    for (const page of this.members.get(lane) ?? []) this.owners.delete(page)
    this.members.delete(lane)
    if (this.current.delete(lane)) this.changed()
  }

  clear(): void {
    for (const [lane, page] of this.current) this.lastUrls.set(lane, page.url())
    const had = this.current.size > 0
    this.current.clear()
    this.members.clear()
    this.owners = new WeakMap()
    if (had) this.changed()
  }
}
