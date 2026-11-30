interface CardItem { text: string; sources: string[] }
export interface CardPart { who: string; part?: string; state: string; status?: string; missing?: number; result?: string; sources?: string[]; items?: CardItem[] }
export interface Card { parts: CardPart[]; sources: string[]; ask: string }

const block = (lines: string[], head: string): string[] => {
  const from = lines.indexOf(head)
  if (from < 0) return []
  const end = lines.indexOf('', from + 1)
  return lines.slice(from + 1, end < 0 ? undefined : end)
}

export function readCard(prompt: string): Card {
  const lines = prompt.split('\n')
  const sources: string[] = []
  const cited = (text: string): CardItem => {
    const tail = /(?:^| )\[\d+(?:: [^\]\s]+)?\](?: \[\d+(?:: [^\]\s]+)?\])*$/.exec(text)
    if (!tail) return { text, sources: [] }
    const marks = [...tail[0].matchAll(/\[(\d+)(?:: ([^\]\s]+))?\]/g)].map(one => { if (one[2]) sources[Number(one[1]) - 1] = one[2]; return sources[Number(one[1]) - 1]! })
    return { text: text.slice(0, tail.index), sources: marks }
  }
  const parts: CardPart[] = []
  const bodies: { first?: string; rest: string[] }[] = []
  for (const line of block(lines, 'Results:')) {
    const head = line.startsWith('  ') ? null : /^- (.+?)(?: \(([^()]+)\))? \[([^\]]+)\](?:: (.*))?$/.exec(line)
    if (!head) { bodies[bodies.length - 1]!.rest.push(line); continue }
    const [state, ...rest] = head[3]!.split(', ')
    const missing = rest.find(one => one.endsWith(' missing'))
    const status = rest.find(one => !one.endsWith(' missing'))
    parts.push({ who: head[1]!, ...(head[2] ? { part: head[2] } : {}), state: state!, ...(status ? { status } : {}), ...(missing ? { missing: Number.parseInt(missing, 10) } : {}) })
    bodies.push({ ...(head[4] === undefined ? {} : { first: head[4] }), rest: [] })
  }
  parts.forEach((part, i) => {
    const { first, rest } = bodies[i]!
    if (first === undefined && rest.length) {
      const items: string[] = []
      for (const line of rest) if (line.startsWith('  - ')) items.push(line.slice(4)); else items[items.length - 1] += `\n${line.slice(4)}`
      part.items = items.map(cited)
      return
    }
    if (part.state === 'working' && first === undefined) return
    const one = cited([first ?? '', ...rest.map(line => line.slice(2))].join('\n'))
    part.result = one.text
    if (one.sources.length) part.sources = one.sources
  })
  const at = lines.indexOf('Ask card:')
  return { parts, sources, ask: at < 0 ? '' : lines.slice(at + 1).join('\n') }
}
