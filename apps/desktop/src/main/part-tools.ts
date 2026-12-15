import { ANSWER_NOW, LATE_CEILING_MS, checkedSearch, handBackTool, handedText, isSearchPage, keepRead, keepSources, LOOKUP_TOOLS, PEER_BLOCKED, skipWalls, timeBoxed, type AgentTool, type HandBack } from 'core'
import type { PeerTurn } from './task-runner.js'
import { chatMenu } from './tool-kit.js'

export interface PartClock { left(): number; searchDue(): number }

export function partTools(menu: readonly AgentTool[], brief: string, clock: PartClock, sources: Set<string>, kept: string[]): AgentTool[] {
  const open = menu.find(tool => tool.name === 'open_page')
  const opener = open && keepRead(keepSources(skipWalls(open), sources), kept)
  const judged = (tool: AgentTool): AgentTool => tool.name === 'search_web' ? checkedSearch(tool, {
    ask: () => brief, due: clock.searchDue,
    ...(opener ? { read: (url: string, signal?: AbortSignal) => opener.run({ url }, { task: brief, ...(signal ? { signal } : {}) }) } : {}),
  }) : tool
  return menu.map(tool => timeBoxed(keepRead(keepSources(skipWalls(judged(tool)), sources), kept), clock.left))
}

const RESERVE_SHARE = 0.25
export const REPORT_ROUND_MS = 6_000
export const reserveOf = (window: number, scale = 1): number => Math.min(window, Math.max(REPORT_ROUND_MS * scale, window * RESERVE_SHARE))

export interface PeerWork { tools: AgentTool[]; handed: AbortSignal; begin(): void; end(): void; done(): void; timedOut(): boolean; back(): HandBack | undefined; said(): string; last(): { prompt: string; tools: AgentTool[]; signal: AbortSignal } | undefined }
export function peerWork(peer: PeerTurn, menu: AgentTool[], scale = 1): PeerWork {
  const round = new AbortController(), over = new AbortController(), sources = new Set<string>(), kept: string[] = []
  let ready: HandBack | undefined, given: HandBack | undefined, reserve: ReturnType<typeof setTimeout> | undefined, answering = false, late = false
  const remain = (): number => peer.due - Date.now(), left = (): number => remain() / scale
  const own = chatMenu(menu).filter(tool => !PEER_BLOCKED.test(tool.name))
  const reads = partTools(own.filter(tool => LOOKUP_TOOLS.has(tool.name)), peer.part.brief, { left, searchDue: () => peer.due - reserveOf(remain(), scale) }, sources, kept)
  const handBack = handBackTool(peer.part, left, (back, done) => { given = back; if (done) { ready = back; round.abort() } })
  const ceiling = setTimeout(() => { late = true; round.abort(); over.abort() }, Math.max(0, remain() + LATE_CEILING_MS * scale))
  const answerNow = (): void => { if (ready || round.signal.aborted || !(kept.length || [...sources].some(url => !isSearchPage(url)))) return; answering = true; round.abort() }
  return {
    tools: [...own.map(tool => reads.find(one => one.name === tool.name) ?? tool), handBack],
    handed: round.signal,
    begin: () => { if (peer.part.lookup && !reserve) reserve = setTimeout(answerNow, Math.max(0, remain() - reserveOf(remain(), scale))) },
    end: () => clearTimeout(reserve),
    done: () => clearTimeout(ceiling),
    timedOut: () => late && !ready,
    back: () => ready ?? given,
    said: () => (ready ?? given)?.items.map(handedText).join('\n') ?? '',
    last: () => answering && !ready && !late ? { prompt: `${ANSWER_NOW} What you read:\n${kept.join('\n\n').slice(0, 6000)}`, tools: [handBack], signal: over.signal } : undefined,
  }
}
