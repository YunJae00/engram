import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadBots, vaultPaths, type BotTurn } from 'core'
import { readBotTranscriptPage } from 'core/src/bot-transcript'
import { drawnBubbles } from '../src/renderer/src/markdown.js'
import type { AnswerTrace } from '../src/main/answer.js'
import type { CaseRun } from '../src/main/runner.js'
import { threadLang } from '../src/renderer/src/lib/threadLang.js'
import { ackFaults, shownFaults, toneFaults, voiceFaults } from './reply-checks.mts'

export function turnFaults(turns: BotTurn[]): { at: number; text: string; faults: string[] }[] {
  let asked = '', answered = 0, delivered = false
  return turns.flatMap((turn, at) => {
    if (turn.role === 'user') { asked = turn.text; answered = 0; delivered = false; return [] }
    if (turn.error) return delivered ? [{ at, text: turn.text, faults: ['banner after a delivered answer'] }] : []
    const seen = drawnBubbles(turn, 'ko').join('\n')
    const next = turns[at + 1]
    const ack = answered === 0 && next?.role === 'assistant' && !next.error ? ackFaults(turn.text, asked).map(fault => `first line: ${fault}`) : []
    answered++
    delivered ||= !!turn.text.trim()
    const faults = threadLang(turns.slice(0, at + 1)) === 'ko' ? [...shownFaults(seen, asked), ...toneFaults(turn.text), ...ack] : []
    return faults.length ? [{ at, text: turn.text, faults }] : []
  })
}

type Stored = AnswerTrace & { id: string; turns?: AnswerTrace[]; site?: CaseRun['site']; parts?: CaseRun['members'] }

export function storedRun(trace: Stored): CaseRun {
  const turns = trace.turns ?? []
  return { answers: [trace.final.text, ...turns.map(turn => turn.final.text)], site: trace.site ?? { visits: [], posts: [] }, offers: [], tasks: [], steps: trace.steps.map(step => step.line), files: [], trace, turns, members: trace.parts ?? [], reports: [], roster: [], inputReady: true, doneMs: trace.final.ms }
}

async function auditRunner(dir: string): Promise<void> {
  const counts = { formal: 0, plain: 0, all: 0 }
  const handBacks = new Set([...(await import('./step3-cases.mts')).CASES, ...(await import('./eval-quick-cases.mts')).CASES].filter(one => one.as).map(one => one.id))
  for (const file of (await readdir(dir)).filter(name => name.endsWith('.json')).sort()) {
    const trace = JSON.parse(await readFile(join(dir, file), 'utf8')) as Stored
    if (!trace.final || handBacks.has(trace.id)) continue
    const faults = voiceFaults(storedRun(trace))
    const formal = faults.filter(fault => fault.startsWith('formal')).length, plain = faults.filter(fault => fault.startsWith('plain')).length
    counts.formal += formal; counts.plain += plain; counts.all += faults.length
    console.log(`${trace.id}\tformal ${formal}\tplain ${plain}\tall ${faults.length}${faults.length ? `\t${faults.join(' | ')}` : ''}`)
  }
  console.log(`total\tformal ${counts.formal}\tplain ${counts.plain}\tall ${counts.all}`)
}

async function auditVault(root: string): Promise<void> {
  const paths = vaultPaths(root)
  let total = 0, checked = 0
  for (const bot of await loadBots(paths)) {
    const turns = await readBotTranscriptPage(paths, bot.id, 0)
    const found = turnFaults(turns)
    checked += turns.filter(turn => turn.role === 'assistant').length
    total += found.reduce((sum, one) => sum + one.faults.length, 0)
    for (const one of found) console.log(`${bot.name} #${one.at}: ${one.faults.join('; ')}\n  ${one.text.replace(/\n/g, '\n  ')}`)
  }
  console.log(`${total} faults in ${checked} stored replies`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [first, second] = process.argv.slice(2)
  if (first === '--runner' && second) await auditRunner(second)
  else if (first && first !== '--runner') await auditVault(first)
  else { console.error('Usage: reply-audit.mts <vault folder> | --runner <runner trace folder>'); process.exit(2) }
}
