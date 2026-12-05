import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { engineCwd, initVault } from 'core'
import { sampleEngine } from './sample-engine.mts'
import { titleFor } from '../src/main/bot-title.js'

const EXCHANGES = [
  { id: 'ko', message: '자동차 정기 점검 예약 언제가 좋을지 봐줘', answer: '다음 주 화요일 오전이 비어 있어요.' },
  { id: 'en', message: 'Can you draft a thank-you note for the movers?', answer: 'Here is a short note you can send.' },
  { id: 'mixed', message: 'Q3 매출 엑셀 정리', answer: '정리했어요.' },
]
const sample = await sampleEngine()
const root = join(fileURLToPath(new URL('../../../', import.meta.url)), 'tmp', 'samples')
await mkdir(root, { recursive: true })
const paths = await initVault(join(await mkdtemp(join(root, 'title-')), 'vault'), { git: false })
for (const one of EXCHANGES) {
  for (let run = 1; run <= 3; run++) {
    sample.reset()
    const title = await titleFor(sample.engine, engineCwd(paths), one.message, one.answer)
    console.log(JSON.stringify({ id: one.id, run, raw: sample.last().raw, title }))
  }
}
sample.close()
process.exit(0)
