export interface Closable { isDestroyed(): boolean; once(event: 'closed', listener: () => void): unknown }

export const liveWindow = <W extends Closable>(win: W | null | undefined): W | undefined => win && !win.isDestroyed() ? win : undefined

export interface HeldWindow<W extends Closable> { get(): W | undefined; set(win: W | undefined): void }

export function heldWindow<W extends Closable>(closed?: (win: W) => void): HeldWindow<W> {
  let held: W | undefined
  return {
    get: () => liveWindow(held),
    set(win) {
      if (win === held) return
      held = win
      win?.once('closed', () => { if (held !== win) return; held = undefined; closed?.(win) })
    },
  }
}

export interface HeldWindows<K, W extends Closable> {
  get(key: K): W | undefined
  set(key: K, win: W): void
  delete(key: K): void
  clear(): void
  entries(): [K, W][]
  values(): W[]
}

export function heldWindows<K, W extends Closable>(closed?: (key: K, win: W) => void): HeldWindows<K, W> {
  const held = new Map<K, W>()
  const entries = () => [...held].filter(([, win]) => !win.isDestroyed())
  return {
    get: key => liveWindow(held.get(key)),
    set(key, win) {
      if (held.get(key) === win) return
      held.set(key, win)
      win.once('closed', () => { if (held.get(key) !== win) return; held.delete(key); closed?.(key, win) })
    },
    delete: key => { held.delete(key) },
    clear: () => held.clear(),
    entries,
    values: () => entries().map(([, win]) => win),
  }
}
