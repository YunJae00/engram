import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { collectResult, compactView, DESK_PLAN_SCHEMA, deskPlanPrompt, engineCwd, extractJson, initVault, MODEL_TIER, parseDeskPlan, type DeskObservation } from 'core'
import { sampleEngine } from './sample-engine.mts'

const rounds = Number(process.argv[2] ?? 20)
const observation: DeskObservation = {
  title: 'Notes — Groceries', snapshot: 'f'.repeat(32),
  controls: [
    { id: 'c1', type: 'AXTextArea', name: 'Note body', value: 'eggs', can: { set: true, press: false }, enabled: true, offscreen: false, focused: true, secret: false },
    { id: 'c2', type: 'AXSearchField', name: 'Search', value: '', can: { set: true, press: false }, enabled: true, offscreen: false, focused: false, secret: false },
    ...Array.from({ length: 30 }, (_, index) => ({ id: `c${index + 3}`, type: 'AXButton', name: `Folder ${index + 1}`, can: { set: false, press: true }, enabled: true, offscreen: false, focused: false, secret: false })),
  ],
}
const view = compactView(observation, 'Notes', ['Notes', 'Mail', 'Calendar'])
const prompt = deskPlanPrompt({ goal: 'Add milk and bread to the groceries note', recent: [], facts: [], view })
const sample = await sampleEngine()
const root = join(fileURLToPath(new URL('../../../', import.meta.url)), 'tmp', 'samples')
await mkdir(root, { recursive: true })
const paths = await initVault(join(root, `desk-latency-${sample.name}`, 'vault'), { git: false })
const rows: { ms: number; valid: boolean }[] = []
for (let round = 0; round < rounds; round++) {
  const started = performance.now()
  let valid = false
  try { valid = 'plan' in parseDeskPlan(extractJson(await collectResult(sample.engine, { prompt, tier: MODEL_TIER.hands, jsonSchema: DESK_PLAN_SCHEMA, workdir: engineCwd(paths) })), view) }
  catch (error) { console.error(String(error).slice(0, 200)) }
  rows.push({ ms: Math.round(performance.now() - started), valid })
  console.log(JSON.stringify({ engine: sample.name, round, ...rows.at(-1) }))
}
const sorted = rows.map(row => row.ms).sort((a, b) => a - b)
const at = (share: number): number => sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))]!
const summary = { engine: sample.name, rounds, promptChars: prompt.length, first: rows[0]?.ms, p50: at(0.5), p90: at(0.9), max: sorted.at(-1), valid: rows.filter(row => row.valid).length }
console.log(JSON.stringify(summary))
await writeFile(join(root, `desk-latency-${sample.name}.json`), `${JSON.stringify({ summary, rows }, null, 2)}\n`)
sample.close()
process.exit(0)
