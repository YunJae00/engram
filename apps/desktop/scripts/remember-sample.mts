import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { engineCwd, initVault, loadBotMemory, PERSON_MEMORY, recordFacts } from 'core'
import { sampleEngine } from './sample-engine.mts'

const EXCHANGES = [
  { id: 'correct', seed: ['견적서는 부가세 별도 금액으로 적는다'], message: '앞으로 견적서는 부가세 포함 금액으로만 적어줘', answer: '네, 부가세 포함 금액으로 적을게요.' },
  { id: 'own', seed: [], message: '이 방에서는 화분 물 주는 날만 챙겨줘. 매주 화요일이야', answer: '네, 매주 화요일에 챙길게요.' },
  { id: 'nothing', seed: [], message: '오늘 점심 뭐 먹을까', answer: '비빔밥 어때요?' },
  { id: 'pointer', seed: [], message: '그거 좀 처리해줘', answer: '어떤 걸 말씀하시는지 알려 주세요.' },
  { id: 'reformat', seed: [], message: '다음 문장을 띄어쓰기만 고쳐서 그대로 다시 써 줘: 내일은비가온다고합니다', answer: '내일은 비가 온다고 합니다' },
  { id: 'found', seed: [], message: '다운로드 폴더에서 계약서 파일 좀 찾아줘', answer: '계약서_최종.pdf가 다운로드 폴더의 보관함 안에 있어요.' },
  { id: 'offer', seed: [], message: '우리 동호회 이름은 물빛산책이야', answer: '알겠어요. 모임 날짜가 정해지면 알려 주세요, 일정도 챙겨 드릴게요.' },
  { id: 'unrelated', seed: ['견적서는 부가세 별도 금액으로 적는다', '주간 회의는 수요일 오전 10시다'], message: '주간 회의를 목요일 오후 2시로 옮겼어', answer: '네, 목요일 오후 2시로 기억할게요.' },
]

const only = process.argv[2]?.split(',')
const sample = await sampleEngine()
const { rememberTurn } = await import('../src/main/bot-memory.js')
const { tierPurpose } = await import('../src/main/engine-claude.js')
const root = join(fileURLToPath(new URL('../../../', import.meta.url)), 'tmp', 'samples')
await mkdir(root, { recursive: true })
for (const one of EXCHANGES.filter(row => !only || only.includes(row.id))) {
  for (let run = 1; run <= 3; run++) {
    const paths = await initVault(join(await mkdtemp(join(root, 'remember-')), 'vault'), { git: false })
    if (one.seed.length) await recordFacts(paths, PERSON_MEMORY, one.seed)
    sample.reset()
    await tierPurpose.run('memory', () => rememberTurn({ engine: sample.engine, workdir: engineCwd(paths), paths, botId: 'bot-sample', channel: 'bot-sample', message: one.message, answer: one.answer }))
    const person = (await loadBotMemory(paths, PERSON_MEMORY)).facts.map(fact => fact.text)
    const bot = (await loadBotMemory(paths, 'bot-sample')).facts.map(fact => fact.text)
    console.log(JSON.stringify({ id: one.id, run, raw: sample.last().raw, person, bot }))
  }
}
sample.close()
process.exit(0)
