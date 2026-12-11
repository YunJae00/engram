import { useSyncExternalStore } from 'react'
import type { EngramEvent } from '../../../shared/types.js'

interface WebPaneState {
  attention?: boolean
  folded: boolean
  wanted: boolean
  expanded: boolean
  floating: boolean
  compact: boolean
  phase: 'idle' | 'working' | 'aside'
}
const EMPTY: WebPaneState = { folded: false, wanted: false, expanded: false, floating: false, compact: false, phase: 'idle' }
const lanes = new Map<string, WebPaneState>()
const listeners = new Set<() => void>()
export function paneMode(pane: WebPaneState): 'card' | 'side' | 'full' {
  if (pane.floating || (pane.compact && !pane.wanted)) return 'card'
  return pane.compact || pane.expanded ? 'full' : 'side'
}
export function pageShown(pane: WebPaneState, present: boolean): 'card' | 'side' | 'full' | null {
  return pane.folded || !(pane.wanted || present) ? null : paneMode(pane)
}
function state(lane: string): WebPaneState { return lanes.get(lane) ?? EMPTY }
function set(lane: string, change: Partial<WebPaneState>): void {
  const before = state(lane)
  const next = { ...before, ...change }
  if ((Object.keys(next) as (keyof WebPaneState)[]).every(key => next[key] === before[key])) return
  lanes.set(lane, next)
  for (const listener of listeners) listener()
}

export const webPane = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
  getSnapshot: state,
  open(lane: string): void { set(lane, { folded: false, wanted: true, floating: false, expanded: false }) },
  preview(lane: string): void { set(lane, { folded: false, wanted: true, floating: true, expanded: false }) },
  fold(lane: string): void { set(lane, { folded: true, expanded: false }) },
  expand(lane: string, expanded: boolean): void { set(lane, { folded: false, wanted: true, floating: false, expanded }) },
  resize(lane: string, compact: boolean): void { set(lane, { compact }) },
  attention(lane: string): void { set(lane, { attention: true, ...(paneMode(state(lane)) === 'full' ? { expanded: false, floating: true } : {}) }) },
  handleEvent(event: EngramEvent): boolean {
    if (!('channel' in event) || !event.channel) return false
    const lane = event.channel
    if (event.type === 'bot:working' && event.working) set(lane, { attention: false })
    if (event.type === 'press:ask' || event.type === 'routine:submit' || (event.type === 'chat:done' && !!event.options?.length)) webPane.attention(lane)
    if (event.type === 'chat:done' || event.type === 'chat:error') set(lane, { phase: 'idle' })
    if (event.type === 'routine:step') {
      const entering = state(lane).phase === 'idle'
      set(lane, { phase: 'working', ...(entering ? { folded: false, wanted: true, floating: true, expanded: false } : {}) })
      return entering
    }
    if (event.type !== 'bot:step') return false
    const tool = /^([a-z_]+):/.exec(event.line)?.[1] ?? ''
    if (/^(open_page|search_web|read_open_page|look|press|type_text|choose|scroll|hover|press_key|press_point|reveal|click_on|type_into)$/.test(tool)) {
      const entering = state(lane).phase === 'idle'
      set(lane, { phase: 'working', ...(entering ? { folded: false, wanted: true, floating: true, expanded: false } : {}) })
      return entering
    }
    if (tool === 'aside' || tool === 'resume') {
      if (state(lane).phase !== 'idle') set(lane, { phase: tool === 'aside' ? 'aside' : 'working' })
    } else if (/^(app_(read|set|press|text)$|excel_|ppt_|word_|outlook_|desktop_|read_desktop|look_desktop|read_live_document|edit_live_document|open_app)/.test(tool)) set(lane, { phase: 'idle' })
    return false
  },
}
export function useWebPane(lane: string): WebPaneState {
  return useSyncExternalStore(webPane.subscribe, () => state(lane))
}
