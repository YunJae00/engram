import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readsIn } from '../src/shared/reads-korean.js'
import { jargonFaults, registerFaults } from './reply-checks.mts'

interface Row { role: string; text: string; error?: unknown }
interface Trace { id: string; thread?: Row[]; first?: { ms: number }; steps: { line: string; ms: number }[] }

const KINDS = ['everyday', 'settled', 'work'] as const
const COUNTS = ['runs', 'table rows', 'list lines', 'first line sentences', 'first line chars', 'bubbles', 'turns over one bubble', 'ends on a question', 'paragraphs not in Korean', 'sentences', 'formal sentences', 'plain sentences', 'technical words', 'turns with a tool', 'text before the first tool'] as const
type Count = typeof COUNTS[number]

const sentences = (text: string): string[] => text.split(/\n|(?<=[.!?…])\s+/).map(one => one.trim()).filter(one => /\p{L}/u.test(one) && !one.startsWith('|'))
const paragraphs = (text: string): string[] => text.split(/\n[ \t]*\n/).map(one => one.trim()).filter(Boolean)

function counted(trace: Trace): Record<Count, number> {
  const said = (trace.thread ?? []).filter(row => row.role === 'assistant' && !row.error && row.text.trim()).map(row => row.text.trim())
  const all = said.join('\n\n'), lines = all.split('\n').map(line => line.trim())
  const first = (said[0] ?? '').split('\n')[0]!
  const faults = said.flatMap(registerFaults)
  return {
    runs: 1,
    'table rows': lines.filter(line => line.startsWith('|')).length,
    'list lines': lines.filter(line => /^(?:[-*•]|\d+[.)])\s/.test(line)).length,
    'first line sentences': sentences(first).length,
    'first line chars': [...first].length,
    bubbles: said.length,
    'turns over one bubble': said.length > 1 ? 1 : 0,
    'ends on a question': /[?？]\s*$/.test(said.at(-1) ?? '') ? 1 : 0,
    'paragraphs not in Korean': said.flatMap(paragraphs).filter(one => !one.startsWith('|') && !readsIn(one, 'Korean')).length,
    sentences: said.flatMap(sentences).length,
    'formal sentences': faults.filter(one => one.startsWith('formal')).length,
    'plain sentences': faults.filter(one => one.startsWith('plain')).length,
    'technical words': said.flatMap(jargonFaults).length,
    'turns with a tool': trace.steps.length ? 1 : 0,
    'text before the first tool': trace.first && trace.steps[0] && trace.first.ms < trace.steps[0].ms ? 1 : 0,
  }
}

const sums = Object.fromEntries(KINDS.map(kind => [kind, Object.fromEntries(COUNTS.map(name => [name, 0]))])) as Record<typeof KINDS[number], Record<Count, number>>
for (const dir of process.argv.slice(2)) for (const file of readdirSync(dir).filter(name => /^shape-.*\.json$/.test(name))) {
  const trace = JSON.parse(readFileSync(join(dir, file), 'utf8')) as Trace
  const kind = KINDS.find(one => trace.id.startsWith(`shape-${one}-`))
  if (kind) for (const [name, value] of Object.entries(counted(trace))) sums[kind][name as Count] += value
}
const per = (kind: typeof KINDS[number], name: Count): string => name === 'runs' ? String(sums[kind].runs) : `${sums[kind][name]} (${(sums[kind][name] / Math.max(1, sums[kind].runs)).toFixed(2)})`
console.log(`| count, total (per turn) | ${KINDS.join(' | ')} |\n|---|${KINDS.map(() => '---').join('|')}|\n${COUNTS.map(name => `| ${name} | ${KINDS.map(kind => per(kind, name)).join(' | ')} |`).join('\n')}`)
