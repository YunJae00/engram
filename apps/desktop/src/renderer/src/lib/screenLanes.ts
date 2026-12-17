import { useSyncExternalStore } from 'react'
import { api } from '../api.js'

let lanes: readonly string[] = []
let asked = false
const listeners = new Set<() => void>()
const publish = (next: readonly string[]) => { lanes = next; for (const listener of listeners) listener() }

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (!asked) {
    asked = true
    let heard = false
    api.onEvent(event => { if (event.type === 'agent:lanes') { heard = true; publish(event.lanes) } })
    void api.agentLanes().then(open => { if (!heard) publish(open) }).catch(() => undefined)
  }
  return () => { listeners.delete(listener) }
}

export const useScreenLanes = (): readonly string[] => useSyncExternalStore(subscribe, () => lanes, () => lanes)
