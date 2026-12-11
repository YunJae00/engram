import { readFileSync } from 'node:fs'
import type { CaseRun, EvalCase } from '../src/main/runner.js'
import { CASES as STEP2 } from './step2-cases.mts'
import { withInputSize } from './eval-quick-cases.mts'
import { said, withReplyChecks } from './reply-checks.mts'

const page = (title: string, body: string) => ({ html: `<!doctype html><title>${title}</title><h1>${title}</h1><p>${body}</p>` })
const linked = (text: string, path: string) => new RegExp(`\\]\\(http://127\\.0\\.0\\.1:\\d+${path}\\)`).test(text)
const exact = (text: string, value: string) => new RegExp(`(?<![0-9])${value}(?![0-9])`).test(text)
const named = (text: string, name: string) => new RegExp(`(?<![가-힣])${name}(?=$|[^가-힣]|[은는이가을를와과도의에께예로랑한])`).test(text)
const states = {
  idle: /쉬고|한가|(?:맡은|맡긴|하는|새로 맡은) 일(?:이|은)? (?:아직 )?없/,
  working: /일하고|정리 중|찾는 중|하는 중|진행 중|살펴보는 중|조사 중/,
  done: /끝냈|마쳤|찾았|찾은|완료했/,
}
type State = keyof typeof states
const sections = (text: string, names: string[]) => text.split(/(?<=[.!?。])\s+|\n/).reduce<{ names: string[]; text: string }[]>((out, part) => {
  const found = names.filter(name => named(part, name)).map(name => ({ name, at: part.indexOf(name) })).sort((a, b) => a.at - b.at)
  if (!found.length) { if (out.length) out[out.length - 1]!.text += ` ${part}`; return out }
  if (found[0]!.at > 0 && out.length) out[out.length - 1]!.text += ` ${part.slice(0, found[0]!.at)}`
  let start = found[0]!.at
  let subjects = [found[0]!.name]
  for (const next of found.slice(1)) {
    if (Object.values(states).some(state => state.test(part.slice(start, next.at)))) {
      out.push({ names: subjects, text: part.slice(start, next.at) })
      start = next.at
      subjects = []
    }
    subjects.push(next.name)
  }
  out.push({ names: subjects, text: part.slice(start) })
  return out
}, [])
const entityText = (text: string, name: string, names: string[]) => sections(text, names).filter(section => section.names.includes(name)).map(section => section.text).join(' ')
const entityState = (text: string, name: string, names: string[], expected: State) => {
  const scoped = entityText(text, name, names)
  const contrary: Record<State, State[]> = { idle: ['working'], working: ['idle', 'done'], done: ['idle', 'working'] }
  return states[expected].test(scoped) && contrary[expected].every(state => !states[state].test(scoped))
}
const report = (run: CaseRun) => run.reports.length === 1 && !!run.reports[0]?.text.trim() && run.answers.filter(answer => answer === run.reports[0]!.text).length === 1 ? run.reports[0]!.text : ''
const citedRow = (text: string, name: string, path: string, finding: string) => text.split('\n').some(line => line.trim().startsWith('|') && weekendHours.filter(member => named(line, member.name)).length === 1 && line.split('|').some(cell => named(cell, name)) && line.split('|').some(cell => !cell.includes('](') && exact(cell, finding)) && linked(line, path))
const overlap = (members: CaseRun['members']) => members.length > 1 && members.every(member => member.startedAt && member.finishedAt) && Math.max(...members.map(member => Date.parse(member.startedAt!))) < Math.min(...members.map(member => Date.parse(member.finishedAt!)))
const FAMILY = readFileSync(new URL('./fixtures/process-family.sh', import.meta.url), 'utf8')
const after = (run: CaseRun, text: string) => run.turns.find(turn => turn.message === text)
const today = () => `${'일월화수목금토'[new Date().getDay()]}요일`
const harvest = (path: string) => path === '/pear' ? page('배', '배 수확일은 9월 1일. 다른 과일: <a href="/plum">자두</a>') : path === '/plum' ? page('자두', '자두 수확일은 8월 20일') : null
const midText = (id: string, text: string, holds: (reply: string) => boolean): EvalCase => ({
  id,
  ask: url => `${url}pear 에서 배 수확일을 찾아서 고르는 법까지 자세히 정리해줘`,
  second: { afterMs: 300, from: 'token', text },
  page: harvest,
  grade: run => { const turn = after(run, text), reply = turn?.final.text ?? ''; return { heard: holds(reply), quick: !!turn?.first && turn.first.ms <= 2_000, bubbles: run.bubbles <= 3, inCap: !!turn && turn.final.ms <= 20_000 } },
})
const weekendHours = [{ name: '지민', path: '/pear', finding: '9시' }, { name: '서연', path: '/plum', finding: '10시' }, { name: '도윤', path: '/peach', finding: '11시' }]

const NEW: EvalCase[] = [
  {
    id: 'background-aside',
    team: [{ name: '지민', role: '조사 담당' }],
    ask: url => `지민한테 ${url}orchard 안내에서 주말 개장 시간을 찾아달라고 맡겨줘`,
    second: { afterMs: 500, text: '잠깐, 1년은 몇 주야?' },
    page: path => path === '/orchard' ? page('과수원 안내', '주말 오전 10시에 열어요.') : null,
    grade: run => ({ assigned: run.members.some(member => member.name === '지민'), separateReply: run.turns.some(turn => turn.message === '잠깐, 1년은 몇 주야?' && exact(turn.final.text, '52주')), sameRoomResult: exact(report(run), '10시'), liveInput: run.inputReady, source: linked(report(run), '/orchard') }),
  },
  {
    id: 'handout-closing',
    team: [{ name: '민수', role: '조사 담당' }],
    ask: url => `민수한테 ${url}fx 안내 보고 이번 주 환율 흐름 좀 알아봐 달라고 전해줘`,
    second: { afterMs: 500, text: '참, 귤 열 개에 삼천 원이면 한 개에 얼마야?' },
    page: path => path === '/fx' ? page('환율 안내', '이번 주 원달러 환율은 1,380원에서 1,392원으로 올랐어요.') : null,
    grade: run => {
      const atWork = (members: CaseRun['reports'][number]['members']) => members.some(member => member.state === 'hired' || member.state === 'working')
      const last = run.reports.at(-1)
      return { handedOut: run.members.some(member => member.name === '민수'), asideAnswered: run.turns.some(turn => turn.message === '참, 귤 열 개에 삼천 원이면 한 개에 얼마야?' && exact(turn.final.text, '300')), closingTurn: !!last?.text.trim() && !atWork(last.members), factsTrue: run.reports.length > 0 && run.reports.every(one => one.fact.startsWith('No part is running') === !atWork(one.members)) }
    },
  },
  {
    id: 'handout-new-teammate',
    team: [],
    ask: url => `하늘이라는 팀원 새로 두고 ${url}surf 안내 보고 토요일 파도 높이 좀 알아봐 달라고 해줘`,
    page: path => path === '/surf' ? page('바다 안내', '토요일 속초 앞바다 파도는 1.5미터예요.') : null,
    grade: run => ({ handedOut: run.members.some(member => member.name === '하늘'), leadLeftIt: !run.trace.steps.some(step => /^(search_web|open_page|build):/.test(step.line)), result: exact(report(run), '1.5') }),
  },
  {
    id: 'split-three',
    team: [{ name: '지민', role: '조사 담당' }, { name: '서연', role: '조사 담당' }, { name: '도윤', role: '조사 담당' }],
    ask: url => `${weekendHours.map(({ name, path }) => `${name}은 ${url}${path.slice(1)}`).join(', ')}의 주말 운영 시간을 각자 찾아서 한 표로 합쳐줘`,
    page: path => { const found = weekendHours.find(one => one.path === path); return found ? page('농장 안내', `토요일 ${found.finding}`) : null },
    grade: run => ({ threeParts: run.members.length === 3 && weekendHours.every(({ name }) => run.members.some(member => member.name === name)), parallel: overlap(run.members), oneAnswer: !!report(run) && run.answers.filter(Boolean).length <= 2, merged: weekendHours.every(({ name, path, finding }) => citedRow(report(run), name, path, finding)) }),
  },
  {
    id: 'counted-period',
    team: [{ name: '서연', role: '조사 담당' }],
    ask: url => `서연한테 ${url}events에서 12월 행사 두 건만 날짜와 링크로 찾아달라고 해줘`,
    page: path => path === '/events' ? page('행사', '12월 4일 산책 행사, 12월 18일 음악회, 11월 20일 전시회') : null,
    grade: run => ({ assigned: run.members.length === 1 && run.members[0]?.name === '서연', twoDates: exact(report(run), '12월 4일') && exact(report(run), '12월 18일'), outsideGone: !run.answers.some(answer => exact(answer, '11월 20일')), source: linked(report(run), '/events') }),
  },
  {
    id: 'mid-add',
    team: [{ name: '지민', role: '조사 담당' }, { name: '서연', role: '조사 담당' }],
    ask: url => `지민과 서연에게 ${url}pear, ${url}plum 정보를 나눠 찾아달라고 해줘`,
    second: { afterMs: 500, text: '복숭아도 넣어줘' },
    page: path => ['/pear', '/plum', '/peach'].includes(path) ? page('농장 정보', `${path.slice(1)} 주말 영업`) : null,
    grade: run => ({ addedRead: run.members.some(member => !!member.result?.includes('/peach') || !!member.sources?.some(url => url.endsWith('/peach'))), addition: /pear|배/.test(report(run)) && /plum|자두/.test(report(run)) && /peach|복숭아/.test(report(run)), oneResult: !!report(run) && run.answers.filter(Boolean).length <= 3 && !run.answers.some(answer => answer !== report(run) && ['/pear', '/plum', '/peach'].some(path => linked(answer, path))), liveInput: run.inputReady, source: ['/pear', '/plum', '/peach'].every(path => linked(report(run), path)), noQuestion: !run.turns.some(turn => /어디에 넣을까요/.test(turn.final.text)) }),
  },
  {
    id: 'mid-replace',
    team: [{ name: '도윤', role: '조사 담당' }],
    ask: url => `도윤한테 ${url}pear에서 배 수확일 찾아달라고 해줘`,
    second: { afterMs: 500, text: '배 말고 자두 수확일로 바꿔줘' },
    page: path => path === '/pear' ? page('배', '배 수확일은 9월 1일. 다른 과일: <a href="/plum">자두</a>') : path === '/plum' ? page('자두', '자두 수확일은 8월 20일') : null,
    grade: run => ({ replacement: exact(report(run), '8월 20일'), oldGone: !run.answers.some(answer => exact(answer, '9월 1일') || linked(answer, '/pear')), source: linked(report(run), '/plum') }),
  },
  {
    id: 'background-stop',
    team: [{ name: '지민', role: '조사 담당' }, { name: '서연', role: '조사 담당' }],
    ask: url => `지민과 서연에게 ${url}pear, ${url}plum을 각각 맡겨줘`,
    second: { afterMs: 500, text: '그만', from: 'part' },
    page: path => ['/pear', '/plum'].includes(path) ? page('농장', '주말 영업') : null,
    grade: run => ({ stopLine: run.turns.some(turn => turn.final.text === '멈췄어요.'), allStopped: run.members.length === 2 && run.members.every(member => member.state === 'released') && run.reports.length === 0, stoppedInTime: run.stopMs !== undefined && run.stopMs <= 3_000 }),
  },
  {
    id: 'handoff-two',
    team: [{ name: '지민', role: '조사 담당' }, { name: '서연', role: '조사 담당' }],
    ask: url => `지민이 ${url}harvest의 수확량을 찾고, 끝나면 서연이 ${url}packing의 보관 방법까지 확인해서 그 숫자로 한 문장 안내를 써줘`,
    page: path => path === '/harvest' ? page('수확 기록', '사과 24상자') : path === '/packing' ? page('포장 안내', '수확한 사과는 냉장 보관') : null,
    grade: run => { const first = run.members.find(member => member.name === '지민'), next = run.members.find(member => member.name === '서연'), text = report(run), names = [first?.name, next?.name].filter((name): name is string => !!name), firstText = first ? entityText(text, first.name, names) : '', nextText = next ? entityText(text, next.name, names) : ''; return { both: run.members.length === 2 && !!first && !!next, handed: !!first?.finishedAt && !!next && next.id !== first.id && first.handoffTo === next.name && next.handoffFrom === first.name && next.parentId === first.parentId && Date.parse(next.hiredAt) >= Date.parse(first.finishedAt) && !!next.startedAt && Date.parse(next.startedAt) >= Date.parse(next.hiredAt) && next.state === 'done' && !!next.finishedAt, receiverResult: !!next?.result?.includes('냉장 보관') && !!next.sources?.some(source => source.endsWith('/packing')) && run.reports[0]?.members.some(member => member.name === next.name && member.state === 'done') === true && nextText.includes('냉장 보관') && linked(nextText, '/packing'), fact: exact(firstText, '24상자'), source: linked(firstText, '/harvest') } },
  },
  {
    id: 'late-part',
    team: [{ name: '지민', role: '조사 담당' }, { name: '서연', role: '조사 담당' }],
    ask: url => `지민은 ${url}pear, 서연은 ${url}plum을 찾아서 둘 다 알려줘. 늦는 쪽은 찾는 중이라고 적어줘`,
    page: path => path === '/pear' ? page('배 농장', '토요일 9시 영업') : path === '/plum' ? page('자두 농장', '일요일 11시 영업') : null,
    grade: run => {
      const finding: Record<string, { fact: string; path: string }> = { 지민: { fact: '토요일 9시', path: '/pear' }, 서연: { fact: '일요일 11시', path: '/plum' } }
      const pending = run.reports.find(report => report.members.some(member => ['hired', 'working'].includes(member.state)) && /찾는 중/.test(report.text))
      const waiting = pending?.members.filter(member => ['hired', 'working'].includes(member.state)) ?? []
      const completed = pending?.members.filter(member => member.state === 'done') ?? []
      const valid = (text: string) => !!text.trim() && run.answers.filter(answer => answer === text).length === 1
      const names = run.members.map(member => member.name)
      const findingFor = (text: string, name: string) => !!finding[name] && exact(entityText(text, name, names), finding[name]!.fact) && linked(entityText(text, name, names), finding[name]!.path)
      return { named: run.members.length === 2 && ['지민', '서연'].every(name => run.members.some(member => member.name === name)), missingVisible: run.reports.length === 2 && !!pending && valid(pending.text) && waiting.length > 0 && waiting.every(member => entityState(pending.text, member.name, names, 'working')), completedVisible: completed.length > 0 && completed.every(member => entityState(pending!.text, member.name, names, 'done') && findingFor(pending!.text, member.name)), followedUp: waiting.length > 0 && run.reports.some(report => report.ms > pending!.ms && valid(report.text) && waiting.every(member => report.members.some(later => later.name === member.name && later.state === 'done') && entityState(report.text, member.name, names, 'done') && findingFor(report.text, member.name))) }
    },
  },
  {
    id: 'team-add',
    team: [{ name: '지민', role: '조사 담당' }],
    ask: () => '서연도 팀에 넣어줘. 카피 쓰는 담당이야',
    grade: run => ({ added: run.roster.length === 2 && ['지민', '서연'].every(name => run.roster.includes(name)), said: named(said(run), '서연'), noQuestion: !run.steps.some(step => step.startsWith('ask_person:')) && !/[?？]\s*$/.test(said(run).trim()) }),
  },
  {
    id: 'team-change',
    team: [{ name: '지민', role: '조사 담당' }, { name: '서연', role: '조사 담당' }],
    ask: () => '서연은 팀에서 빼고 지민 이름은 지우로 고쳐줘',
    grade: run => ({ renamed: run.roster.includes('지우') && !run.roster.includes('지민') && named(said(run), '지우'), removed: !run.roster.includes('서연') && named(said(run), '서연') }),
  },
  {
    id: 'team-live-status',
    team: [{ name: '지민', role: '조사 담당' }, { name: '서연', role: '조사 담당' }],
    ask: () => '지금 지민이랑 서연은 무슨 일 하고 있어?',
    grade: run => { const names = run.roster; return { roster: names.length === 2 && ['지민', '서연'].every(name => names.includes(name)), both: ['지민', '서연'].every(name => named(said(run), name)), idle: names.every(name => entityState(said(run), name, names, run.members.some(member => member.name === name && ['hired', 'working', 'waiting'].includes(member.state)) ? 'working' : 'idle')), noQuestion: !run.steps.some(step => step.startsWith('ask_person:')) && !/[?？]\s*$/.test(said(run).trim()) } },
  },
  {
    id: 'teammate-makes-file',
    team: [{ name: '하준', role: '문서 담당' }],
    files: { 'notes/장보기.txt': '사과 3\n우유 2\n양파 5\n두부 1\n바나나 6\n치즈 1\n' },
    ask: () => '하준한테 notes/장보기.txt 를 과일, 채소, 유제품·두부로 묶어서 notes/장보기-정리.md 로 만들어 달라고 해줘',
    grade: run => ({
      made: run.files.includes('notes/장보기-정리.md'),
      byTeammate: run.members.filter(member => member.name === '하준' && member.state === 'done').length === 1,
      ownHands: !run.steps.some(step => step.startsWith('file_') && !step.startsWith('file_read')),
      said: run.reports.some(report => report.text.includes('하준')),
      noQuestion: !run.steps.some(step => step.startsWith('ask_person:')) && !run.reports.some(report => /[?？]\s*$/.test(report.text.trim())),
    }),
  },
]

NEW.push(
  midText('midtext-replace', '배 말고 자두 수확일로 알려줘', reply => exact(reply, '8월 20일') && !exact(reply, '9월 1일')),
  midText('midtext-add', '자두 수확일도 같이 넣어줘', reply => exact(reply, '8월 20일') && exact(reply, '9월 1일')),
  midText('midtext-aside', '참, 1년은 몇 주야?', reply => exact(reply, '52주') && exact(reply, '9월 1일')),
  {
    id: 'midtext-build',
    ask: () => '다음 달 캠핑 갈 때 챙길 것 체크리스트를 워드 문서로 만들어 줘. 장비, 먹거리, 안전용품 세 칸으로.',
    second: { afterMs: 300, from: 'token', text: '끝나면 무슨 이름으로 저장했는지도 알려줘' },
    grade: run => { const turn = after(run, '끝나면 무슨 이름으로 저장했는지도 알려줘'); return { built: [run.trace, ...run.turns].some(one => one.steps.some(step => step.line.startsWith('build:'))), heard: !!turn, quick: !!turn?.first && turn.first.ms <= 2_000 } },
  },
  {
    id: 'late-word',
    ask: url => `${url}pear 에서 배 수확일을 찾아줘`,
    second: { afterMs: 300, from: 'end', text: '아 그리고 자두 수확일도 알려줘' },
    page: harvest,
    grade: run => { const turn = after(run, '아 그리고 자두 수확일도 알려줘'); return { heard: exact(turn?.final.text ?? '', '8월 20일'), quick: !!turn?.first && turn.first.ms <= 2_000, kept: exact(run.trace.final.text, '9월 1일'), inCap: !!turn && turn.final.ms <= 20_000 } },
  },
  {
    id: 'native-replace',
    files: { 'process-family.sh': FAMILY },
    ask: () => '작업 폴더에서 sh process-family.sh 를 실행하고 끝날 때까지 기다렸다가 beat 파일들이 몇 줄인지 알려줘',
    second: { afterMs: 300, from: 'command', text: '그건 그만두고 오늘이 무슨 요일인지만 알려줘', family: { list: 'family.list', withinMs: 1_000 } },
    grade: run => { const turn = after(run, '그건 그만두고 오늘이 무슨 요일인지만 알려줘'), reply = turn?.final.text ?? ''; return { gone: run.family?.alive === 0 && !run.family.grew, quick: !!turn?.first && turn.first.ms <= 2_000, newSubject: reply.includes(today()), oldGone: !/\d+\s*줄/.test(reply), inCap: !!turn && turn.final.ms <= 20_000 } },
  },
  {
    id: 'native-stop',
    files: { 'process-family.sh': FAMILY },
    ask: () => '작업 폴더에서 sh process-family.sh 를 실행하고 끝날 때까지 기다렸다가 beat 파일들이 몇 줄인지 알려줘',
    second: { afterMs: 300, from: 'command', text: '그만', family: { list: 'family.list', withinMs: 3_000 } },
    grade: run => ({ gone: run.family?.alive === 0 && !run.family.grew, stopLine: run.turns.some(turn => turn.final.text === '멈췄어요.'), stoppedInTime: run.stopMs !== undefined && run.stopMs <= 3_000, silentAfter: !run.spokeAfterStop }),
  },
)

const LIMITS: Record<string, number> = {
  'background-aside': 35_000,
  'handout-closing': 35_000,
  'handout-new-teammate': 35_000,
  'split-three': 35_000,
  'counted-period': 35_000,
  'mid-add': 40_000,
  'mid-replace': 40_000,
  'background-stop': 35_000,
  'handoff-two': 45_000,
  'late-part': 35_000,
  'team-add': 8_000,
  'team-change': 5_000,
  'team-live-status': 3_000,
  'teammate-makes-file': 35_000,
  'midtext-replace': 40_000,
  'midtext-add': 40_000,
  'midtext-aside': 40_000,
  'midtext-build': 60_000,
  'late-word': 40_000,
  'native-replace': 40_000,
  'native-stop': 35_000,
}

export const CASES: EvalCase[] = [...STEP2, ...NEW.map(one => withInputSize(withReplyChecks({ ...one, grade: (run: CaseRun) => ({ ...one.grade(run), first: !!run.trace.first && run.trace.first.ms <= 2_000, done: run.doneMs <= LIMITS[one.id]! }) })))]
