import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { engineCwd, initVault, loadBotMemory, PERSON_MEMORY } from 'core'
import { sampleEngine } from './sample-engine.mts'

const LINES = [
  '꽃집 사장님 이름은 하늘이다', '견적서는 부가세 포함 금액으로 쓴다', '어버이날 꽃바구니 예약은 5월 6일에 마감한다', '단골 손님 수아 님은 백합을 싫어한다',
  '청구서 파일 이름은 날짜로 시작한다', '도매 시장은 새벽 4시에 연다', '가게는 망원동에 있다', '배송 기사 한결 님과 같이 일한다',
  '보고는 표로 짧게 받는 걸 좋아한다', '3월 전시 포스터 시안을 이번 주 금요일까지 확정한다', '회계는 권나래 세무사님이 맡는다', '메신저 답장은 존댓말로 한다',
  '봄 카탈로그 촬영은 4월 둘째 주에 한다', '사진 파일은 공유 드라이브 촬영 폴더에 둔다', '반려견 이름은 보리다', '신규 매장 인테리어 견적을 세 곳에서 받는 중이다',
  '금액은 천 단위마다 쉼표를 넣는다', '월요일 아침 회의는 9시 반이다', '거래처 오세진 님은 오전에만 통화된다', '홈페이지 배너 교체는 다음 달 1일에 끝낸다',
]

const sample = await sampleEngine()
const { sortOldFacts } = await import('../src/main/bot-memory.js')
const { tierPurpose } = await import('../src/main/engine-claude.js')
const root = join(fileURLToPath(new URL('../../../', import.meta.url)), 'tmp', 'samples')
await mkdir(root, { recursive: true })
const paths = await initVault(join(await mkdtemp(join(root, 'sort-')), 'vault'), { git: false })
const at = new Date().toISOString()
await mkdir(join(paths.cache, 'bot-memory'), { recursive: true })
await writeFile(join(paths.cache, 'bot-memory', `${PERSON_MEMORY}.json`), JSON.stringify({ facts: LINES.map((text, n) => ({ id: `s${n}`, text, at, touchedAt: at })), turns: 0 }))
await tierPurpose.run('memory', () => sortOldFacts({ engine: sample.engine, workdir: engineCwd(paths), paths }))
for (const fact of (await loadBotMemory(paths, PERSON_MEMORY)).facts) console.log(JSON.stringify({ text: fact.text, kind: fact.kind ?? null }))
console.log(JSON.stringify({ raw: sample.last().raw }))
sample.close()
process.exit(0)
