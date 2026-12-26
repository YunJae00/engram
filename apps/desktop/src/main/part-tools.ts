import { HAND_BACK_MS, LATE_CEILING_MS, TEAM_ANSWER_MS, checkedSearch, handBackTool, handedText, keepNames, keepSources, loadBots, LOOKUP_TOOLS, memberTask, peerPersona, skipWalls, teammateOf, withNotes, wordsBack, type AgentTool, type HandBack, type Persona, type VaultPaths } from 'core'
import type { PeerTurn } from './task-runner.js'
import { roleMenu } from './tool-kit.js'

export interface PartClock { searchDue(): number; read(): void }

export function partTools(menu: readonly AgentTool[], brief: () => string, clock: PartClock, sources: Set<string>, titles: Map<string, string>): AgentTool[] {
  const open = menu.find(tool => tool.name === 'open_page')
  const opener = open && keepSources(skipWalls(open), sources, titles)
  const opened: string[] = []
  const judged = (tool: AgentTool): AgentTool => tool.name === 'search_web' ? checkedSearch(tool, {
    ask: brief, due: clock.searchDue,
    ...(opener ? { pages: { read: (url: string, signal?: AbortSignal) => opener.run({ url }, { task: brief(), ...(signal ? { signal } : {}) }), got: lines => { opened.push(...lines) } } } : {}),
  }) : tool
  const timed = async <T>(work: Promise<T>): Promise<T> => { try { return await work } finally { clock.read() } }
  return menu.map(tool => { const kept = withNotes(keepSources(skipWalls(judged(tool)), sources, titles), () => opened.splice(0)); return { ...kept, run: (args, context) => timed(kept.run(args, context)), ...(kept.runRich ? { runRich: (args, context) => timed(kept.runRich!(args, context)) } : {}) } })
}

export const REPORT_ROUND_MS = 6_000
export const MIN_PART_MS = TEAM_ANSWER_MS / 2

export interface FinishClock { now: AbortSignal; at(): number; left(): number; start(due: number, scale?: number): void; read(): void; stop(): void }
export function finishClock(sources: ReadonlySet<string>): FinishClock {
  const now = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined, at = Infinity
  const read = (): void => { if (Date.now() >= at && sources.size) now.abort() }
  return {
    now: now.signal, at: () => at, left: () => at - Date.now(), read,
    start: (due, scale = 1) => { clearTimeout(timer); at = Math.max(Date.now(), Math.floor(due - HAND_BACK_MS * scale)); timer = setTimeout(read, at - Date.now()) },
    stop: () => clearTimeout(timer),
  }
}

export const partWrote = <T extends { answer: string }>(ran: T | undefined, cut: boolean): T | undefined => cut && !ran?.answer.trim() ? undefined : ran

export interface PeerJob { persona: Persona; task: string }
export async function peerJob(paths: VaultPaths, botId: string, peer: PeerTurn): Promise<PeerJob> {
  const mate = await teammateOf(paths, botId, peer.part.brief), member = { ...peer.part, role: (await loadBots(paths)).find(bot => bot.id === botId)?.name.trim() ?? '' }
  return { persona: peerPersona(member.role, mate), task: memberTask(member, peer.goal, undefined, new Date(), mate, peer.board) }
}

export interface PeerWork { tools: AgentTool[]; limits: { lookup?: true; finishNow?: AbortSignal }; handed: AbortSignal; begin(): void; end(): void; cut(): boolean; timedOut(): boolean; back(wrote?: string): HandBack | undefined; said(): string }
export function peerWork(peer: PeerTurn, menu: AgentTool[], asking: AgentTool[], scale = 1, notes: () => string[] = () => []): PeerWork {
  const round = new AbortController(), sources = new Set<string>(), names = new Set<string>(), titles = new Map<string, string>(), finish = finishClock(sources)
  const windowMs = Math.max(peer.window, MIN_PART_MS) * scale
  let ready: HandBack | undefined, given: HandBack | undefined, words = '', ceiling: ReturnType<typeof setTimeout> | undefined, late = false, begun = false, due = Date.now() + windowMs
  const overdue = (): void => { late = true; round.abort() }
  const arm = (ms: number): void => { clearTimeout(ceiling); ceiling = setTimeout(overdue, ms) }
  arm(windowMs + LATE_CEILING_MS * scale)
  const left = (): number => Math.min(finish.left(), due - Date.now()) / scale
  const own = roleMenu(menu, 'teammate', peer.part.lookup)
  const reads = partTools(own.filter(tool => LOOKUP_TOOLS.has(tool.name)), () => peer.part.brief, { searchDue: () => Math.min(finish.at(), due), read: finish.read }, sources, titles)
  const handBack = handBackTool(peer.part, left, (back, done, wrote) => { if (back) given = back; if (done) { ready = back; words = wrote ?? ''; round.abort() } }, names, () => finish.now.aborted, titles)
  return {
    tools: [...own.map(tool => withNotes(keepNames(reads.find(one => one.name === tool.name) ?? tool, names), notes)), ...asking, handBack],
    limits: peer.part.lookup ? { lookup: true, finishNow: finish.now } : {},
    handed: round.signal,
    begin: () => { if (begun) return; begun = true; due = Date.now() + windowMs; if (peer.part.lookup) finish.start(due, scale); arm(windowMs + LATE_CEILING_MS * scale) },
    end: () => { finish.stop(); clearTimeout(ceiling) },
    cut: () => finish.now.aborted && !ready,
    timedOut: () => late && !ready,
    back: (wrote = '') => ready ?? (given ??= finish.now.aborted ? wordsBack(wrote || words, sources, titles) : undefined),
    said: () => (ready ?? given)?.items.map(handedText).join('\n') ?? '',
  }
}
