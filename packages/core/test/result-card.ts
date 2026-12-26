import { sourceLink } from '../src/delegated-tasks.js'

export const link = (source: string): string => sourceLink(source)
export interface CardPart { who: string; part?: string; state: string; missing?: number; told?: true; notStarted?: string; result?: string; sources?: string[] }
export interface Card { parts: CardPart[]; sources: string[]; ask: string; fact: string; alike?: string }
const STATES: Record<string, string> = { 'still working': 'working', 'waiting on the person': 'asking', done: 'done', 'ended with part of what was asked; nobody is working on it': 'partial', 'found nothing; nobody is working on it': 'nothing', 'waiting for their bot; its answer comes here by itself': 'waiting for their bot; its answer comes here by itself' }
const REASONS: Record<string, string> = { 'it never started': 'never-started', 'it stalled': 'stalled', 'it hit an error': 'error', 'it finished empty-handed': 'no-result', 'it ran out of time': 'timed-out', 'it was stopped': 'stopped' }

export function readCard(prompt: string): Card {
  const lines = prompt.split('\n')
  const sources: string[] = []
  const cited = (line: string): { text: string; marks: string[] } => {
    const tail = /\[(\d+(?::(?:\[[^\]]*\]\(\S+?\)|[^,\]]+))?(?:, \d+(?::(?:\[[^\]]*\]\(\S+?\)|[^,\]]+))?)*)\]$/.exec(line)
    if (!tail) return { text: line, marks: [] }
    const marks = [...tail[1]!.matchAll(/(\d+)(?::(?:\[[^\]]*\]\((\S+?)\)(?=, |$)|([^,\]]+)))?/g)].map(mark => { const source = mark[2] ?? mark[3]; if (source) sources[Number(mark[1]) - 1] = source; return sources[Number(mark[1]) - 1]! })
    return { text: line.slice(0, tail.index), marks }
  }
  const parts: CardPart[] = []
  const bodies: string[][] = []
  const from = lines.indexOf('Results:'), at = lines.lastIndexOf('Ask card:')
  const fact = lines[(at < 0 ? lines.length : at - 1) - 1] ?? ''
  const way = /Every part ended the same way: (.+?): /.exec(fact)?.[1], alike = way && (REASONS[way] ?? (way === 'it found nothing' ? 'nothing' : way))
  for (const line of from < 0 ? [] : lines.slice(from + 1, (at < 0 ? lines.length : at - 1) - 1)) {
    if (/^\[(?:end of )?outside text from .+, key [0-9a-f]{8}\]$/.test(line)) continue
    const head = /^- (.+?)(?: \(([^()]+)\))? \[(still working|waiting for their bot; its answer comes here by itself|waiting on the person|done|ended with part of what was asked; nobody is working on it|found nothing; nobody is working on it|ended without a result: [^;\]]+; nobody is working on it)(?:, (\d+) missing)?(, already in your result message)?\](?: \(a helper took it over\))?(?: → (\S+) \[not started\])?(?::(?: (.*))?)?$/.exec(line)
    if (!head) { bodies[bodies.length - 1]!.push(line); continue }
    parts.push({ who: head[1]!, ...(head[2] ? { part: head[2] } : {}), state: head[3]!.startsWith('ended without') ? `ended:${REASONS[/: (.+);/.exec(head[3]!)![1]!]}` : STATES[head[3]!]!, ...(head[4] ? { missing: Number(head[4]) } : {}), ...(head[5] ? { told: true as const } : {}), ...(head[6] ? { notStarted: head[6] } : {}) })
    bodies.push(head[7] === undefined ? [] : [head[7]])
  }
  parts.forEach((part, i) => {
    if (!bodies[i]!.length) return
    const read = bodies[i]!.map(cited)
    part.result = read.map(one => one.text).join('\n')
    const marks = read.flatMap(one => one.marks)
    if (marks.length) part.sources = marks
  })
  return { parts, sources, ask: at < 0 ? '' : lines.slice(at + 1).join('\n'), fact, ...(alike ? { alike } : {}) }
}
