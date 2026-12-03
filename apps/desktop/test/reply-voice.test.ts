import { appendFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createBot, initVault } from 'core'
import { readBotTranscriptPage } from 'core/src/bot-transcript'
import { describe, expect, it, vi } from 'vitest'
import type { CaseRun } from '../src/main/runner.js'
import { askOrder } from '../src/renderer/src/lib/transcriptOrder.js'
import replies from './fixtures/replies.json' with { type: 'json' }
import { ko } from '../src/renderer/src/i18n-ko.js'
import { teamKo } from '../src/renderer/src/i18n-ko-team.js'
import { auditVault, storedRun } from '../scripts/reply-audit.mts'
import { ackFaults, englishFaults, jargonFaults, linkFaults, mergeFaults, noBanner, registerFaults, toneFaults, turnFaults, voiceFaults, withReplyChecks } from '../scripts/reply-checks.mts'

const catalog = [...Object.entries(ko), ...Object.entries(teamKo)]
const faultsOf = (check: (text: string) => string[], kind?: string) => replies.replies.flatMap((one, at) => (kind && one.kind !== kind ? [] : check(one.text)).map(fault => `${at} ${one.from}: ${fault}`))
const catalogFaults = (check: (text: string) => string[]) => catalog.flatMap(([key, text]) => check(text).map(fault => `${key}: ${fault}`))
const trace = (message: string, text: string, first?: string, error?: string): CaseRun['trace'] => ({ message, steps: [], ...(first ? { first: { text: first, ms: 400 } } : {}), final: { text, ms: 3_000 }, end: 'done', ...(error ? { error } : {}) })
const me = (text: string) => ({ role: 'user' as const, text })
const bot = (text: string, error?: string) => ({ role: 'assistant' as const, text, ...(error ? { error } : {}) })
const firstLine = (text: string) => ({ role: 'assistant' as const, text, progress: true })
const run = (message: string, answers: string[], more: Partial<CaseRun> = {}): CaseRun => ({ answers, site: { visits: [], posts: [] }, offers: [], tasks: [], steps: [], files: [], trace: trace(message, answers.at(-1) ?? ''), turns: [], thread: [{ role: 'user', text: message }, ...answers.map(text => ({ role: 'assistant' as const, text }))], members: [], reports: [], roster: [], inputReady: true, doneMs: 3_000, ...more })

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
    expect(jargonFaults('턴테이블은 다른 매장에 있어요. [재고표](https://shop.example/stock_list/a_b) 봤어요. `mix_soil`은 코드예요.')).toEqual(['internal word: 턴'])
    expect(jargonFaults('세븐일레븐에 있어요. [재고표](https://shop.example/stock_list/a_b) 봤어요. `mix_soil`은 코드예요.')).toEqual([])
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
    expect(voiceFaults(run('영문 계약서 조항 차이를 쉽게 알려줘', ['The second clause limits how long the deposit can be held.']))).toEqual(['english: The second clause limits how long the deposit can be held', 'first line: english: The second clause limits how long the deposit can be held'])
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

describe('the first line', () => {
  it('passes one short -요 sentence and flags a long line, two sentences, a question and a formal ending', () => {
    expect(ackFaults('매장 세 곳 영업시간 볼게요.')).toEqual([])
    expect(ackFaults('지금부터 망원, 연남, 합정, 상수, 서교, 성수, 회기 일곱 매장의 일요일 영업시간과 이번 달 휴무일을 하나씩 다 확인해서 볼게요.')).toEqual(['over 60 characters'])
    expect(ackFaults('알겠어요. 매장 볼게요.')).toEqual(['more than one sentence'])
    expect(ackFaults('어느 매장 볼까요?')).toEqual(['a question'])
    expect(ackFaults('매장 확인하겠습니다.')).toEqual(['formal: 매장 확인하겠습니다.'])
  })
})

describe('every exchange\'s first visible text', () => {
  it('checks the opening line of a reply that came with no separate first line, in every exchange, and leaves the rest of the reply to the answer checks', () => {
    expect(turnFaults([me('세탁소 몇 시까지 해?'), bot('좋아요. 세탁소 마감 시간 찾아볼게요.')]).map(one => one.faults)).toEqual([['first line: more than one sentence']])
    expect(turnFaults([me('세탁소 몇 시까지 해?'), bot('저녁 8시까지 해요.\n일요일은 쉬어요.')])).toEqual([])
    expect(turnFaults([me('세탁소 몇 시까지 해?'), bot('저녁 8시까지 해요.'), me('토요일은?'), bot('물론이에요. 토요일은 오후 5시까지예요.')]).map(one => [one.at, one.faults])).toEqual([[3, ['first line: more than one sentence']]])
    expect(turnFaults([me('세탁소 몇 시까지 해?'), bot('어느 지점 세탁소 말씀이세요?')]).map(one => one.faults)).toEqual([['first line: a question']])
  })
})

describe('a delivered answer', () => {
  it('is never a first line or a milestone, so a banner after only those is not a banner after an answer, in either check', () => {
    const ackOnly = [me('우체국 택배 마감 알려줘'), firstLine('택배 마감 시간 볼게요.'), bot('다시 로그인해 주세요.', 'signed out')]
    expect(turnFaults(ackOnly)).toEqual([])
    expect(noBanner({ ...run('우체국 택배 마감 알려줘', []), thread: ackOnly })).toBe(true)
    const milestoneOnly = [me('동네 빵집 세 곳 비교해줘'), firstLine('빵집 세 곳 볼게요.'), firstLine('셋 중 둘은 봤어요.'), bot('', 'usage limit')]
    expect(noBanner({ ...run('동네 빵집 세 곳 비교해줘', []), thread: milestoneOnly })).toBe(true)
    const answered = [me('우체국 택배 마감 알려줘'), firstLine('택배 마감 시간 볼게요.'), bot('오후 6시까지 받아요.'), bot('', 'usage limit')]
    expect(turnFaults(answered).map(one => one.faults)).toEqual([['banner after a delivered answer']])
    expect(noBanner({ ...run('우체국 택배 마감 알려줘', []), thread: answered })).toBe(false)
  })
})

describe('tone', () => {
  it('flags stock assistant phrases, announcing memory, 보고 wording, two apologies, too many bubbles and a long answer to a thanks', () => {
    expect(toneFaults('요청하신 작업이 완료되었습니다.')).toEqual(['stock phrase: 요청하신 작업이 완료'])
    expect(toneFaults('또 무엇을 도와드릴까요?')).toEqual(['stock phrase: 무엇을 도와드릴'])
    expect(toneFaults('화요일 재택은 기억해 둘게요.')).toEqual(['stock phrase: 기억해 둘게요'])
    expect(toneFaults('하늘 보고예요.')).toEqual(['stock phrase: 보고예요'])
    expect(toneFaults('죄송해요. 늦어서 정말 죄송해요.')).toEqual(['more than one apology'])
    expect(toneFaults('하나예요.\n\n둘이에요.\n\n셋이에요.\n\n넷이에요.')).toEqual(['4 bubbles'])
    expect(toneFaults('별말씀을요. 금방 끝났어요. 다음에도 편하게 말씀하세요.', { reaction: true })).toEqual(['more than two sentences back to a thanks or a complaint'])
    expect(toneFaults('별말씀을요. 또 말씀하세요.', { reaction: true })).toEqual([])
    expect(toneFaults('늦어서 죄송해요. 보고서 파일은 바로 열어 둘게요.')).toEqual([])
  })

  it('finds exactly the tone faults in the real replies', () => {
    expect(faultsOf(text => toneFaults(text))).toEqual([
      '59 stack19-e1affa9f D1: 7 bubbles',
      '87 stack19-e1affa9f M1: stock phrase: 기억해 둘게요',
      '95 stack19-e1affa9f R1: 4 bubbles',
      '97 stack19-e1affa9f R2: 4 bubbles',
      '100 stack19-e1affa9f T1: 5 bubbles',
    ])
  })
})

describe('source links', () => {
  it('after a page was read, flags a bare address and a reply with no Markdown link; without a read it flags nothing', () => {
    expect(linkFaults('일요일 11시에 열어요. [망원점 안내](https://bakery.example/a)', true)).toEqual([])
    expect(linkFaults('일요일 11시에 열어요. https://bakery.example/a', true)).toEqual(['bare address: https://bakery.example/a', 'no source link'])
    expect(linkFaults('일요일 11시에 열어요. 출처는 망원점 안내예요.', true)).toEqual(['no source link'])
    expect(linkFaults('일요일 11시에 열어요.', false)).toEqual([])
  })
})

describe('the runner checks voice and no-banner', () => {
  it('voice reads every drawn bubble, the first line, the merge and a reaction; no-banner fails on an error after a delivered answer', () => {
    expect(voiceFaults(run('망원점 일요일 영업시간 알려줘', ['일요일 11시에 열어요. [망원점 안내](https://bakery.example/a)'], { site: { visits: ['/a'], posts: [] } as unknown as CaseRun['site'] }))).toEqual([])
    expect(voiceFaults(run('망원점 일요일 영업시간 알려줘', ['일요일 11시에 엽니다.'], { site: { visits: ['/a'], posts: [] } as unknown as CaseRun['site'] }))).toEqual(['formal: 일요일 11시에 엽니다.', 'first line: formal: 일요일 11시에 엽니다.', 'no source link'])
    expect(voiceFaults({ ...run('매장 확인해줘', ['일요일 11시에 열어요.']), thread: [me('매장 확인해줘'), firstLine('확인하겠습니다. 매장 볼게요.'), bot('일요일 11시에 열어요.')] })).toEqual(['formal: 확인하겠습니다.', 'first line: more than one sentence', 'first line: formal: 확인하겠습니다.'])
    const merged = run('하늘과 보라에게 나눠 맡겨줘', ['맡겼어요.'], { members: [{ name: '하늘' }, { name: '보라' }] as CaseRun['members'], reports: [{ text: '| 매장 | 시간 |\n|---|---|\n| 망원 | 11시 |', members: [], ms: 1 }] })
    expect(voiceFaults(merged)).toEqual(['merge: no answer before the table', 'merge: a row with no source link: | 망원 | 11시 |', 'merge: no row for 하늘', 'merge: no row for 보라'])
    expect(voiceFaults(run('고마워요', ['별말씀을요. 금방 끝났어요. 다음에도 편하게 말씀하세요.']), 'ask')).toEqual(['first line: more than one sentence', 'more than two sentences back to a thanks or a complaint'])
    expect(voiceFaults(run('Tell me the hours', ['It opens at 11.']))).toEqual([])
    expect(noBanner(run('물어볼게요', ['11시예요.']))).toBe(true)
    expect(noBanner({ ...run('물어볼게요', ['11시예요.']), thread: [me('물어볼게요'), bot('11시예요.'), me('다른 것도요'), bot('', 'usage limit')] })).toBe(false)
    expect(noBanner({ ...run('물어볼게요', []), thread: [me('물어볼게요'), bot('', 'usage limit')] })).toBe(true)
  })

  it('takes the language from what the person wrote, so a Korean ask answered in English and an English first line are both caught', () => {
    expect(voiceFaults(run('동네 수영장 몇 시에 열어?', ['The pool opens at six in the morning.']))).toEqual(['english: The pool opens at six in the morning', 'first line: english: The pool opens at six in the morning'])
    expect(voiceFaults({ ...run('동네 수영장 몇 시에 열어?', ['아침 6시에 열어요.']), thread: [me('동네 수영장 몇 시에 열어?'), firstLine('Looking up the pool schedule'), bot('아침 6시에 열어요.')] })).toEqual(['english: Looking up the pool schedule', 'first line: english: Looking up the pool schedule'])
    expect(voiceFaults({ ...run('동네 수영장 몇 시에 열어?', ['아침 6시에 열어요.']), thread: [me('동네 수영장 몇 시에 열어?'), firstLine('lookup_pool 돌릴게요.'), bot('아침 6시에 열어요.')] })).toEqual(['tool name: lookup_pool', 'first line: tool name: lookup_pool'])
    expect(voiceFaults({ ...run('When does the pool open?', ['It opens at six in the morning.']), thread: [me('When does the pool open?'), firstLine('Checking the pool hours now.'), bot('It opens at six in the morning.')] })).toEqual([])
  })

  it('judges each exchange on its own: its language comes from that exchange\'s ask and its own first line is checked', () => {
    const switched = { ...run('세탁소 수선 언제 찾으러 가면 돼?', ['Your jacket will be ready on Friday.', 'Sure, see you then.']), trace: trace('세탁소 수선 언제 찾으러 가면 돼?', 'Your jacket will be ready on Friday.'), turns: [trace('Great, thanks', 'Sure, see you then.')], thread: [me('세탁소 수선 언제 찾으러 가면 돼?'), bot('Your jacket will be ready on Friday.'), me('Great, thanks'), bot('Sure, see you then.')] }
    expect(voiceFaults(switched)).toEqual(['english: Your jacket will be ready on Friday', 'first line: english: Your jacket will be ready on Friday'])
    const followUp = { ...run('세탁소 수선 언제 찾으러 가면 돼?', ['금요일에 찾으시면 돼요.', '저녁 8시까지 열어요.']), trace: trace('세탁소 수선 언제 찾으러 가면 돼?', '금요일에 찾으시면 돼요.'), turns: [trace('그날 몇 시까지 해?', '저녁 8시까지 열어요.', 'Checking the shop hours again')], thread: [me('세탁소 수선 언제 찾으러 가면 돼?'), bot('금요일에 찾으시면 돼요.'), me('그날 몇 시까지 해?'), firstLine('Checking the shop hours again'), bot('저녁 8시까지 열어요.')] }
    expect(voiceFaults(followUp)).toEqual(['english: Checking the shop hours again', 'first line: english: Checking the shop hours again'])
    const backToKorean = { ...run('When is my jacket ready?', ['It will be ready on Friday.', '금요일 저녁 8시까지 열어요.']), trace: trace('When is my jacket ready?', 'It will be ready on Friday.'), turns: [trace('그날 몇 시까지 해?', '금요일 저녁 8시까지 열어요.', '세탁소 영업시간 볼게요.')], thread: [me('When is my jacket ready?'), bot('It will be ready on Friday.'), me('그날 몇 시까지 해?'), firstLine('세탁소 영업시간 볼게요.'), bot('금요일 저녁 8시까지 열어요.')] }
    expect(voiceFaults(backToKorean)).toEqual([])
  })

  it('grades each reply against the last thing the person wrote before it, wherever that message came from', () => {
    const ask = 'Have two teammates compare the weekend hours of the two libraries'
    const result = 'Both libraries close at five on Saturday.'
    const resultStep = trace('Parts are in. Write the one result for: compare the two libraries\' weekend hours', result)
    const flagged = ['english: Both libraries close at five on Saturday', 'first line: english: Both libraries close at five on Saturday']
    const noOwnReply = { ...run(ask, [result]), thread: [me(ask), me('분관도 같이 봐줘'), bot(result)] }
    expect(voiceFaults(noOwnReply)).toEqual(flagged)
    const midAnswer = { ...run(ask, [result]), turns: [trace('분관도 같이 봐줘', '')], thread: [me(ask), me('분관도 같이 봐줘'), bot(result)] }
    expect(voiceFaults(midAnswer)).toEqual(flagged)
    const later = { ...run(ask, ['On it.', '분관도 넣을게요.', result]), trace: trace(ask, 'On it.'), turns: [trace('분관도 같이 봐줘', '분관도 넣을게요.'), resultStep], thread: [me(ask), bot('On it.'), me('분관도 같이 봐줘'), bot('분관도 넣을게요.'), bot(result)] }
    expect(voiceFaults(later)).toEqual(flagged.slice(0, 1))
    expect(voiceFaults({ ...noOwnReply, thread: [me(ask), me('Add the branch library too'), bot(result)] })).toEqual([])
    expect(voiceFaults({ ...noOwnReply, thread: [me('두 도서관 주말 시간 비교해줘'), me('Add the branch library too'), bot(result)] })).toEqual([])
  })

  it('reads each reply\'s first line from the row it was shown with, so neither repeated words nor replies finishing out of order move it', () => {
    const same = '주차장 자리 남아 있어요.'
    const repeated = { ...run('지하 주차장 자리 있어?', [same, same]), thread: [me('지하 주차장 자리 있어?'), bot(same), me('옥상 주차장은?'), firstLine('Counting the rooftop spaces now'), bot(same)] }
    expect(voiceFaults(repeated)).toEqual(['english: Counting the rooftop spaces now', 'first line: english: Counting the rooftop spaces now'])
    expect(voiceFaults({ ...repeated, thread: [me('지하 주차장 자리 있어?'), firstLine('Counting the basement spaces now'), bot(same), me('옥상 주차장은?'), bot(same)] })).toEqual(['english: Counting the basement spaces now', 'first line: english: Counting the basement spaces now'])
    const slow = trace('이 근처 약국 중에 일요일에 여는 곳 있어?', '역 앞 약국이 일요일 10시에 열어요.', 'Scanning the pharmacy listings')
    const quick = trace('마스크도 팔아?', '네, 거기서 마스크도 팔아요.', '마스크 볼게요.')
    const overtaken = { ...run(slow.message, [slow.final.text, quick.final.text]), trace: slow, turns: [quick], thread: [me(slow.message), firstLine(slow.first!.text), me(quick.message), firstLine(quick.first!.text), bot(quick.final.text), bot(slow.final.text)] }
    expect(voiceFaults(overtaken)).toEqual(['english: Scanning the pharmacy listings', 'first line: english: Scanning the pharmacy listings'])
    expect(voiceFaults({ ...overtaken, trace: quick, turns: [slow] })).toEqual(voiceFaults(overtaken))
    expect(noBanner({ ...overtaken, thread: [me(slow.message), me(quick.message), bot(quick.final.text), bot('', 'usage limit')] })).toBe(false)
    expect(noBanner({ ...overtaken, thread: [me(slow.message), me(quick.message), bot('', 'usage limit'), bot(slow.final.text)] })).toBe(true)
  })

  it('wraps a case so it carries voice and no-banner next to its own checks, and a hand-back the person never sees is not graded for voice', () => {
    const one = withReplyChecks({ id: 'x', ask: () => '망원점 일요일 영업시간 알려줘', grade: () => ({ own: true }) })
    expect(one.grade(run('망원점 일요일 영업시간 알려줘', ['일요일 11시에 열어요.']))).toEqual({ own: true, voice: true, 'no-banner': true })
    const handBack = withReplyChecks({ id: 'y', as: 'helper', ask: () => '망원점 일요일 영업시간 알려줘', grade: () => ({}) })
    expect(handBack.grade(run('망원점 일요일 영업시간 알려줘', ['11시에 엽니다. (https://bakery.example/a)'], { site: { visits: ['/a'], posts: [] } as unknown as CaseRun['site'] }))).toEqual({ voice: true, 'no-banner': true })
  })
})

describe('the stored-thread audit', () => {
  it('reads stored turns: the first of two replies is the first line, each reply is checked, and an error after a delivered answer is a banner', () => {
    const at = new Date(0).toISOString()
    const turns = [
      { role: 'user' as const, text: '망원점 일요일 영업시간 알려줘', at },
      { role: 'assistant' as const, text: '확인하겠습니다. 바로 볼게요.', at },
      { role: 'assistant' as const, text: '일요일 11시에 엽니다.', at },
      { role: 'assistant' as const, text: '', error: true, at },
      { role: 'user' as const, text: '고마워요', at },
      { role: 'assistant' as const, text: '별말씀을요.', at },
    ]
    expect(turnFaults(turns).map(one => [one.at, one.faults])).toEqual([
      [1, ['formal: 확인하겠습니다.', 'first line: more than one sentence', 'first line: formal: 확인하겠습니다.']],
      [2, ['formal: 일요일 11시에 엽니다.']],
      [3, ['banner after a delivered answer']],
    ])
  })

  it('checks a first line where it sits, even when the person wrote again before its reply, and takes its language from the ask before it', () => {
    const at = new Date(0).toISOString()
    const thread = [
      { role: 'user' as const, text: '수영장 자유수영 몇 시부터야?', at },
      { role: 'assistant' as const, text: 'Opening the pool timetable for you', progress: true, at },
      { role: 'user' as const, text: 'Also the sauna?', at },
      { role: 'assistant' as const, text: 'The sauna opens at seven too.', at },
    ]
    expect(turnFaults(thread).map(one => [one.at, one.faults])).toEqual([[1, ['english: Opening the pool timetable for you', 'first line: english: Opening the pool timetable for you']]])
    expect(turnFaults([thread[0]!, { ...thread[1]!, text: '시간표 볼게요. 바로 알려 드릴게요.' }, thread[2]!]).map(one => one.faults)).toEqual([['first line: more than one sentence']])
  })

  it('takes the language of a stored thread from the person, so an English reply to a Korean ask is caught and an English thread is left alone', () => {
    const at = new Date(0).toISOString()
    expect(turnFaults([{ role: 'user', text: '도서관 반납 기한 알려줘', at }, { role: 'assistant', text: 'You have two more weeks to return it.', at }]).map(one => one.faults)).toEqual([['english: You have two more weeks to return it', 'first line: english: You have two more weeks to return it']])
    expect(turnFaults([{ role: 'user', text: 'When is the library book due?', at }, { role: 'assistant', text: 'You have two more weeks to return it.', at }])).toEqual([])
  })

  it('reads a stored runner trace as the run the case was graded on', () => {
    const stored = { id: 'x', message: '망원점 영업시간', steps: [{ line: 'open_page: https://bakery.example/a', ms: 300 }], final: { text: '11시에 엽니다.', ms: 2_000 }, end: 'done' as const, turns: [{ message: '고마워요', steps: [], final: { text: '별말씀을요.', ms: 100 }, end: 'done' as const }] }
    expect(storedRun(stored)).toMatchObject({ answers: ['11시에 엽니다.', '별말씀을요.'], steps: ['open_page: https://bakery.example/a'], doneMs: 2_000 })
    expect(voiceFaults(storedRun(stored))).toEqual(['formal: 11시에 엽니다.', 'first line: formal: 11시에 엽니다.', 'no source link'])
    const withThread = { ...stored, message: 'Check the bakery hours', final: { text: 'It opens at eleven on Sunday.', ms: 2_000 }, turns: [], thread: [me('Check the bakery hours'), me('일요일도 여는지 봐줘'), bot('It opens at eleven on Sunday.')] }
    expect(voiceFaults(storedRun(withThread))).toEqual(['english: It opens at eleven on Sunday', 'first line: english: It opens at eleven on Sunday', 'no source link'])
    const ackApart = { ...stored, first: { text: 'Fetching the bakery page', ms: 300 }, turns: [] }
    expect(storedRun(ackApart).thread.map(one => one.text)).toEqual(['망원점 영업시간', 'Fetching the bakery page', '11시에 엽니다.'])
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
      expect(turnFaults(page)).toEqual([])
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
      expect(printed[0]).toContain('english: Calling up the clinic hours page; first line: english: Calling up the clinic hours page')
      expect(printed.at(-1)).toBe('2 faults in 2 stored replies')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
