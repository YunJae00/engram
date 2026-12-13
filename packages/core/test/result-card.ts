export interface CardPart { who: string; part?: string; state: string; missing?: number; attempts?: { who: string; outcome: string }[]; retried?: true; missed?: string[]; meantFor?: string; notStarted?: string; result?: string; sources?: string[] }
export interface Card { parts: CardPart[]; sources: string[]; ask: string; fact: string }
const STATES: Record<string, string> = { 'still working': 'working', 'waiting on the person': 'asking', done: 'done', 'ended with part of what was asked; nobody is working on it': 'partial', 'found nothing; nobody is working on it': 'nothing', 'waiting for their bot; its answer comes here by itself': 'waiting for their bot; its answer comes here by itself' }
const REASONS: Record<string, string> = { 'it never started': 'never-started', 'it stalled': 'stalled', 'it hit an error': 'error', 'it finished empty-handed': 'no-result', 'it ran out of time': 'timed-out', 'it was stopped': 'stopped', 'its cause was not recorded': 'unknown' }

export function readCard(prompt: string): Card {
  const lines = prompt.split('\n')
  const sources: string[] = []
  const cited = (line: string): { text: string; marks: string[] } => {
    const tail = /\[(\d+(?::\S+)?(?:, \d+(?::\S+)?)*)\]$/.exec(line)
    if (!tail) return { text: line, marks: [] }
    const marks = tail[1]!.split(', ').map(mark => { const [n, ...url] = mark.split(':'); if (url.length) sources[Number(n) - 1] = url.join(':'); return sources[Number(n) - 1]! })
    return { text: line.slice(0, tail.index), marks }
  }
  const parts: CardPart[] = []
  const bodies: string[][] = []
  const from = lines.indexOf('Results:'), at = lines.lastIndexOf('Ask card:')
  const fact = from < 0 ? '' : lines[(at < 0 ? lines.length : at - 1) - 1]!
  for (const line of from < 0 ? [] : lines.slice(from + 1, (at < 0 ? lines.length : at - 1) - 1)) {
    if (/^\[(?:end of )?outside text from .+, key [0-9a-f]{8}\]$/.test(line)) continue
    const head = /^- (.+?)(?: \(([^()]+)\))? \[(still working|waiting for their bot; its answer comes here by itself|waiting on the person|done|ended with part of what was asked; nobody is working on it|found nothing; nobody is working on it|ended without a result: [^;\]]+; nobody is working on it)(?:, (\d+) missing)?\](?:; attempts: ((?:\d+\. [^;:]+: [\w-]+)(?:; \d+\. [^;:]+: [\w-]+)*))?(?: → (.+?) \[not started(?: because the part before it ended without a result: [^;\]]+)?\])?(?::(?: (.*))?)?$/.exec(line)
    if (!head) { bodies[bodies.length - 1]!.push(line); continue }
    const attempts = head[5]?.split('; ').map(one => /^(\d+)\. (.+): ([\w-]+)$/.exec(one)).map(one => ({ who: one![2]!, outcome: one![3]! }))
    parts.push({ who: head[1]!, ...(head[2] ? { part: head[2] } : {}), state: head[3]!.startsWith('ended without') ? `ended:${REASONS[/: (.+);/.exec(head[3]!)![1]!]}` : STATES[head[3]!]!, ...(head[4] ? { missing: Number(head[4]) } : {}), ...(attempts ? { attempts, ...(attempts.length > 1 ? { retried: true as const, missed: attempts.slice(0, -1).map(one => one.outcome) } : {}), ...(attempts.at(-1)?.who === 'unnamed bot' && attempts[0]?.who !== 'unnamed bot' ? { meantFor: attempts[0]?.who } : {}) } : {}), ...(head[6] ? { notStarted: head[6] } : {}) })
    bodies.push(head[7] === undefined ? [] : [head[7]])
  }
  parts.forEach((part, i) => {
    if (!bodies[i]!.length) return
    const read = bodies[i]!.map(cited)
    part.result = read.map(one => one.text).join('\n')
    const marks = read.flatMap(one => one.marks)
    if (marks.length) part.sources = marks
  })
  return { parts, sources, ask: at < 0 ? '' : lines.slice(at + 1).join('\n'), fact }
}
