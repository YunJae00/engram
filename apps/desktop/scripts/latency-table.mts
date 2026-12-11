import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const loggedMs = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined

interface Turn { channel: string; at: number; first?: number; firstAt?: number; done?: number; released?: number; prepared?: number; thinking: number; rounds: number; start: 'cold' | 'warmed' | 'warm' }

export function latencyRows(log: string): Turn[] {
  const turns: Turn[] = [], open = new Map<string, Turn>()
  const during = (at: number): Turn[] => [...open.values()].filter(turn => turn.at <= at)
  for (const line of log.split('\n')) {
    const found = /^(\S+) \[([\w-]+)\] (.*)$/.exec(line)
    if (!found) continue
    const at = Date.parse(found[1]!), tag = found[2]!, rest = found[3]!
    const data = rest.startsWith('{') ? (() => { try { return JSON.parse(rest) as Record<string, unknown> } catch { return undefined } })() : undefined
    if (tag === 'chat-phase' && data) {
      const channel = String(data['channel'])
      if (data['phase'] === 'started') { const turn: Turn = { channel, at, thinking: 0, rounds: 0, start: 'warm' }; open.set(channel, turn); turns.push(turn); continue }
      const turn = open.get(channel)
      if (!turn) continue
      if (data['phase'] === 'runtime-starting') turn.prepared = loggedMs(data['preparationMs'])
      if (data['phase'] === 'first-token' && turn.first === undefined) { turn.first = loggedMs(data['ms']); turn.firstAt = at }
      if (data['phase'] === 'answer-delivered') turn.done = loggedMs(data['ms'])
      if (data['phase'] === 'released') { turn.released = loggedMs(data['ms']); open.delete(channel) }
    }
    if (tag === 'token-usage' && data) for (const turn of during(at)) {
      const usage = (data['usage'] ?? {}) as { output_tokens_details?: { thinking_tokens?: number } }, last = (data['last'] ?? {}) as { reasoningOutputTokens?: number }
      turn.thinking += usage.output_tokens_details?.thinking_tokens ?? last.reasoningOutputTokens ?? 0
      if (data['engine'] === 'codex' || 'service_tier' in usage) turn.rounds++
    }
    if (tag === 'engine-claude' || tag === 'engine-codex') for (const turn of during(at)) {
      if (/^opening a session for /.test(rest)) turn.start = 'cold'
      if (/ takes (its warm|the spare)/.test(rest)) turn.start = 'warmed'
    }
  }
  return turns
}

export interface Shown { id: string; channel: string; sentAt: number; firstMs: number | null; doneMs: number | null }
export const LATENCY_CAPS = { firstMs: 6_000, doneMs: 120_000, heldMs: 1_000 }

export function latencyFails(shown: readonly Shown[], log: string, caps = LATENCY_CAPS): string[] {
  if (!shown.length) return ['no ask was measured']
  const turns = latencyRows(log)
  return shown.flatMap(ask => {
    if (ask.firstMs === null) return [`${ask.id}: no words on screen`]
    const shownAt = ask.sentAt + ask.firstMs, turn = turns.find(one => one.channel === ask.channel && one.at >= ask.sentAt && one.at <= shownAt)
    return [
      ...ask.firstMs > caps.firstMs ? [`${ask.id}: first words on screen after ${ask.firstMs} ms (cap ${caps.firstMs})`] : [],
      ...ask.doneMs === null || ask.doneMs > caps.doneMs ? [`${ask.id}: not done within ${caps.doneMs} ms`] : [],
      ...turn?.first === undefined || turn.firstAt! > shownAt ? [`${ask.id}: the main log has no turn in this room started after the send with a first token before the first words, so held-back words cannot be ruled out`] : shownAt - turn.firstAt! > caps.heldMs ? [`${ask.id}: words reached the window at ${turn.firstAt! - ask.sentAt} ms but showed at ${ask.firstMs} ms`] : [],
    ]
  })
}

export function latencyTable(log: string): string {
  const rows = latencyRows(log).map((turn, index) => `| ${index + 1} | ${turn.first ?? '-'} | ${turn.done ?? turn.released ?? '-'} | ${turn.thinking} | ${turn.rounds} | ${turn.start} | ${turn.prepared ?? '-'} |`)
  return ['| ask | first ms | done ms | thinking tokens | rounds | start | preparation ms |', '|---|---|---|---|---|---|---|', ...rows].join('\n') + '\n'
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2]
  if (!file) throw new Error('usage: latency-table.mts <engram-main.log>')
  process.stdout.write(latencyTable(readFileSync(file, 'utf8')))
}
