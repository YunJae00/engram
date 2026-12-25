import { ANSWER_NOW, LATE_CEILING_MS, TEAM_ANSWER_MS, LOOKUP_MAX_CALLS, checkedSearch, handBackTool, handedText, isSearchPage, keepNames, keepRead, keepSources, loadBots, LOOKUP_TOOLS, memberTask, peerPersona, skipWalls, teammateOf, timeBoxed, withNotes, type AgentTool, type HandBack, type Persona, type VaultPaths } from 'core'
import type { PeerTurn } from './task-runner.js'
import { roleMenu } from './tool-kit.js'

export interface PartClock { left(): number; searchDue(): number }

export function partTools(menu: readonly AgentTool[], brief: () => string, clock: PartClock, sources: Set<string>, kept: string[]): AgentTool[] {
  const open = menu.find(tool => tool.name === 'open_page')
  const opener = open && keepRead(keepSources(skipWalls(open), sources), kept)
  const judged = (tool: AgentTool): AgentTool => tool.name === 'search_web' ? checkedSearch(tool, {
    ask: brief, due: clock.searchDue,
    ...(opener ? { read: (url: string, signal?: AbortSignal) => opener.run({ url }, { task: brief(), ...(signal ? { signal } : {}) }) } : {}),
  }) : tool
  return menu.map(tool => timeBoxed(keepRead(keepSources(skipWalls(judged(tool)), sources), kept), clock.left))
}

const RESERVE_SHARE = 0.25
export const REPORT_ROUND_MS = 6_000
export const reserveOf = (window: number, scale = 1): number => Math.min(window, Math.max(REPORT_ROUND_MS * scale, window * RESERVE_SHARE))

export const partWrote = <T extends { answer: string }>(first: T | undefined, closed: T | undefined): T | undefined => first ?? (closed?.answer.trim() ? closed : undefined)

export interface PeerJob { persona: Persona; task: string }
export async function peerJob(paths: VaultPaths, botId: string, peer: PeerTurn): Promise<PeerJob> {
  const mate = await teammateOf(paths, botId, peer.part.brief), member = { ...peer.part, role: (await loadBots(paths)).find(bot => bot.id === botId)?.name.trim() ?? '' }
  return { persona: peerPersona(member.role, mate), task: memberTask(member, peer.goal, undefined, new Date(), mate, peer.board) }
}

export interface PeerWork { tools: AgentTool[]; limits: { lookup?: true; maxCalls?: number }; handed: AbortSignal; begin(): void; end(): void; done(): void; timedOut(): boolean; back(): HandBack | undefined; said(): string; last(): { prompt: string; tools: AgentTool[]; signal: AbortSignal } | undefined }
export function peerWork(peer: PeerTurn, menu: AgentTool[], asking: AgentTool[], scale = 1, notes: () => string[] = () => []): PeerWork {
  const round = new AbortController(), over = new AbortController(), sources = new Set<string>(), names = new Set<string>(), kept: string[] = []
  let ready: HandBack | undefined, given: HandBack | undefined, reserve: ReturnType<typeof setTimeout> | undefined, ceiling: ReturnType<typeof setTimeout> | undefined, answering = false, late = false, due: number | undefined
  const overdue = (): void => { late = true; round.abort(); over.abort() }
  const fromNow = (): number => Math.max(peer.due, Date.now() + TEAM_ANSWER_MS * scale)
  const arm = (at: number): void => { clearTimeout(ceiling); ceiling = setTimeout(overdue, at + LATE_CEILING_MS * scale - Date.now()) }
  arm(fromNow())
  const dueAt = (): number => {
    if (due !== undefined) return due
    due = fromNow()
    arm(due)
    return due
  }
  const remain = (): number => dueAt() - Date.now(), left = (): number => remain() / scale
  const own = roleMenu(menu, 'teammate', peer.part.lookup)
  const reads = partTools(own.filter(tool => LOOKUP_TOOLS.has(tool.name)), () => peer.part.brief, { left, searchDue: () => dueAt() - reserveOf(remain(), scale) }, sources, kept)
  const handBack = handBackTool(peer.part, left, (back, done) => { given = back; if (done) { ready = back; round.abort() } }, names)
  const answerNow = (): void => { if (ready || round.signal.aborted || !(kept.length || [...sources].some(url => !isSearchPage(url)))) return; answering = true; round.abort() }
  return {
    tools: [...own.map(tool => withNotes(keepNames(reads.find(one => one.name === tool.name) ?? tool, names), notes)), ...asking, handBack],
    limits: peer.part.lookup ? { lookup: true, maxCalls: LOOKUP_MAX_CALLS } : {},
    handed: round.signal,
    begin: () => { dueAt(); if (peer.part.lookup && !reserve) reserve = setTimeout(answerNow, Math.max(0, remain() - reserveOf(remain(), scale))) },
    end: () => clearTimeout(reserve),
    done: () => clearTimeout(ceiling),
    timedOut: () => late && !ready,
    back: () => ready ?? given,
    said: () => (ready ?? given)?.items.map(handedText).join('\n') ?? '',
    last: () => answering && !ready && !late ? { prompt: `${ANSWER_NOW} What you read:\n${kept.join('\n\n').slice(0, 6000)}`, tools: [handBack], signal: over.signal } : undefined,
  }
}
