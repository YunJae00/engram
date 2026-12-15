import { useEffect, type RefObject } from 'react'
import type { SentMark } from 'core'
import type { RoomJobsDto, RoomPartState } from '../../../shared/ipc-types-1.js'

const fold = (states: readonly RoomPartState[]): RoomPartState => states.some(one => one === 'running') ? 'running' : states.some(one => one === 'queued') ? 'queued' : states.some(one => one === 'waiting') ? 'waiting' : states.some(one => one === 'failed') ? 'failed' : states.some(one => one === 'stopped') ? 'stopped' : states.some(one => one === 'partial') ? 'partial' : 'done'

export function markerState(mark: SentMark, jobs: RoomJobsDto): RoomPartState {
  const job = jobs.jobs.find(one => one.id === mark.job)
  if (!job) return mark.state
  const parts = job.parts.filter(part => mark.parts.includes(part.id))
  return parts.length ? fold(parts.map(part => part.state)) : mark.state
}

export const runsIn = (jobs: RoomJobsDto, room: string): boolean => jobs.jobs.some(job => job.parts.some(part => part.receiver?.id === room && part.state === 'running'))

export type RoomWork = { busy: boolean; workLines: string[]; jobs: RoomJobsDto }

export const roomWork = (thread: { busy: boolean; workLines: string[] }, jobs: RoomJobsDto, room: string): RoomWork => ({ busy: thread.busy || runsIn(jobs, room), workLines: thread.workLines, jobs })

export function partQuiet(messages: readonly { role: string; job?: string; part?: string; by?: unknown; text: string }[], index: number, jobs: RoomJobsDto): boolean {
  const message = messages[index]
  if (!message || message.role !== 'user' || !message.by || !message.job || !message.part) return false
  const part = jobs.jobs.find(job => job.id === message.job)?.parts.find(one => one.id === message.part)
  if (!part || part.state === 'queued' || part.state === 'running' || part.state === 'waiting' || part.result) return false
  return !messages.slice(index + 1).some(later => later.role === 'assistant' && later.job === message.job && later.part === message.part && later.text.trim())
}

export function partNote(messages: Parameters<typeof partQuiet>[0], index: number, jobs: RoomJobsDto): 'inbox.queuedBot' | 'inbox.stopped' | 'sent.noResult' | undefined {
  const message = messages[index]
  const part = message?.role === 'user' && message.by && message.job && message.part ? jobs.jobs.find(job => job.id === message.job)?.parts.find(one => one.id === message.part) : undefined
  if (part?.state === 'queued') return 'inbox.queuedBot'
  if (part?.state === 'stopped') return 'inbox.stopped'
  return partQuiet(messages, index, jobs) ? 'sent.noResult' : undefined
}

export function placeSent<T extends { sent?: unknown; role: string }>(messages: readonly T[]): T[] {
  const out: T[] = []
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]!
    if (!message.sent) { out.push(message); continue }
    const held: T[] = [message]
    let next = i + 1
    while (next < messages.length && messages[next]!.sent) held.push(messages[next++]!)
    const answer = messages[next]
    if (answer && answer.role === 'assistant' && !answer.sent) { out.push(answer); out.push(...held); i = next }
    else { out.push(...held); i = next - 1 }
  }
  return out
}

export const briefKey = (job: string, part: string): string => `brief:${job}:${part}`

const SENT_TURN = 'engram:sent-turn'

export const aimSent = (room: string, turn: string): void => localStorage.setItem(SENT_TURN, JSON.stringify({ room, turn }))

export const senderMark = (message: { role: string; by?: { id: string } | undefined; job?: string | undefined; part?: string | undefined }, jobs: RoomJobsDto): { room: string; key: string } | undefined => {
  if (message.role !== 'user' || !message.by) return undefined
  const part = message.job && message.part ? jobs.jobs.find(job => job.id === message.job)?.parts.find(one => one.id === message.part) : undefined
  return part?.marker ?? { room: message.by.id, key: '' }
}

function aimAt(node: Element): void {
  node.setAttribute('data-motion', 'aimed')
  const page = node.ownerDocument as Document | null
  if (!page) return
  const clear = () => {
    node.removeAttribute('data-motion')
    page.removeEventListener('pointerdown', clear, true)
    page.removeEventListener('keydown', clear, true)
  }
  page.addEventListener('pointerdown', clear, true)
  page.addEventListener('keydown', clear, true)
}

export function scrollSent(room: string, root: ParentNode | null): void {
  const raw = root && localStorage.getItem(SENT_TURN)
  if (!raw) return
  let goal: { room?: string; turn?: string }
  try { goal = JSON.parse(raw) as { room?: string; turn?: string } } catch { return }
  if (goal.room !== room || !goal.turn) return
  const node = [...root.querySelectorAll('[data-turn]')].find(one => one.getAttribute('data-turn') === goal.turn)
  if (!node) return
  node.scrollIntoView({ block: 'center' })
  aimAt(node)
  ;(root as Partial<Element>).closest?.('.bots-chat')?.querySelector('textarea')?.focus({ preventScroll: true })
  localStorage.removeItem(SENT_TURN)
}

export function useSentTurn(room: string, list: RefObject<HTMLElement | null>, messages: unknown): void {
  useEffect(() => { scrollSent(room, list.current) }, [room, list, messages])
  useEffect(() => {
    const go = () => scrollSent(room, list.current)
    window.addEventListener('storage', go)
    return () => window.removeEventListener('storage', go)
  }, [room, list])
}
