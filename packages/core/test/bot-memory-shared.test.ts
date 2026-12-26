import { describe, expect, it, vi } from 'vitest'
import { KIND_BUDGET, memoryBlock, normalizeFact, keptFacts, REMEMBER_SCHEMA, type BotFact } from '../src/bot-memory.js'
import { keepInMindTool } from '../src/learning-tools.js'

const factsReply = (notation: string): string => {
  const facts: { kind: string; text: string }[] = [], outdated: string[] = []
  for (const line of notation.split('\n')) {
    const mark = /^\s*(?:[-*•]\s*)?(everyone|this bot|outdated)\s*:\s*/i.exec(line)
    if (!mark) continue
    const kind = mark[1]!.toLowerCase(), text = line.slice(mark[0].length)
    if (kind === 'outdated') outdated.push(text)
    else facts.push({ kind: 'how', text })
  }
  return JSON.stringify({ facts, outdated })
}

const scoped = (raw: string, known: readonly string[]) => {
  const { kept, ...rest } = keptFacts(raw, known)
  return { shared: kept.map(line => line.text), ...rest }
}

const NOW = new Date('2026-11-10T00:00:00Z')
const day = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString()
const facts = (prefix: string, count: number, size: number): BotFact[] =>
  Array.from({ length: count }, (_, i) => ({ id: `${prefix}${i}`, text: `${prefix}${i} ${'x'.repeat(size)}`, at: day(count - i), touchedAt: day(i) }))

describe('keptFacts', () => {
  it('keeps every line as a fact about the person, with no scope of the bot\'s own, and a sentence given twice once', () => {
    expect(scoped(factsReply('- Everyone: 결정: A\n- this bot: 결정: A'), [])).toEqual({ shared: ['결정: A'] })
    expect(scoped(factsReply('* everyone: 보고서는 표로 받는 걸 좋아한다\n- THIS BOT: 사내 포털은 4층 담당이다'), [])).toEqual({ shared: ['보고서는 표로 받는 걸 좋아한다', '사내 포털은 4층 담당이다'] })
    expect(scoped(factsReply('- everyone: 결정: A\n- this bot: 결정: B'), ['결정: A'])).toEqual({ shared: ['결정: B'] })
  })

  it('keeps nothing from a reply that is not exactly the schema\'s shape', () => {
    expect(REMEMBER_SCHEMA.properties.facts.maxItems).toBe(3)
    expect(scoped('{"facts":[{"text":"이름은 윤재라고 불러 달라고 했다"}],"outdated":[]}', [])).toEqual({ shared: [] })
    expect(scoped('{"facts":[{"scope":"Everyone","text":"팀 코드명은 은하수다"}],"outdated":[]}', [])).toEqual({ shared: [] })
    expect(scoped(factsReply('- everyone: # 답변\n- this bot: | 사과 | 1000 |\n- this bot: 항목 더 추가할까요?\n- everyone: 팀 코드명은 은하수다'), [])).toEqual({ shared: [] })
    expect(scoped(JSON.stringify({ facts: [{ scope: 'everyone', kind: 'profile', text: '팀 코드명은\n은하수다' }], outdated: [] }), [])).toEqual({ shared: [] })
    expect(scoped('{"facts":[{"scope":"everyone","text":"팀 코드명은 은하수다"}],"outdated":[3]}', [])).toEqual({ shared: [] })
    expect(scoped(['```json', factsReply('- everyone: 팀 코드명은 은하수다'), '```'].join('\n'), [])).toEqual({ shared: [] })
    expect(scoped('- everyone: 팀 코드명은 은하수다', [])).toEqual({ shared: [] })
  })

  it('never keeps a secret', () => {
    expect(scoped(factsReply('- everyone: 회사 비밀번호는 Abc12345\n- this bot: token: abcdef123'), [])).toEqual({ shared: [] })
  })
})

describe('keep_in_mind scope', () => {
  it('defaults to everyone and passes this bot through', async () => {
    const keep = vi.fn(async (lines: string[]) => lines)
    const tool = keepInMindTool({ keep })
    await tool.run({ kind: 'how', facts: ['보고서는 표로 받는다'] }, { task: '' })
    expect(keep).toHaveBeenLastCalledWith(['보고서는 표로 받는다'], 'how', 'everyone')
    await tool.run({ kind: 'how', facts: ['포털은 portal.example 이다'], scope: 'this bot' }, { task: '' })
    expect(keep).toHaveBeenLastCalledWith(['포털은 portal.example 이다'], 'how', 'this bot')
    await tool.run({ kind: 'how', facts: ['다른 값'], scope: 'nobody' }, { task: '' })
    expect(keep).toHaveBeenLastCalledWith(['다른 값'], 'how', 'everyone')
    await tool.run({ kind: 'how', facts: ['프로젝트 코드명은 은하호다'], replaces: ['북극성'] }, { task: '' })
    expect(keep).toHaveBeenLastCalledWith(['프로젝트 코드명은 은하호다'], 'how', 'everyone', ['북극성'])
    await expect(tool.run({ kind: 'how', facts: ['Use the key sk-abcdefghijklmnopqrstuvwxyz123456'] }, { task: '' })).rejects.toThrow('key')
  })
})

describe('prompt budget per kind', () => {
  const kinded = (list: BotFact[], kind: NonNullable<BotFact['kind']>) => list.map(fact => ({ ...fact, kind }))
  const block = (person: BotFact[], own: BotFact[] = []) => memoryBlock({ facts: person, turns: 1 }, { facts: own, turns: 1 }, '', NOW)
  const section = (text: string, label: string) => { const lines = text.split('\n'), at = lines.indexOf(label); return at < 0 ? [] : lines.slice(at + 1).filter((_, n, rest) => rest.slice(0, n + 1).every(line => line.startsWith('- '))) }

  it('caps each kind at its own lines and characters', () => {
    expect(KIND_BUDGET).toEqual({ how: { lines: 8, chars: 500 }, profile: { lines: 8, chars: 500 }, project: { lines: 6, chars: 500 }, done: { lines: 4, chars: 300 } })
    const many = block([...kinded(facts('h', 20, 20), 'how'), ...kinded(facts('p', 20, 20), 'project')])
    expect(section(many, 'How they want things done:')).toHaveLength(8)
    expect(section(many, 'Their ongoing work:')).toHaveLength(6)
    const long = block(kinded(facts('h', 10, 150), 'how'))
    expect(section(long, 'How they want things done:').join('\n').length).toBeLessThanOrEqual(500)
  })

  it('the person\'s full store leaves the bot\'s own facts in, own first, each kind by first written', () => {
    const text = block(kinded(facts('s', 20, 40), 'profile'), kinded(facts('b', 3, 40), 'profile').map(fact => ({ ...fact, told: true as const })))
    const shown = section(text, 'Who they are and who they work with:')
    expect(shown).toHaveLength(8)
    for (const id of ['b0', 'b1', 'b2']) expect(shown.some(line => line.includes(`) ${id} `))).toBe(true)
    const untold = block(kinded(facts('s', 2, 40), 'profile'), kinded(facts('b', 3, 40), 'profile'))
    expect(section(untold, 'Who they are and who they work with:').some(line => / b\d /.test(line))).toBe(false)
    expect(JSON.stringify(REMEMBER_SCHEMA)).not.toContain('scope')
    expect(shown.map(line => line.slice(3, 13))).toEqual(shown.map(line => line.slice(3, 13)).sort())
  })
})

describe('qa145 memory pollution', () => {
  it('keeps nothing from a reply that is an answer, not a list of facts', () => {
    const derailed = '# 도구를 사용하겠습니다\n<execute>\n<command>date</command>\n</execute>\n지금 **오후 2시 정도**예요.\n## BOT-REMEMBER\n- 채팅 이름은 기다릴게요'
    expect(scoped(derailed, [])).toEqual({ shared: [] })
    const table = ['- 수정된 구조:', '- | 날짜 | 항목 | 금액 |', '- |---|---|---|', '- 날짜 열 추가', '- 합계 수식 조정됨', '- 더 고칠까요?', '- 합계를 금액 열로 옮김'].join('\n')
    expect(scoped(table, [])).toEqual({ shared: [] })
    expect(scoped(factsReply('- everyone: # 답변\n- this bot: | 사과 | 1000 |\n- everyone: 팀 코드명은 은하수다'), [])).toEqual({ shared: ['팀 코드명은 은하수다'] })
    expect(scoped(factsReply('- this bot: 항목 더 추가할까요?\n- everyone: 팀 코드명은 은하수다'), [])).toEqual({ shared: ['팀 코드명은 은하수다'] })
  })

  it('a fact a valid reply gives is kept as written, whatever its wording', () => {
    for (const junk of ['스프린트 마감 바뀌면 알려줄게', '팀 코드명(은하수)을 문서에 포함시킬 것', '표로 정리해 드릴게요.', '초안을 다시 만들어 드리겠습니다', '코드명도 문서에 넣어 주세요', "I'll let you know when the deadline moves"])
      expect(scoped(factsReply(`- everyone: ${junk}`), []).shared).toEqual([normalizeFact(junk)])
    expect(scoped(factsReply('- everyone: 스프린트 마감 바뀌면 알려줄게\n- everyone: 팀 코드명은 은하수다\n- everyone: 다음 스프린트 마감은 11월 25일이다'), []).shared).toEqual(['스프린트 마감 바뀌면 알려줄게', '팀 코드명은 은하수다', '다음 스프린트 마감은 11월 25일이다'])
    expect(scoped(factsReply('- everyone: Make sure the code name is in every report'), []).shared).toEqual(['Make sure the code name is in every report'])
    expect(scoped(factsReply('- everyone: 보고서는 표로 받는 걸 좋아한다\n- everyone: 결정: 배포는 목요일 오후에만 한다'), []).shared).toHaveLength(2)
  })

  it('r3: an outdated line is ignored when no replacement was kept', () => {
    const kept = ['다음 스프린트 마감은 11월 25일이다']
    expect(scoped(factsReply('- everyone: # 답변\n- outdated: 다음 스프린트 마감은 11월 25일이다'), kept)).toEqual({ shared: [] })
    expect(scoped(factsReply('- outdated: 다음 스프린트 마감은 11월 25일이다'), kept)).toEqual({ shared: [] })
    expect(scoped(factsReply('- everyone: 다음 스프린트 마감은 11월 27일이다\n- outdated: 다음 스프린트 마감은 11월 25일이다'), kept)).toEqual({ shared: ['다음 스프린트 마감은 11월 27일이다'], outdated: kept })
  })

  it('names a kept line outdated only when it is really kept', () => {
    expect(scoped(factsReply('- everyone: 팀 코드명은 노을이다\n- outdated: 팀 코드명은 은하수다\n- outdated: 없는 줄'), ['팀 코드명은 은하수다'])).toEqual({ shared: ['팀 코드명은 노을이다'], outdated: ['팀 코드명은 은하수다'] })
  })

  it('an outdated line that names a kept line is honoured when a fact is kept', () => {
    const deadline = ['다음 스프린트 마감은 11월 25일이다']
    expect(scoped(factsReply('- everyone: 팀 코드명은 은하수다\n- outdated: 다음 스프린트 마감은 11월 25일이다'), deadline)).toEqual({ shared: ['팀 코드명은 은하수다'], outdated: deadline })
    expect(scoped(factsReply('- everyone: 다음 스프린트 마감은 11월 27일이다\n- outdated: 다음 스프린트 마감은 11월 25일이다'), deadline).outdated).toEqual(deadline)
    expect(scoped(factsReply('- everyone: 프로젝트 코드명은 은하호다\n- outdated: 출시 제품의 코드명은 북극성이다.'), ['출시 제품의 코드명은 "북극성"이다']).outdated).toEqual(['출시 제품의 코드명은 "북극성"이다'])
    expect(scoped(factsReply('- everyone: TeStCode는 오타이므로 사용 금지\n- outdated: 다음 스프린트 마감은 11월 25일이다'), deadline)).toEqual({ shared: ['TeStCode는 오타이므로 사용 금지'], outdated: deadline })
  })

  it('an outdated line is honoured for the line it names', () => {
    const kickoff = ['은하호 프로젝트의 킥오프 일정은 11월 28일이다']
    expect(scoped(factsReply('- everyone: 은하호 프로젝트의 출시일은 12월 5일이다\n- outdated: 은하호 프로젝트의 킥오프 일정은 11월 28일이다'), kickoff)).toEqual({ shared: ['은하호 프로젝트의 출시일은 12월 5일이다'], outdated: kickoff })
    expect(scoped(factsReply('- everyone: 은하호 프로젝트의 킥오프 일정은 12월 1일이다\n- outdated: 은하호 프로젝트의 킥오프 일정은 11월 28일이다'), kickoff).outdated).toEqual(kickoff)
  })

  it('an outdated line is honoured whichever fact comes with it', () => {
    const other = ['은하호 프로젝트의 출시일은 11월 28일이다']
    expect(scoped(factsReply('- everyone: 별빛 프로젝트의 출시일은 12월 5일이다\n- outdated: 은하호 프로젝트의 출시일은 11월 28일이다'), other)).toEqual({ shared: ['별빛 프로젝트의 출시일은 12월 5일이다'], outdated: other })
    expect(scoped(factsReply('- everyone: 프로젝트 출시일은 12월 5일이다\n- outdated: 은하호 프로젝트의 출시일은 11월 28일이다'), other).outdated).toEqual(other)
  })

  it('a fact about a file or an app is kept as the reply gives it', () => {
    expect(scoped(factsReply('- everyone: 앱 보관 폴더의 이전 버전 파일은 삭제가 불가능하다\n- everyone: 사용자메모 파일은 workspace 폴더에 있다'), [])).toEqual({ shared: ['앱 보관 폴더의 이전 버전 파일은 삭제가 불가능하다', '사용자메모 파일은 workspace 폴더에 있다'] })
    expect(scoped(factsReply('- everyone: Office app cannot delete archived files'), [])).toEqual({ shared: ['Office app cannot delete archived files'] })
    expect(scoped(factsReply('- everyone: Office app cannot delete archived files'), [])).toEqual({ shared: ['Office app cannot delete archived files'] })
    for (const fact of ['Their preferred pronouns are she/her', 'Preferred name: Yun', 'Their time zone is KST', '사용자의 시간대는 KST다', '11월 지출 합계는 120만원이다'])
      expect(scoped(factsReply(`- everyone: ${fact}`), []).shared).toEqual([fact])
    const told: [string, string][] = [
      ['사용자의 팀 이름은 은하수입니다', '기억해 줘. 우리 팀 이름은 은하수야.'],
      ['다음 스프린트 마감은 11월 25일이다', '스프린트 마감이 11월 25일로 바뀌었어'],
      ['프로젝트 코드명은 은하호다', '코드명은 은하호로 바꿨어'],
      ['은하호 프로젝트의 출시일은 12월 5일이다', '아니, 출시는 12월 5일이야'],
      ['할 일: 민호가 API 문서를 12월 3일까지 작업합니다', '민호 API 문서 마감은 12월 3일이야'],
      ['사용자메모 파일은 workspace 폴더에 둔다', '사용자메모 파일은 항상 workspace 폴더에 둬'],
      ['Prefers totals in EUR', '합계는 유로로 보여 줘'],
    ]
    for (const [fact] of told) expect(scoped(factsReply(`- everyone: ${fact}`), []).shared).toEqual([fact])
  })

  it('a one-off request the reply gives as a fact is kept as written', () => {
    for (const junk of ['파일을 만들 때는 관련 앱을 열지 말고 저장만 해줘', '메모 마감 12/03이 11/28 출시 목표와 다른 것을 확인했어요', '작업 중에는 워드를 열지 마세요'])
      expect(scoped(factsReply(`- everyone: ${junk}`), []).shared).toEqual([junk])
    expect(scoped(factsReply('- everyone: 파일을 만들 때는 관련 앱을 열지 말고 저장만 해줘'), []).shared).toHaveLength(1)
  })
})
