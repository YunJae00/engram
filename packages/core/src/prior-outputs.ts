import { displayName, resolveArtifact } from './file-work.js'

interface PriorOutput { name: string; path: string }

const LINK = /\]\(engram-artifact:([A-Za-z0-9%_.-]+)\)/g
const MAX_OUTPUTS = 40
const OUTPUT_LINES = 20
const OUTPUT_LINE_CHARS = 1_500

export async function priorOutputs(directory: string, history: { role: string; text: string }[] | undefined): Promise<PriorOutput[]> {
  const latest = new Map<string, string>()
  for (const turn of history ?? []) {
    if (turn.role !== 'assistant') continue
    for (const match of turn.text.matchAll(LINK)) {
      let id: string
      try { id = decodeURIComponent(match[1]!) } catch { continue }
      const name = displayName(id)
      latest.delete(name)
      latest.set(name, id)
    }
  }
  const found: PriorOutput[] = []
  for (const [name, id] of [...latest].slice(-MAX_OUTPUTS)) {
    try { found.push({ name, path: await resolveArtifact(directory, id) }) } catch {}
  }
  return found
}

export function priorOutputLines(outputs: readonly Pick<PriorOutput, 'name'>[]): string {
  if (!outputs.length) return ''
  const lines = ['Files you saved earlier in this conversation (your own outputs; reopen one when the work continues):']
  for (const o of outputs.slice(-OUTPUT_LINES).reverse()) if ([...lines, `- ${o.name}`].join('\n').length <= OUTPUT_LINE_CHARS) lines.splice(1, 0, `- ${o.name}`)
  return lines.join('\n')
}
