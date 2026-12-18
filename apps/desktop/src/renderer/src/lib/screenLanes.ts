import { useSyncExternalStore } from 'react'
import type { EngramEvent } from '../../../shared/types.js'
import { api } from '../api.js'

function laneList(type: 'agent:lanes' | 'agent:taken', ask: () => Promise<string[]>): () => readonly string[] {
  let lanes: readonly string[] = []
  let asked = false
  const listeners = new Set<() => void>()
  const publish = (next: readonly string[]) => { lanes = next; for (const listener of listeners) listener() }
  const subscribe = (listener: () => void): () => void => {
    listeners.add(listener)
    if (!asked) {
      asked = true
      let heard = false
      api.onEvent((event: EngramEvent) => { if (event.type === type) { heard = true; publish(event.lanes) } })
      void ask().then(open => { if (!heard) publish(open) }).catch(() => undefined)
    }
    return () => { listeners.delete(listener) }
  }
  return () => useSyncExternalStore(subscribe, () => lanes, () => lanes)
}

export const useScreenLanes = laneList('agent:lanes', () => api.agentLanes())
export const useTakenLanes = laneList('agent:taken', () => api.agentTaken())
