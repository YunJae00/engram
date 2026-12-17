import { createContext, useContext, useEffect, useSyncExternalStore } from 'react'

declare global { interface Window { engramOutputs: { info(id: string): Promise<{ size: number; previous?: string[]; thumb?: { data: Uint8Array; mime: string } }> } } }

type Info = ReturnType<typeof window.engramOutputs.info>

export const ChatFiles = createContext('')
export type DocTab = { id: string; name: string; at: number }
const ASKED = 'engram:open-doc'
const TEXT = /\.(md|txt|csv|tsv|json)$/i
const EMPTY: readonly DocTab[] = []
const rooms = new Map<string, readonly DocTab[]>()
const earlier = new Map<string, readonly string[]>()
const infos = new Map<string, Info>()
const listeners = new Set<() => void>()
let version = 0
const emit = () => { version++; for (const listener of listeners) listener() }
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }

export const nameOf = (id: string): string => id.replace(/^[0-9a-f-]{36}-/, '')

export function fileInfo(id: string): Info {
  let info = infos.get(id)
  if (!info) {
    infos.set(id, info = window.engramOutputs.info(id))
    info.then(found => { earlier.set(id, found.previous ?? []); emit() }, () => infos.delete(id))
  }
  return info
}

export function newerVersion(id: string, linked: readonly string[], previous: (id: string) => readonly string[] | undefined): string | undefined {
  return linked.slice(linked.indexOf(id) + 1).filter(later => previous(later)?.includes(id)).at(-1)
}

export function useNewer(id: string): string | undefined {
  const chat = useContext(ChatFiles)
  useEffect(() => { for (const one of chat.split('\n').filter(Boolean)) void fileInfo(one).catch(() => undefined) }, [chat])
  useSyncExternalStore(subscribe, () => version, () => version)
  return newerVersion(id, chat.split('\n'), one => earlier.get(one))
}

function take(room: string): void {
  const asked = JSON.parse(localStorage.getItem(ASKED) ?? 'null') as { room: string; id: string } | null
  if (asked?.room !== room) return
  localStorage.removeItem(ASKED)
  rooms.set(room, [...(rooms.get(room) ?? EMPTY).filter(tab => tab.id !== asked.id), { id: asked.id, name: nameOf(asked.id), at: Date.now() }])
  emit()
}

function showDoc(room: string, id: string): void {
  localStorage.setItem(ASKED, JSON.stringify({ room, id }))
  window.dispatchEvent(new Event(ASKED))
}

export function openFile(room: string, id: string): void {
  if (TEXT.test(id)) showDoc(room, id)
  else void window.engram.artifactOpen(id).catch(() => showDoc(room, id))
}

export function useDocTabs(room: string): readonly DocTab[] {
  useEffect(() => {
    const look = () => take(room)
    look()
    window.addEventListener('storage', look)
    window.addEventListener(ASKED, look)
    return () => { window.removeEventListener('storage', look); window.removeEventListener(ASKED, look) }
  }, [room])
  const tabs = () => rooms.get(room) ?? EMPTY
  return useSyncExternalStore(subscribe, tabs, tabs)
}
