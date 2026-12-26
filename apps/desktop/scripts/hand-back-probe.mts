import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { engineCwd, handBackTool, initVault, memberPersona, memberTask, runBot, type AgentTool } from 'core'
import { sampleEngine } from './sample-engine.mts'
import { initLog } from '../src/main/flog.js'

const rounds = Number(process.argv[2] ?? 10), readFor = Number(process.argv[3] ?? 6_000), readMs = Number(process.argv[4] ?? 1_200)
const cutMid = process.argv[5] === 'cut', atOnce = cutMid || process.argv[5] === 'at-once'
const stays = ['애월 바다뷰 펜션', '중문 리조트 패밀리룸', '성산 일출 게스트하우스', '함덕 해변 호텔', '서귀포 감귤밭 독채', '협재 풀빌라']
const address = (n: number): string => `https://stay.example/jeju/${n + 1}`
const brief = atOnce ? `이 숙소들의 3월 1박 가격과 위치를 알아봐 줘. 페이지를 한 번에 같이 열어 줘: ${[0, 1, 2, 3, ...(cutMid ? [4] : [])].map(address).join(', ')}` : '제주 3월 가족여행 숙소 네 곳의 1박 가격과 위치를 알아봐 줘'
const page = (n: number): string => [`page "${stays[n]} 예약 안내"`, `${stays[n]}은 제주 ${['애월읍', '중문동', '성산읍', '조천읍', '서귀동', '한림읍'][n]}에 있어요.`, `3월 평일 1박 ${120 + n * 35},000원, 주말 1박 ${150 + n * 40},000원이에요. 4인 가족 기준이고 조식은 1인 ${12 + n},000원이에요.`, ...Array.from({ length: 40 }, (_, line) => `이용 안내 ${line + 1}: 체크인은 오후 3시, 체크아웃은 오전 11시예요. 주차는 객실당 한 대까지 무료예요.`)].join('\n')
const results = (query: string): string => [`results for "${query}" at https://search.example/?q=${encodeURIComponent(query)}:`, ...stays.map((name, n) => `- ${name} — ${address(n)} — 3월 예약 안내와 요금표 — 12월 20일`)].join('\n')
const sample = await sampleEngine()
const root = join(fileURLToPath(new URL('../../../', import.meta.url)), 'tmp', 'samples')
await mkdir(root, { recursive: true })
initLog(root)
const paths = await initVault(join(root, `hand-back-${sample.name}`, 'vault'), { git: false })
const rows: { round: number; writeMs: number | null; cut: boolean; items: number; accepted: boolean; reads: number; together: number; said: string; refused: string[]; error?: string }[] = []
for (let round = 0; round < rounds; round++) {
  const finish = new AbortController(), over = new AbortController()
  const spans: { from: number; to: number }[] = []
  let toldAt = 0, handedAt = 0, items = 0, accepted = false, said = '', error: string | undefined
  const refused: string[] = []
  const reading = (name: string, out: (args: Record<string, unknown>) => string): AgentTool => ({ name, effect: 'read', acts: false, parallel: true, description: name === 'search_web' ? 'Searches the web.' : 'Opens a page and returns its text.', argsSchema: { type: 'object', additionalProperties: false, required: [name === 'search_web' ? 'query' : 'url'], properties: { [name === 'search_web' ? 'query' : 'url']: { type: 'string' } } }, run: async (args, context) => {
    const span = { from: performance.now(), to: 0 }
    spans.push(span)
    await new Promise<void>((go, fail) => { const timer = setTimeout(go, cutMid && String(args['url'] ?? '') === address(4) ? 600_000 : readMs); context.signal?.addEventListener('abort', () => { clearTimeout(timer); fail(new Error('aborted')) }, { once: true }) }).finally(() => { span.to = performance.now() })
    return out(args)
  } })
  const part = { brief, want: 4, lookup: true as const, role: '도우미' }
  const taken = handBackTool(part, () => (toldAt ? 0 : 60_000), (back, ready) => { if (!ready) return; handedAt = performance.now(); items = back?.items.length ?? 0; accepted = true; over.abort() }, new Set(), () => !!toldAt)
  const handBack: AgentTool = { ...taken, run: async (args, context) => { const out = await taken.run(args, context); if (!accepted) refused.push(out.slice(0, 200)); return out } }
  const timer = setTimeout(() => { toldAt = performance.now(); finish.abort() }, readFor)
  try {
    said = (await runBot({ engine: sample.engine, workdir: engineCwd(paths), tools: [reading('search_web', args => results(String(args['query'] ?? ''))), reading('open_page', args => page(Math.max(0, Number(String(args['url'] ?? '').split('/').at(-1)) - 1) % stays.length)), handBack] }, memberTask(part, brief), {
      signal: over.signal, persona: memberPersona(part), context: { language: 'Korean' }, session: `hand-back-probe-${Date.now()}-${round}`, guided: false, role: 'teammate', lookup: true, finishNow: finish.signal,
    })).answer.slice(0, 200)
  } catch (cause) { if (!accepted) error = String(cause).slice(0, 200) }
  clearTimeout(timer)
  const together = spans.reduce((most, one) => Math.max(most, spans.filter(other => other.from < (one.to || Infinity) && (other.to || Infinity) > one.from).length), 0)
  const from = toldAt || Math.max(0, ...spans.map(span => span.to))
  rows.push({ round, writeMs: accepted && from ? Math.round(handedAt - from) : null, cut: !!toldAt, items, accepted, reads: spans.length, together, said, refused, ...(error ? { error } : {}) })
  console.log(JSON.stringify({ engine: sample.name, ...rows.at(-1) }))
}
const sorted = rows.flatMap(row => row.writeMs === null || !row.cut ? [] : [row.writeMs]).sort((a, b) => a - b)
const at = (share: number): number | undefined => sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))]
const summary = { engine: sample.name, rounds, readFor, measured: sorted.length, min: sorted[0], p50: at(0.5), p90: at(0.9), max: sorted.at(-1), mostReadsAtOnce: Math.max(0, ...rows.map(row => row.together)) }
console.log(JSON.stringify(summary))
await writeFile(join(root, `hand-back-${sample.name}.json`), `${JSON.stringify({ summary, rows }, null, 2)}\n`)
sample.close()
process.exit(0)
