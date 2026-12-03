import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadBots, readBotTranscript, vaultPaths } from 'core'
import type { CaseRun } from '../src/main/runner.js'
import { askOrder, shownTexts } from '../src/renderer/src/lib/transcriptOrder.js'
import { exchangeFaults, exchanges } from './reply-checks.mts'

type Stored = { id: string; final?: unknown; thread?: CaseRun['thread']; parts?: CaseRun['members'] }

export async function auditRunner(dir: string): Promise<void> {
  const counts = { formal: 0, plain: 0, all: 0, ungraded: 0 }
  const handBacks = new Set([...(await import('./step3-cases.mts')).CASES, ...(await import('./eval-quick-cases.mts')).CASES].filter(one => one.as).map(one => one.id))
  for (const file of (await readdir(dir)).filter(name => name.endsWith('.json')).sort()) {
    const trace = JSON.parse(await readFile(join(dir, file), 'utf8')) as Stored
    if (!trace.final || handBacks.has(trace.id)) continue
    if (!trace.thread) { counts.ungraded++; continue }
    const faults = exchanges(trace.thread, [...new Set((trace.parts ?? []).map(part => part.name))]).flatMap(exchangeFaults)
    const formal = faults.filter(fault => fault.startsWith('formal')).length, plain = faults.filter(fault => fault.startsWith('plain')).length
    counts.formal += formal; counts.plain += plain; counts.all += faults.length
    console.log(`${trace.id}\tformal ${formal}\tplain ${plain}\tall ${faults.length}${faults.length ? `\t${faults.join(' | ')}` : ''}`)
  }
  console.log(`total\tformal ${counts.formal}\tplain ${counts.plain}\tall ${counts.all}\tnot graded ${counts.ungraded}`)
}

export async function auditVault(root: string): Promise<void> {
  const paths = vaultPaths(root)
  let total = 0, checked = 0
  for (const bot of await loadBots(paths)) {
    const stored = askOrder(await readBotTranscript(paths, bot.id, Number.MAX_SAFE_INTEGER)), said = shownTexts(stored)
    const rows = stored.flatMap((turn, at) => said[at] === null ? [] : [{ ...turn, text: said[at]! }])
    checked += rows.filter(row => row.role === 'assistant').length
    for (const one of exchanges(rows)) {
      const faults = exchangeFaults(one)
      total += faults.length
      if (faults.length) console.log(`${bot.name} ${one.asked}: ${faults.join('; ')}\n  ${one.shown.join('\n  ')}`)
    }
  }
  console.log(`${total} faults in ${checked} stored replies`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [first, second] = process.argv.slice(2)
  if (first === '--runner' && second) await auditRunner(second)
  else if (first && first !== '--runner') await auditVault(first)
  else { console.error('Usage: reply-audit.mts <vault folder> | --runner <runner trace folder>'); process.exit(2) }
}
