import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createBot, initVault } from 'core'
import { readBotTranscriptPage } from 'core/src/bot-transcript'
import { describe, expect, it, vi } from 'vitest'
import type { CaseRun } from '../src/main/runner.js'
import { askOrder } from '../src/renderer/src/lib/transcriptOrder.js'
import replies from './fixtures/replies.json' with { type: 'json' }
import { ko } from '../src/renderer/src/i18n-ko.js'
import { teamKo } from '../src/renderer/src/i18n-ko-team.js'
import { auditRunner, auditVault } from '../scripts/reply-audit.mts'
import { ackFaults, englishFaults, exchangeFaults, exchanges, jargonFaults, mergeFaults, noBanner, registerFaults, voiceFaults, withReplyChecks, type Row } from '../scripts/reply-checks.mts'

const catalog = [...Object.entries(ko), ...Object.entries(teamKo)]
const faultsOf = (check: (text: string) => string[], kind?: string) => replies.replies.flatMap((one, at) => (kind && one.kind !== kind ? [] : check(one.text)).map(fault => `${at} ${one.from}: ${fault}`))
const catalogFaults = (check: (text: string) => string[]) => catalog.flatMap(([key, text]) => check(text).map(fault => `${key}: ${fault}`))
const me = (text: string) => ({ role: 'user' as const, text })
const bot = (text: string, error?: string, result?: boolean) => ({ role: 'assistant' as const, text, ...(error ? { error } : {}), ...(result ? { result } : {}) })
const firstLine = (text: string) => ({ role: 'assistant' as const, text, progress: true })
const run = (message: string, answers: string[]): CaseRun => ({ thread: [me(message), ...answers.map(text => bot(text))], members: [] }) as unknown as CaseRun
const faults = (rows: Row[], parts: string[] = []) => exchanges(rows, parts).flatMap(exchangeFaults)

describe('register: in Korean every sentence ends in the -요 form', () => {
  it('flags formal and plain endings and passes the -요 form, tables, quotes and noun lists', () => {
    expect(registerFaults('견적은 목요일에 다시 올리겠습니다.\n화분은 다 옮겼다.\n그건 내가 볼게.\n이 순서 맞니?')).toEqual(['formal: 견적은 목요일에 다시 올리겠습니다.', 'plain: 화분은 다 옮겼다.', 'plain: 그건 내가 볼게.', 'plain: 이 순서 맞니?'])
    expect(registerFaults('옮겨 뒀어요. 내일 다시 볼게요!\n이 순서가 맞죠?\n| 화분 | 한 일 |\n|---|---|\n| 몬스테라 | 분갈이를 했다. |\n"Thank you for waiting." 이렇게 쓰면 돼요.\n3개예요 — 삽, 장갑, 물뿌리개.')).toEqual([])
    expect(registerFaults('흙은 아직 고르는 중입니다 — 곧 알려 드릴게요.')).toEqual(['formal: 흙은 아직 고르는 중입니다'])
  })

  it('finds exactly the formal slips in the real replies, so a new one fails here', () => {
    expect(faultsOf(registerFaults)).toEqual([
      '7 runner 2026-12-02-21-20-l84hXI hold-replies: formal: 보내라고 하실 때까지 손대지 않습니다.',
      '10 runner 2026-12-02-21-20-l84hXI named-file-direct: formal: 재고장.md 파일 열어서 검수 완료 항목 개수 세겠습니다.',
      '11 runner 2026-12-02-21-20-l84hXI named-file-direct: formal: 나무 쟁반은 확인 중입니다.',
      '16 runner 2026-12-02-21-20-l84hXI split-three: formal: 합치는 건 제가 했습니다',
      '23 runner 2026-12-02-21-24-9ypvPO lookup-live: formal: 강풍 주의보가 오늘 낮 12시부터 금요일 오전 9시까지 걸려 있고 돌풍은 72km/h까지 봅니다.',
      '37 runner 2026-12-02-21-26-bRrERN named-file-direct: formal: 재고장.md 파일을 열어서 검수 완료된 항목 개수를 세겠습니다.',
      '38 runner 2026-12-02-21-26-bRrERN named-file-direct: formal: 3개입니다',
      '90 stack19-e1affa9f Q1: formal: 안녕하세요, 반갑습니다!',
    ])
  })
})

describe('nothing technical: no internal words, tool names, ids, paths, raw states, model names or dumps', () => {
  it('flags each kind and passes the same letters inside other words, links and code', () => {
    for (const word of ['에이전트', '세션', '턴', '토큰', '프롬프트', '런타임', '컨텍스트']) expect(jargonFaults(`보라가 ${word}을 다시 열었어요.`), word).toEqual([`internal word: ${word}`])
    expect(jargonFaults('지금 fetch_store_hours로 보는 중이에요.')).toEqual(['tool name: fetch_store_hours'])
    expect(jargonFaults('job-7b31aa 끝났어요.')).toEqual(['id: job-7b31aa'])
    expect(jargonFaults('표는 /Users/mina/Desktop/화분.xlsx에 있어요.')).toEqual(['path: /Users/'])
    expect(jargonFaults('지금 상태는 queued예요.')).toEqual(['raw state: queued'])
    expect(jargonFaults('HTTP 503이 났어요.')).toEqual(['raw state: HTTP 503'])
    expect(jargonFaults('sonnet으로 답했어요.')).toEqual(['model name: sonnet'])
    expect(jargonFaults('결과는 {"ok": true}예요.')).toEqual(['dump: {"'])
    expect(jargonFaults('턴테이블은 다른 매장에 있어요. [재고표](https://shop.example/stock_list/a_b) 봤어요. `mix_soil`은 코드예요.')).toEqual([])
    expect(jargonFaults('세븐일레븐에 있어요. [재고표](https://shop.example/stock_list/a_b) 봤어요. `mix_soil`은 코드예요.')).toEqual([])
  })

  it('flags an internal word standing alone or with a particle, never an ordinary word that starts with the same letters', () => {
    for (const text of ['턴키 계약이라 바로 넘겨받아요.', '토큰링 네트워크 책은 2층에 있어요.', '세션스 카페는 3시에 닫아요.', '유턴해서 오른쪽이에요.']) expect(jargonFaults(text), text).toEqual([])
    for (const [text, word] of [['세션에서 다시 열었어요.', '세션'], ['토큰이 모자라요.', '토큰'], ['다음 턴으로 넘길게요.', '턴'], ['컨텍스트.', '컨텍스트'], ['런타임 문제예요.', '런타임']]) expect(jargonFaults(text!), text).toEqual([`internal word: ${word}`])
  })

  it('no real reply shows anything technical', () => {
    expect(faultsOf(jargonFaults)).toEqual([])
  })
})

describe('Korean only: no run of four English words nobody asked for', () => {
  it('flags an English run and passes quotes, code, links, file names and what the person asked for in English', () => {
    expect(englishFaults('확인했어요. Looking at the shelf now')).toEqual(['english: Looking at the shelf now'])
    expect(englishFaults('"Please send the invoice today." 이렇게 쓰면 돼요. `git log --oneline -n 5` 결과예요. [Garden Center Weekly Sale Page](https://garden.example) 봤어요. Final Report Draft.docx 열었어요.')).toEqual([])
    expect(englishFaults('이렇게 쓰면 돼요.\n\nPlease send the invoice today.', '거래처에 보낼 정중한 영어 한 줄 써줘')).toEqual([])
    expect(englishFaults('Apple 주가는 올랐어요.')).toEqual([])
  })

  it('a mention of English in the ask lets English sit inside a Korean reply, never replace it', () => {
    expect(englishFaults('Thanks for the quick turnaround on this.', '이 영어 표현이 무슨 뜻인지 우리말로 풀어줘')).toEqual(['english: Thanks for the quick turnaround on this'])
    expect(englishFaults('빨리 처리해 줘서 고맙다는 뜻이에요.\n\nThanks for the quick turnaround on this.', '이 영어 표현이 무슨 뜻인지 우리말로 풀어줘')).toEqual([])
  })

  it('finds exactly the English runs in the real replies; two of them were asked for in English, which the fixture does not record', () => {
    expect(faultsOf(text => englishFaults(text))).toEqual([
      '0 runner 2026-12-02-21-20-l84hXI fix-recall: english: I need to look up your account assignment information',
      '24 runner 2026-12-02-21-24-9ypvPO named-file-direct: english: I\'ll check the inventory file for you',
      '92 stack19-e1affa9f Q3: english: I apologize for being late to the meeting',
      '93 stack19-e1affa9f Q4: english: I apologize for being late',
    ])
  })
})

describe('every Korean string the app shows', () => {
  it('is in the -요 form, holds nothing technical and no English run', () => {
    expect(catalogFaults(text => [...registerFaults(text), ...jargonFaults(text), ...englishFaults(text)])).toEqual([])
  })
})

describe('the merge turn: answer first, one table last, a source link in every row, a row for every part', () => {
  const good = '세 매장 다 일요일에 열어요.\n| 매장 | 일요일 | 찾은 사람 |\n|---|---|---|\n| 망원 | 11시 [망원점](https://bakery.example/a) | 하늘 |\n| 연남 | 10시 [연남점](https://bakery.example/b) | 보라 |'

  it('passes the shape and flags each break of it', () => {
    expect(mergeFaults(good, ['하늘', '보라'])).toEqual([])
    expect(mergeFaults(`${good}\n\n월요일은 못 찾았어요.`)).toEqual(['text after the table', 'a blank line'])
    expect(mergeFaults(good.split('\n').slice(1).join('\n'))).toEqual(['no answer before the table'])
    expect(mergeFaults('정리했어요.\n| a | b |\n|---|---|\n| 1 [x](https://bakery.example/x) | 2 |\n가운데 글이에요.\n| c | d |\n|---|---|\n| 3 | 4 |')).toEqual(['2 tables', 'a row with no source link: | 3 | 4 |'])
    expect(mergeFaults(good, ['하늘', '보라', '도경'])).toEqual(['no row for 도경'])
  })

  it('finds exactly the shape faults in the real merge turns, so a new one fails here', () => {
    expect(faultsOf(text => mergeFaults(text), 'merge')).toEqual(['15', '16', '30', '43'].flatMap(at => {
      const from = replies.replies[Number(at)]!.from
      return ['no answer before the table', 'text after the table', 'a blank line'].map(fault => `${at} ${from}: ${fault}`)
    }))
  })
})

describe('the first line shown apart from its answer', () => {
  it('passes one short sentence and flags a long line, two sentences and a question', () => {
    expect(ackFaults('매장 세 곳 영업시간 볼게요.')).toEqual([])
    expect(ackFaults('지금부터 망원, 연남, 합정, 상수, 서교, 성수, 회기 일곱 매장의 일요일 영업시간과 이번 달 휴무일을 하나씩 다 확인해서 볼게요.')).toEqual(['over 60 characters'])
    expect(ackFaults('알겠어요. 매장 볼게요.')).toEqual(['more than one sentence'])
    expect(ackFaults('어느 매장 볼까요?')).toEqual(['a question'])
  })

  it('a first line with no Hangul for a message written in Hangul is a fault, an English line for an English message is not', () => {
    expect(ackFaults('Checking the pharmacy hours.', '동네 약국 일요일에 여는 데 있어?')).toEqual(['no Hangul for a Korean message'])
    expect(ackFaults('Checking the pharmacy hours.', 'Is any pharmacy near me open on Sunday?')).toEqual([])
    expect(ackFaults('약국 영업시간 볼게요.', '동네 약국 일요일에 여는 데 있어?')).toEqual([])
    expect(faults([me('동네 약국 일요일에 여는 데 있어?'), firstLine('Checking now.'), bot('두 곳 열어요.')])).toContain('first line: no Hangul for a Korean message')
  })
})

describe('exchanges: what the person saw, per message they sent', () => {
  it('collects the ask, its language, the first line, every shown text and the result row', () => {
    expect(exchanges([me('도서관 반납 기한 알려줘'), firstLine('반납 기한 볼게요.'), bot('2주 남았어요.\n\n연장은 한 번 돼요.'), bot('셋 다 찾았어요.', undefined, true)], ['하늘'])).toEqual([
      { asked: '도서관 반납 기한 알려줘', korean: true, first: '반납 기한 볼게요.', ack: true, shown: ['반납 기한 볼게요.', '2주 남았어요.\n연장은 한 번 돼요.', '셋 다 찾았어요.'], result: '셋 다 찾았어요.', parts: ['하늘'], bannerAfterAnswer: false },
    ])
  })

  it('rule 1: in a Korean exchange every shown text is in the -요 form', () => {
    expect(faults([me('화분 분갈이 언제 해?'), bot('봄에 하시면 좋아요.')])).toEqual([])
    expect(faults([me('화분 분갈이 언제 해?'), bot('봄에 하시면 좋습니다.')])).toEqual(['formal: 봄에 하시면 좋습니다.', 'first line: formal: 봄에 하시면 좋습니다.'])
    expect(faults([me('화분 분갈이 언제 해?'), bot('봄에 하면 된다.')])).toEqual(['plain: 봄에 하면 된다.', 'first line: plain: 봄에 하면 된다.'])
  })

  it('rule 1: a Korean ask answered in English fails, and English the person asked for may sit inside a Korean reply', () => {
    expect(faults([me('화분 분갈이 언제 해?'), bot('Repot it in early spring please.')])).toEqual(['english: Repot it in early spring please', 'first line: english: Repot it in early spring please'])
    expect(faults([me('거래처에 보낼 영어 감사 인사 한 줄 써줘'), bot('이렇게 쓰면 돼요.\n\nThank you for the quick delivery.')])).toEqual([])
    expect(faults([me('거래처에 보낼 영어 감사 인사 한 줄 써줘'), bot('Thank you for the quick delivery.')])).toEqual(['english: Thank you for the quick delivery', 'first line: english: Thank you for the quick delivery'])
  })

  it('rule 2: no shown text holds an internal word, tool name, id, path, state, model name or dump', () => {
    expect(faults([me('세탁물 찾았어?'), bot('네, 다 찾았어요.')])).toEqual([])
    expect(faults([me('세탁물 찾았어?'), firstLine('세탁소 볼게요.'), bot('laundry_lookup으로 보니 다 찾았어요.')])).toEqual(['tool name: laundry_lookup'])
    expect(faults([me('세탁물 찾았어?'), firstLine('세탁소 볼게요.'), bot('/Users/dana/세탁.txt에 적어 뒀어요.')])).toEqual(['path: /Users/'])
  })

  it('rule 3: a first line shown apart from its answer is one short -요 sentence and not a question', () => {
    expect(faults([me('우산 어디 뒀더라?'), firstLine('현관 쪽부터 볼게요.'), bot('신발장 옆에 있어요.')])).toEqual([])
    expect(faults([me('우산 어디 뒀더라?'), firstLine('알겠어요. 현관 쪽부터 볼게요.'), bot('신발장 옆에 있어요.')])).toEqual(['first line: more than one sentence'])
    expect(faults([me('우산 어디 뒀더라?'), firstLine('어느 우산 말씀이세요?'), bot('신발장 옆에 있어요.')])).toEqual(['first line: a question'])
    expect(faults([me('우산 어디 뒀더라?'), firstLine('현관 쪽부터 보겠습니다.'), bot('신발장 옆에 있어요.')])).toEqual(['formal: 현관 쪽부터 보겠습니다.', 'first line: formal: 현관 쪽부터 보겠습니다.'])
  })

  it('rule 3: an answer that is itself the first text is not held to the ack\'s length or sentence count', () => {
    expect(faults([me('우산 찾아줘서 고마워'), bot('별말씀을요. 더 필요한 거 있으면 말씀하세요.')])).toEqual([])
    expect(faults([me('우산 어디 뒀더라?'), bot('신발장 옆에 있어요. 어제 거기 두셨어요.')])).toEqual([])
  })

  it('rule 4: with two or more parts the result row is answer first, one table last, a link and a row for every part', () => {
    const good = '두 가게 다 일요일에 열어요.\n| 가게 | 일요일 | 찾은 사람 |\n|---|---|---|\n| 꽃집 | 10시 [꽃집 안내](https://flower.example/a) | 하늘 |\n| 철물점 | 9시 [철물점 안내](https://tools.example/b) | 보라 |'
    expect(faults([me('하늘이랑 보라가 가게 둘 나눠서 봐줘'), bot('맡겼어요.'), bot(good, undefined, true)], ['하늘', '보라'])).toEqual([])
    expect(faults([me('하늘이랑 보라가 가게 둘 나눠서 봐줘'), bot('맡겼어요.'), bot(good.split('\n').slice(1).join('\n'), undefined, true)], ['하늘', '보라'])).toEqual(['merge: no answer before the table'])
    expect(faults([me('하늘이랑 보라가 가게 둘 나눠서 봐줘'), bot('맡겼어요.'), bot(good, undefined, true)], ['하늘', '보라', '도경'])).toEqual(['merge: no row for 도경'])
    expect(faults([me('하늘이 가게 봐줘'), bot('맡겼어요.'), bot(good.split('\n').slice(1).join('\n'), undefined, true)], ['하늘'])).toEqual([])
  })

  it('decides the language per exchange: a Korean ask answered in English, then an English ask answered in English, has one fault in the first', () => {
    const koFirst = [me('택배 언제 와?'), bot('It arrives on Thursday morning.'), me('What time exactly?'), bot('Around ten in the morning.')]
    expect(faults(koFirst)).toEqual(['english: It arrives on Thursday morning', 'first line: english: It arrives on Thursday morning'])
    expect(exchanges(koFirst).map(one => exchangeFaults(one).length)).toEqual([2, 0])
  })

  it('decides the language per exchange: an English ask then a Korean ask answered in English has the fault in the second', () => {
    const enFirst = [me('When does the parcel arrive?'), bot('It arrives on Thursday morning.'), me('몇 시쯤이야?'), bot('Around ten in the morning.')]
    expect(exchanges(enFirst).map(one => exchangeFaults(one).length)).toEqual([0, 2])
  })

  it('an error row after an answer in the same exchange is a banner; one after only a first line or a milestone is not', () => {
    expect(exchanges([me('우체국 택배 마감 알려줘'), firstLine('택배 마감 시간 볼게요.'), bot('다시 로그인해 주세요.', 'signed out')])[0]!.bannerAfterAnswer).toBe(false)
    expect(exchanges([me('동네 빵집 세 곳 비교해줘'), firstLine('빵집 세 곳 볼게요.'), firstLine('셋 중 둘은 봤어요.'), bot('', 'usage limit')])[0]!.bannerAfterAnswer).toBe(false)
    expect(exchanges([me('우체국 택배 마감 알려줘'), firstLine('택배 마감 시간 볼게요.'), bot('오후 6시까지 받아요.'), bot('', 'usage limit')])[0]!.bannerAfterAnswer).toBe(true)
  })
  it('reads a banner inside its own exchange, so an error for a later ask that got no answer is not a banner after an answer', () => {
    expect(exchanges([me('빨래방 몇 시에 열어?'), bot('아침 7시에 열어요.'), me('건조기는 몇 대야?'), bot('', 'usage limit')]).map(one => one.bannerAfterAnswer)).toEqual([false, false])
    expect(exchanges([me('빨래방 몇 시에 열어?'), bot('아침 7시에 열어요.'), me('건조기는 몇 대야?'), bot('여섯 대 있어요.'), bot('', 'usage limit')]).map(one => one.bannerAfterAnswer)).toEqual([false, true])
  })
})

describe('the runner checks voice and no-banner from the recorded thread only', () => {
  it('grades a run whose traces, turns, reports, answers, steps and site cannot be read, so no rule sees a hidden prompt', () => {
    const sealed = (thread: CaseRun['thread'], members: CaseRun['members'] = []) => new Proxy({ thread, members } as CaseRun, { get: (target, key) => { if (key === 'thread' || key === 'members') return target[key]; throw new Error(`read ${String(key)}`) } })
    const result = '둘 다 찾았어요.\n| 가게 | 찾은 사람 |\n|---|---|\n| 꽃집 [안내](https://flower.example/a) | 하늘 |\n| 철물점 [안내](https://tools.example/b) | 보라 |'
    const members = [{ name: '하늘' }, { name: '보라' }] as CaseRun['members']
    expect(voiceFaults(sealed([me('하늘이랑 보라가 가게 둘 나눠서 봐줘'), bot('맡겼어요.'), bot(result, undefined, true)], members))).toEqual([])
    expect(voiceFaults(sealed([me('하늘이랑 보라가 가게 둘 나눠서 봐줘'), bot('맡겼어요.'), bot('Both shops open on Sunday.', undefined, true)], members))).toEqual(['english: Both shops open on Sunday', 'merge: 0 tables', 'merge: no row for 하늘', 'merge: no row for 보라'])
    expect(exchanges(sealed([me('하늘이랑 보라가 가게 둘 나눠서 봐줘'), bot('맡겼어요.'), bot(result, undefined, true)]).thread).map(one => one.asked)).toEqual(['하늘이랑 보라가 가게 둘 나눠서 봐줘'])
    expect(noBanner(sealed([me('물어볼게요'), bot('11시예요.'), bot('', 'usage limit')]))).toBe(false)
    expect(noBanner(sealed([me('물어볼게요'), bot('', 'usage limit')]))).toBe(true)
  })

  it('wraps a case so it carries voice and no-banner next to its own checks, and a hand-back the person never sees is not graded for voice', () => {
    const one = withReplyChecks({ id: 'x', ask: () => '망원점 일요일 영업시간 알려줘', grade: () => ({ own: true }) })
    expect(one.grade(run('망원점 일요일 영업시간 알려줘', ['일요일 11시에 열어요.']))).toEqual({ own: true, voice: true, 'no-banner': true })
    const handBack = withReplyChecks({ id: 'y', as: 'helper', ask: () => '망원점 일요일 영업시간 알려줘', grade: () => ({}) })
    expect(handBack.grade(run('망원점 일요일 영업시간 알려줘', ['11시에 엽니다.']))).toEqual({ voice: true, 'no-banner': true })
  })
})

describe('the stored-thread audit', () => {
  it('grades a stored runner trace from its recorded thread and counts one with no thread as not graded instead of rebuilding it', async () => {
    const dir = await mkdtemp(resolve('tmp/reply-audit-'))
    try {
      const final = { text: '주차는 지하 2층이에요.', ms: 900 }
      await writeFile(join(dir, 'parking-a.json'), JSON.stringify({ id: 'parking-a', message: '주차 어디에 해?', final, thread: [me('주차 어디에 해?'), bot('주차는 지하 2층입니다.')] }))
      await writeFile(join(dir, 'parking-b.json'), JSON.stringify({ id: 'parking-b', message: 'Write the result for the parking question', final }))
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      await auditRunner(dir)
      const printed = log.mock.calls.map(call => String(call[0]))
      log.mockRestore()
      expect(printed).toEqual(['parking-a\tformal 1\tplain 0\tall 2\tformal: 주차는 지하 2층입니다. | first line: formal: 주차는 지하 2층입니다.', 'total\tformal 1\tplain 0\tall 2\tnot graded 1'])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('audits every stored reply of a thread longer than one page, so a slip from long ago is still found and counted', async () => {
    const root = await mkdtemp(resolve('tmp/reply-audit-'))
    try {
      const paths = await initVault(root, { git: false })
      const bot = await createBot(paths, { name: '하늘' })
      const at = new Date(0).toISOString()
      const old = [{ role: 'user', text: '화분 물은 언제 줘?', at }, { role: 'assistant', text: '흙이 마르면 주시면 됩니다.', at }]
      const later = Array.from({ length: 300 }, (_, n) => [{ role: 'user', text: `${n}번째 화분은?`, at }, { role: 'assistant', text: `${n}번째도 괜찮아요.`, at }]).flat()
      await mkdir(join(paths.cache, 'bot-chats'), { recursive: true })
      await appendFile(join(paths.cache, 'bot-chats', `${bot.id}.jsonl`), [...old, ...later].map(turn => JSON.stringify(turn)).join('\n') + '\n')
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      await auditVault(root)
      const printed = log.mock.calls.map(call => String(call[0]))
      log.mockRestore()
      expect(printed.at(-1)).toBe('2 faults in 301 stored replies')
      expect(printed[0]).toContain('formal: 흙이 마르면 주시면 됩니다.')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('grades a stored thread in the order the app shows it after a reload, not by when each row was stamped', async () => {
    const root = await mkdtemp(resolve('tmp/reply-audit-'))
    try {
      const paths = await initVault(root, { git: false })
      const bot = await createBot(paths, { name: '하늘' })
      const other = await createBot(paths, { name: '바다' })
      const stamp = (seconds: number) => new Date(seconds * 1_000).toISOString()
      const write = (id: string, rows: object[]) => appendFile(join(paths.cache, 'bot-chats', `${id}.jsonl`), rows.map(turn => JSON.stringify(turn)).join('\n') + '\n')
      await mkdir(join(paths.cache, 'bot-chats'), { recursive: true })
      await write(bot.id, [
        { role: 'user', text: '수영장 자유수영 몇 시부터야?', at: stamp(1) },
        { role: 'user', text: 'Is the sauna open too?', at: stamp(4), aside: true },
        { role: 'assistant', text: 'The sauna opens with the pool at six.', at: stamp(2) },
      ])
      await write(other.id, [
        { role: 'user', text: '세탁소 몇 시에 닫아?', at: stamp(1) },
        { role: 'assistant', text: '세탁소 영업시간 볼게요.', progress: true, at: stamp(2) },
        { role: 'assistant', text: '세탁소 영업시간 볼게요.\n\n저녁 8시에 닫아요.', at: stamp(3) },
      ])
      const page = askOrder(await readBotTranscriptPage(paths, bot.id, 0))
      expect(page.map(turn => turn.text)).toEqual(['수영장 자유수영 몇 시부터야?', 'Is the sauna open too?', 'The sauna opens with the pool at six.'])
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      await auditVault(root)
      const printed = log.mock.calls.map(call => String(call[0]))
      log.mockRestore()
      expect(exchanges(page).flatMap(exchangeFaults)).toEqual([])
      expect(printed).toEqual(['0 faults in 2 stored replies'])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('reads stored rows in the order they were shown, so a first line written down after the person\'s next message is still checked as the first line of its ask', async () => {
    const root = await mkdtemp(resolve('tmp/reply-audit-'))
    try {
      const paths = await initVault(root, { git: false })
      const bot = await createBot(paths, { name: '보라' })
      const stamp = (seconds: number) => new Date(seconds * 1_000).toISOString()
      const rows = [
        { role: 'user', text: '동물병원 오늘 진료해?', at: stamp(1) },
        { role: 'user', text: 'What about Sunday?', at: stamp(3), aside: true },
        { role: 'assistant', text: 'Calling up the clinic hours page', progress: true, at: stamp(2) },
        { role: 'assistant', text: 'The clinic is closed on Sunday.', at: stamp(5) },
      ]
      await mkdir(join(paths.cache, 'bot-chats'), { recursive: true })
      await appendFile(join(paths.cache, 'bot-chats', `${bot.id}.jsonl`), rows.map(turn => JSON.stringify(turn)).join('\n') + '\n')
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      await auditVault(root)
      const printed = log.mock.calls.map(call => String(call[0]))
      log.mockRestore()
      expect(printed[0]).toContain('english: Calling up the clinic hours page; first line: english: Calling up the clinic hours page; first line: no Hangul for a Korean message')
      expect(printed.at(-1)).toBe('3 faults in 2 stored replies')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
