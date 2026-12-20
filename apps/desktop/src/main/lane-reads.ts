export type LaneRead<P> = <T>(lane: string, signal: AbortSignal | undefined, work: (tab: () => Promise<P>, visible: boolean) => Promise<T>) => Promise<T>

export function laneReads<P extends { close(): Promise<void> }>(most: number, visibleTab: (lane: string) => Promise<P>, readingTab: () => Promise<P>, abortable: <T>(work: Promise<T>, signal?: AbortSignal) => Promise<T>): LaneRead<P> {
  const lanes = new Map<string, { count: number; visible: boolean; waiting: (() => void)[] }>()
  return async (lane, signal, work) => {
    const held = lanes.get(lane) ?? { count: 0, visible: false, waiting: [] }
    lanes.set(lane, held)
    while (held.count >= most) await abortable(new Promise<void>(go => held.waiting.push(go)), signal)
    held.count++
    const visible = !held.visible
    if (visible) held.visible = true
    const opened: Promise<P>[] = []
    try {
      return await work(visible ? () => visibleTab(lane) : () => { const tab = readingTab(); opened.push(tab); return tab }, visible)
    } finally {
      held.count--
      if (visible) held.visible = false
      for (const tab of opened) void tab.then(page => page.close()).catch(() => undefined)
      for (const go of held.waiting.splice(0)) go()
    }
  }
}
