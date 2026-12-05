import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AGENTS_MD_V1, buildWorkMap, engineCwd, initVault, labelWorkMap, type TraceVisit } from 'core'
import { createNote } from 'core/src/notes'
import { JobRunner } from 'core/src/jobs/runner'
import { buildJ8 } from 'core/src/jobs/librarian'
import { buildJ10, digestInput } from 'core/src/jobs/digest'
import { sampleEngine } from './sample-engine.mts'

const only = process.argv[2]?.split(',')
const sample = await sampleEngine()
const root = join(fileURLToPath(new URL('../../../', import.meta.url)), 'tmp', 'samples')
await mkdir(root, { recursive: true })
const vault = async () => initVault(join(await mkdtemp(join(root, 'utility-')), 'vault'), { git: false })
const now = new Date('2026-12-03T00:00:00Z')
const weekdays = [1, 2, 3, 4, 5].map(back => Date.parse('2026-12-03T10:00:00') - back * 86_400_000)
const sites = [['https://hr.saebyeok.example/attendance', '근태 기록 - 새벽상회'], ['https://video.example/watch', 'Rain sounds 10 hours'], ['https://tracker.example/board', 'Sprint board']]
const visits: TraceVisit[] = sites.flatMap(([url, title]) => weekdays.map(at => ({ url: url!, title: title!, at })))
const viewFile = async (paths: { views: string }, name: string): Promise<string | null> => readFile(join(paths.views, name), 'utf8').catch(() => null)
const loop = { id: 'n-kiln', title: '가마 예약 회신', excerpt: '새벽상회에 가마 예약 날짜 12월 5일까지 회신. 유약 수량 먼저 확인.', due_at: '2026-12-05', days: 2 }

const ROWS: Record<string, () => Promise<unknown>> = {
  labels: async () => {
    const paths = await vault()
    const map = await labelWorkMap(sample.engine, engineCwd(paths), buildWorkMap(visits, [], now), 120_000, new AbortController().signal)
    return map.places.map(place => ({ host: place.host, purpose: place.purpose, work: place.work }))
  },
  brief: async () => {
    const paths = await vault()
    const report = await new JobRunner(paths, [sample.engine]).runAll([buildJ8(paths, AGENTS_MD_V1, { date: '2026-12-03', loops: [loop], upcoming: [], cards: [] }, now)])
    return { failed: report.failed.length, file: await viewFile(paths, 'brief-2026-12-03.md') }
  },
  'brief-empty': async () => {
    const paths = await vault()
    const report = await new JobRunner(paths, [sample.engine]).runAll([buildJ8(paths, AGENTS_MD_V1, { date: '2026-12-03', loops: [], upcoming: [], cards: [] }, now)])
    return { failed: report.failed.length, file: await viewFile(paths, 'brief-2026-12-03.md') }
  },
  digest: async () => {
    const paths = await vault()
    const notes = [await createNote(paths, { body: '# 유약 주문\n\n새벽상회에 백유 5kg 주문함.' }, now), await createNote(paths, { body: '# 가마 예약\n\n12월 둘째 주로 예약.' }, now)]
    const report = await new JobRunner(paths, [sample.engine]).runAll([buildJ10(paths, AGENTS_MD_V1, digestInput(notes, now), now)])
    return { failed: report.failed.length, file: await viewFile(paths, 'digest-2026-12-03.md') }
  },
}

for (const [id, row] of Object.entries(ROWS).filter(([id]) => !only || only.includes(id))) {
  for (let run = 1; run <= 3; run++) {
    sample.reset()
    const started = Date.now()
    const parsed = await row().catch((error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }))
    console.log(JSON.stringify({ id, run, ms: Date.now() - started, raw: sample.last().raw, parsed }))
  }
}
sample.close()
process.exit(0)
