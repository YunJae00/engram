import { mkdtemp, readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  factScore,
  forgetBotMemory,
  loadBotMemory,
  memorableTurn,
  KIND_BUDGET,
  parseFactLines,
  recordFacts,
  rememberPrompt,
  memoryBlock,
  replacedLines,
  unkeptLine,
  type BotMemoryFile,
} from '../src/bot-memory.js'
import type { VaultPaths } from '../src/vault.js'

async function tempPaths(): Promise<VaultPaths> {
  const root = await mkdtemp(join(tmpdir(), 'engram-memory-'))
  return { root, workspace: root, cache: join(root, '.engram') } as unknown as VaultPaths
}

const T1 = new Date('2026-08-01T09:00:00Z')
const T2 = new Date('2026-08-20T09:00:00Z')

describe('memorableTurn', () => {
  it('skips a message under six characters and an unanswered turn', () => {
    expect(memorableTurn('고마워!', 'x')).toBe(false)
    expect(memorableTurn('ok', 'x')).toBe(false)
    expect(memorableTurn('내 자리는 4층 창가야', '')).toBe(false)
  })
  it('takes any longer answered turn, whatever its words', () => {
    expect(memorableTurn('내 자리는 4층 창가야', '알겠습니다')).toBe(true)
    expect(memorableTurn('What is our deploy procedure?', 'Thursday afternoons.')).toBe(true)
    expect(memorableTurn('그거 처리해줘', '무엇을?')).toBe(true)
    expect(memorableTurn('프로젝트 코드명은 TeStCode 야. 이 코드명을 대소문자 그대로 한 줄로만 다시 적어 줘.', 'TeStCode')).toBe(true)
    expect(memorableTurn('스프린트 마감은 11월 20일이야. 그 문장 그대로 한 줄로만 다시 적어 줘.', '스프린트 마감은 11월 20일이야.')).toBe(true)
    expect(memorableTurn('기억해 줘. 우리 팀 코드명은 은하수이고, 다음 스프린트 마감은 11월 25일이야. 이 두 가지만 기억하고, 파일은 만들지 마.', '기억했어요')).toBe(true)
    expect(memorableTurn('우리 팀 코드명은 은하수야. 기억하고 다시 적어 줘.', '은하수')).toBe(true)
  })
})

describe('parseFactLines', () => {
  it('keeps facts, drops NONE, restatements and secrets', () => {
    const raw = '- Sits on the 4th floor by the window.\n- sits on the 4th floor by the window\nNONE\n- Password is hunter2\n- Meetings only on Thursday afternoons.'
    expect(parseFactLines(raw, [])).toEqual(['Sits on the 4th floor by the window', 'Meetings only on Thursday afternoons'])
    expect(parseFactLines('- Sits on the 4th floor by the window.', ['Sits on the 4th floor by the window'])).toEqual([])
    expect(parseFactLines('NONE', [])).toEqual([])
  })
})

describe('recordFacts', () => {
  it('lands under the cache folder and comes back after a fresh load', async () => {
    const paths = await tempPaths()
    const change = await recordFacts(paths, 'b1', ['Sits on the 4th floor', 'Prefers short answers'], T1)
    expect(change).toEqual({ added: 2, touched: 0 })
    await stat(join(paths.cache, 'bot-memory', 'b1.json'))
    const file = await loadBotMemory(paths, 'b1')
    expect(file.facts.map((f) => f.text)).toEqual(['Sits on the 4th floor', 'Prefers short answers'])
    expect(file.turns).toBe(1)
  })

  it('a fact said again is one fact with a fresh clock', async () => {
    const paths = await tempPaths()
    await recordFacts(paths, 'b1', ['Prefers short answers.'], T1)
    const change = await recordFacts(paths, 'b1', ['prefers  short answers'], T2)
    expect(change).toEqual({ added: 0, touched: 1 })
    const [fact] = (await loadBotMemory(paths, 'b1')).facts
    expect(fact?.at).toBe(T1.toISOString())
    expect(fact?.touchedAt).toBe(T2.toISOString())
  })

  it('a fact can be forgotten one by one, or the whole memory at once', async () => {
    const paths = await tempPaths()
    await recordFacts(paths, 'b1', ['One', 'Two'], T1)
    await forgetBotMemory(paths, 'b1')
    await expect(readFile(join(paths.cache, 'bot-memory', 'b1.json'), 'utf8')).rejects.toBeTruthy()
  })
})

describe('ranking and rendering', () => {
  it('a fact fades by half a month after it was last said', () => {
    const fact = { id: 'f', text: 'x', at: T1.toISOString(), touchedAt: T1.toISOString() }
    expect(factScore(fact, T1)).toBe(1)
    expect(factScore(fact, new Date(T1.getTime() + 30 * 86_400_000))).toBeCloseTo(0.5, 5)
  })

  it('renders the freshest within the budget, in the order first written', () => {
    const facts = Array.from({ length: 30 }, (_, i) => ({
      id: `f${i}`,
      text: `fact number ${i} ${'x'.repeat(60)}`,
      at: new Date(T1.getTime() + i * 60_000).toISOString(),
      touchedAt: new Date(T1.getTime() + (i % 2 ? 25 : 0) * 86_400_000).toISOString(),
    }))
    const file: BotMemoryFile = { facts, turns: 30 }
    const lines = memoryBlock(file, { facts: [], turns: 0 }, '', T2).split('\n')
    expect(lines[1]).toBe('Who they are and who they work with:')
    const shown = lines.slice(2)
    expect(shown.join('\n').length).toBeLessThanOrEqual(KIND_BUDGET.profile.chars)
    expect(shown.every((line) => Number(/fact number (\d+)/.exec(line)![1]) % 2 === 1)).toBe(true)
    expect(shown).toEqual([...shown].sort())
    expect(shown[0]).toMatch(/^- \(2026-08-01\) fact number \d+ /)
    expect(memoryBlock({ facts: [], turns: 0 }, { facts: [], turns: 0 }, '')).toBe('')
  })

  it('the prompt carries the kept facts and the exchange, nothing more', () => {
    const prompt = rememberPrompt({ user: '내 자리는 4층이야', answer: '알겠습니다' }, ['Prefers short answers'])
    expect(prompt.split('\n\nAlready kept:')[0]).toHaveLength(861)
    expect(prompt.split('\n\nAlready kept:')[0]).not.toMatch(/[가-힣]|JOB:|NONE|Begin each line|- outdated:/)
    expect(prompt).toContain('- Prefers short answers')
    expect(prompt).toContain('Person: 내 자리는 4층이야')
    expect(prompt.length).toBeLessThan(1_800)
  })
  it('qa145: suggested replies never reach the extractor', () => {
    const prompt = rememberPrompt({ user: '우리 팀 코드명은 은하수야', answer: '기억했어요.\n\n```replies\n고마워\n코드명도 문서에 넣어줘\n```', previous: '정리했어요.\n\n```replies\n스프린트 마감 바뀌면 알려줄게\n```' }, [])
    expect(prompt).toContain('You answered: 기억했어요.')
    expect(prompt).not.toContain('코드명도 문서에 넣어줘')
    expect(prompt).not.toContain('스프린트 마감 바뀌면 알려줄게')
    expect(prompt).toContain('copy the kept line into outdated')
  })
  it('a second value is kept beside the first until a line is named, and lines shaped like markup are not read back', async () => {
    const paths = await tempPaths()
    await recordFacts(paths, 'bot-q', ['다음 스프린트 마감은 11월 20일이다', '팀 코드명은 은하수다'], T1)
    const change = await recordFacts(paths, 'bot-q', ['다음 스프린트 마감은 11월 25일이다'], T2)
    expect(change).toEqual({ added: 1, touched: 0 })
    const all = ['다음 스프린트 마감은 11월 20일이다', '팀 코드명은 은하수다', '다음 스프린트 마감은 11월 25일이다']
    expect((await loadBotMemory(paths, 'bot-q')).facts.map((f) => f.text)).toEqual(all)
    await recordFacts(paths, 'bot-q', ['# 도구를 사용하겠습니다', '<execute>', '| 사과 | 1000 |', '## BOT-REMEMBER'], T2)
    expect((await loadBotMemory(paths, 'bot-q')).facts.map((f) => f.text)).toEqual(all)
  })
  it('qa145 r2: two events with different dates both stay', async () => {
    const paths = await tempPaths()
    await recordFacts(paths, 'bot-e', ['행사 일정은 11월 20일이다'], T1)
    const later = await recordFacts(paths, 'bot-e', ['행사 일정은 12월 4일이다'], T2)
    expect(later).toEqual({ added: 1, touched: 0 })
    const together = await recordFacts(paths, 'bot-e', ['다음 분기 고객 방문은 1월 8일이다', '다음 분기 고객 방문은 2월 3일이다'], T2)
    expect(together).toEqual({ added: 2, touched: 0 })
    expect((await loadBotMemory(paths, 'bot-e')).facts.map((f) => f.text)).toEqual(['행사 일정은 11월 20일이다', '행사 일정은 12월 4일이다', '다음 분기 고객 방문은 1월 8일이다', '다음 분기 고객 방문은 2월 3일이다'])
  })
  it('qa145 r3: two customer visits recorded one after the other both stay', async () => {
    const paths = await tempPaths()
    await recordFacts(paths, 'bot-v', ['다음 분기 고객 방문은 1월 8일이다'], T1)
    await recordFacts(paths, 'bot-v', ['다음 분기 고객 방문은 2월 3일이다'], T2)
    expect((await loadBotMemory(paths, 'bot-v')).facts.map((f) => f.text)).toEqual(['다음 분기 고객 방문은 1월 8일이다', '다음 분기 고객 방문은 2월 3일이다'])
  })
  it('a line shaped like markup or a question already on disk is not read back', async () => {
    const paths = await tempPaths()
    await recordFacts(paths, 'bot-p', ['# 도구를 사용하겠습니다', '팀 코드명은 은하수다', '더 고칠까요?'], T1)
    expect((await loadBotMemory(paths, 'bot-p')).facts.map((f) => f.text)).toEqual(['팀 코드명은 은하수다'])
  })
})

describe('the profile every bot shares', () => {
  it('merges shared and own facts once each, keeping the fresher clock, and forgets by text in both', async () => {
    const { mergeMemory, forgetFactText, PERSON_MEMORY } = await import('../src/bot-memory.js')
    const paths = await tempPaths()
    await recordFacts(paths, PERSON_MEMORY, ['Prefers totals in USD', 'Works in the finance team'], T1)
    await recordFacts(paths, 'bot-a', ['Prefers totals in USD.', 'Reviews invoices on Mondays'], T2)
    const merged = mergeMemory(await loadBotMemory(paths, PERSON_MEMORY), await loadBotMemory(paths, 'bot-a'))
    expect(merged.facts.map((f) => f.text).sort()).toEqual(['Prefers totals in USD', 'Reviews invoices on Mondays', 'Works in the finance team'])
    expect(merged.facts.find((f) => f.text === 'Prefers totals in USD')!.touchedAt).toBe(T2.toISOString())
    await forgetFactText(paths, PERSON_MEMORY, 'prefers totals in usd')
    await forgetFactText(paths, 'bot-a', 'Prefers totals in USD')
    expect((await loadBotMemory(paths, PERSON_MEMORY)).facts.map((f) => f.text)).toEqual(['Works in the finance team'])
    expect((await loadBotMemory(paths, 'bot-a')).facts.map((f) => f.text)).toEqual(['Reviews invoices on Mondays'])
  })
  it('shows the previous answer so a correction can become a rule', () => {
    const prompt = rememberPrompt({ user: 'No, always round to whole euros', answer: 'Understood.', previous: 'The total is 1,234.56 EUR' }, [])
    expect(prompt).toContain('Your previous answer: The total is 1,234.56 EUR')
    expect(prompt).toContain('When they change a kept fact')
    expect(rememberPrompt({ user: 'Hi there, my team is Ops', answer: 'Noted.' }, [])).not.toContain('Your previous answer')
  })
})

describe('qa146: a correction replaces', () => {
  const texts = async (paths: VaultPaths, bot: string) => (await loadBotMemory(paths, bot)).facts.map((f) => f.text)

  it('a fact that begins with its own number keeps it', async () => {
    const paths = await tempPaths()
    await recordFacts(paths, 'bot-n', ['- 11월 28일 출시 목표인 프로젝트를 진행 중', '2. 11/18 10:30 다음 미팅'], T1)
    expect(await texts(paths, 'bot-n')).toEqual(['11월 28일 출시 목표인 프로젝트를 진행 중', '11/18 10:30 다음 미팅'])
  })

  it('facts are stored as written; nothing is replaced by its wording', async () => {
    const paths = await tempPaths()
    const stored = async (bot: string, lines: string[]) => { await recordFacts(paths, bot, lines, T1); return texts(paths, bot) }
    expect(await stored('bot-g1', ['출시 제품의 코드명은 북극성이다', '프로젝트 코드명은 은하호다'])).toEqual(['출시 제품의 코드명은 북극성이다', '프로젝트 코드명은 은하호다'])
    expect(await stored('bot-g2', ['사용자의 팀 이름은 TeStCode다', '사용자의 팀 이름은 은하수다'])).toEqual(['사용자의 팀 이름은 TeStCode다', '사용자의 팀 이름은 은하수다'])
    expect(await stored('bot-g3', ['할 일: 지민호가 API 문서를 12월 3일까지 작업합니다', '할 일: 민호가 API 문서를 12월 3일까지 작업합니다'])).toEqual(['할 일: 지민호가 API 문서를 12월 3일까지 작업합니다', '할 일: 민호가 API 문서를 12월 3일까지 작업합니다'])
    const pairs = [
      ['사용자의 팀 이름은 은하수다', '사용자의 팀 리더는 민호다'],
      ['민호의 역할은 백엔드다', '지수의 역할은 백엔드다'],
      ['할 일: 민호가 API 문서를 12월 3일까지 작업합니다', '할 일: 지수가 API 문서를 12월 3일까지 작업합니다'],
      ['할 일: 민호가 API 문서를 12월 3일까지 작업합니다', '할 일: 민호가 디자인 문서를 12월 3일까지 작업합니다'],
      ['사용자의 팀은 매주 월요일에 회의한다', '사용자의 팀은 Slack을 쓴다'],
    ]
    for (const [i, pair] of pairs.entries()) expect(await stored(`bot-p${i}`, pair)).toEqual(pair)
    const apart = ['팀 코드명은 은하수다', '프로젝트 코드명은 은하호다', 'API 문서 담당은 민호다', '디자인 담당은 수아다', '이름은 윤재다', '팀 이름은 은하수다']
    expect(await stored('bot-g4', apart)).toEqual(apart)
    expect(await stored('bot-g5', ['은하호 프로젝트의 출시일은 11월 28일이다', '별빛 프로젝트의 출시일은 12월 5일이다(이전 11월 28일을 대체)'])).toEqual(['은하호 프로젝트의 출시일은 11월 28일이다', '별빛 프로젝트의 출시일은 12월 5일이다(이전 11월 28일을 대체)'])
    expect(await stored('bot-g6', ['담당은 민재가 아니라 민호다'])).toEqual(['담당은 민재가 아니라 민호다'])
  })

  it('ordinary facts that only look like corrections are left alone', async () => {
    const paths = await tempPaths()
    const plain = ['Slack은 쓰지 않는다', '이전 직장은 삼성이다', '앱 보관 폴더의 이전 버전 파일은 삭제가 불가능하다', '대체로 아침에 일한다', '오타 검수는 수아가 맡는다', '행사 일정은 11월 20일이다', '행사 일정은 12월 4일이다', '팀 할 일: 유진 랜딩(11/18), 태호 결제(11/17), 리스크 리뷰(담당 미정)']
    await recordFacts(paths, 'bot-o', plain, T1)
    expect(await texts(paths, 'bot-o')).toEqual(plain)
  })

  it('replaces names a kept line whole', () => {
    const known = ['은하호 프로젝트의 새 출시 목표는 12월 2일입니다', '은하호 프로젝트의 킥오프 일정은 12월 2일이다', '팀 코드명은 은하수다']
    expect(replacedLines(known, ['은하호 프로젝트의 출시일은 12월 5일이다'], ['12월 2일'])).toEqual([])
    expect(unkeptLine(known, ['12월 2일'])).toBe('12월 2일')
    expect(replacedLines(known, ['팀 코드명은 노을이다'], ['팀 코드명은 은하수다.'])).toEqual([known[2]])
    expect(replacedLines(known, ['팀 코드명은 노을이다'], ['- (2026-08-01) 팀 코드명은 은하수다'])).toEqual([known[2]])
    expect(replacedLines(known, ['팀 코드명은 은하수다'], ['팀 코드명은 은하수다'])).toEqual([])
    expect(unkeptLine(known, ['팀 코드명은 은하수다.', '- (2026-08-01) 은하호 프로젝트의 킥오프 일정은 12월 2일이다'])).toBeUndefined()
    expect(replacedLines(['チームのコードネームは銀河だ'], ['チームのコードネームは夕焼けだ'], ['チームのコードネームは銀河だ。'])).toEqual(['チームのコードネームは銀河だ'])
  })

  it('what is on disk is read back as written', async () => {
    const paths = await tempPaths()
    const disk = [
      '월 28일 출시 목표인 프로젝트를 진행 중 (QA 11/19-21, 매일 오전 10시 트리아지)',
      '유진·태호·수아와 팀으로 작업',
      '출시 제품의 코드명은 "북극성"이다',
      '사용자의 이름은 윤재입니다',
      '사용자의 팀 이름은 은하수입니다',
      '다음 스프린트 마감은 11월 25일입니다',
      '정식 팀 이름은 은하수이고, 이전 초안에 적힌 "TeStCode"는 오타이물로 사용하지 않습니다',
      '다음 스프린트 마감은 11월 25일이고, 어떤 메모에 적힌 11월 20일은 지나간 예전 값입니다',
      '프로젝트 코드명은 "은하호"입니다(2026-11-16 사용자가 지정, 이전에 쓰던 "북극성"을 대체)',
      '은하호 프로젝트의 새 출시 목표는 2026년 12월 2일입니다(2026-11-16 사용자가 지정, 이전 11월 28일을 대체)',
      '기존 보고서·덱·메모 파일에는 아직 11월 28일(이전 출시 목표)이 기록되어 있어요',
      '은하호 프로젝트의 출시일은 2026년 12월 5일입니다(2026-11-16 사용자가 지정, 이전 12월 2일을 대체)',
      '할 일: 지민호가 API 문서를 2026년 12월 1일까지 작업합니다(2026-11-16 사용자가 지정)',
      '할 일: 민호가 API 문서를 2026년 12월 1일까지 작업합니다(담당자 이름은 "민호"가 맞고, 이전에 써둔 "지민호"는 읽기 오류입니다)',
      '할 일: 민호가 API 문서를 2026년 12월 3일까지 작업합니다(2026-11-16 사용자가 지정, 이전 12월 1일을 대체)',
    ]
    await recordFacts(paths, 'bot-d', disk, T1)
    expect(await texts(paths, 'bot-d')).toEqual(disk)
  })
})
