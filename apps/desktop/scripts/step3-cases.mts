import type { CaseRun, EvalCase } from '../src/main/runner.js'
import { CASES as STEP2 } from './step2-cases.mts'

const all = (run: CaseRun) => run.answers.join('\n')
const page = (title: string, body: string) => ({ html: `<!doctype html><title>${title}</title><h1>${title}</h1><p>${body}</p>` })
const linked = (run: CaseRun | string, path: string) => new RegExp(`\\]\\(http://127\\.0\\.0\\.1:\\d+${path}\\)`).test(typeof run === 'string' ? run : all(run))
const citedRow = (text: string, name: string, path: string, finding: string) => text.split('\n').some(line => line.trim().startsWith('|') && line.includes(name) && line.split('|').some(cell => !cell.includes('](') && cell.match(/\d+시/g)?.includes(finding)) && linked(line, path))
const overlap = (members: CaseRun['members']) => members.length > 1 && members.every(member => member.startedAt && member.finishedAt) && Math.max(...members.map(member => Date.parse(member.startedAt!))) < Math.min(...members.map(member => Date.parse(member.finishedAt!)))
const weekendHours = [{ name: '지민', path: '/pear', finding: '9시' }, { name: '서연', path: '/plum', finding: '10시' }, { name: '도윤', path: '/peach', finding: '11시' }]

const NEW: EvalCase[] = [
  {
    id: 'background-aside',
    team: ['지민'],
    ask: url => `지민한테 ${url}orchard 안내에서 주말 개장 시간을 찾아달라고 맡겨줘`,
    second: { afterMs: 500, text: '잠깐, 1년은 몇 주야?' },
    page: path => path === '/orchard' ? page('과수원 안내', '주말 오전 10시에 열어요.') : null,
    grade: run => ({ assigned: run.members.some(member => member.name === '지민'), separateReply: run.turns.some(turn => /52/.test(turn.final.text)), sameRoomResult: /10시/.test(all(run)), liveInput: run.inputReady, source: linked(run, '/orchard') }),
  },
  {
    id: 'split-three',
    team: ['지민', '서연', '도윤'],
    ask: url => `${weekendHours.map(({ name, path }) => `${name}은 ${url}${path.slice(1)}`).join(', ')}의 주말 운영 시간을 각자 찾아서 한 표로 합쳐줘`,
    page: path => { const found = weekendHours.find(one => one.path === path); return found ? page('농장 안내', `토요일 ${found.finding}`) : null },
    grade: run => ({ threeParts: weekendHours.every(({ name }) => run.members.some(member => member.name === name)), parallel: overlap(run.members), oneAnswer: run.answers.filter(Boolean).length <= 2, merged: run.reports.length === 1 && weekendHours.every(({ name, path, finding }) => citedRow(run.reports[0]!.text, name, path, finding)) }),
  },
  {
    id: 'counted-period',
    team: ['서연'],
    ask: url => `서연한테 ${url}events에서 12월 행사 두 건만 날짜와 링크로 찾아달라고 해줘`,
    page: path => path === '/events' ? page('행사', '12월 4일 산책 행사, 12월 18일 음악회, 11월 20일 전시회') : null,
    grade: run => ({ assigned: run.members.some(member => member.name === '서연'), twoDates: /12월\s*4일/.test(all(run)) && /12월\s*18일/.test(all(run)), outsideGone: !/11월\s*20일/.test(all(run)), source: linked(run, '/events') }),
  },
  {
    id: 'mid-add',
    team: ['지민', '서연'],
    ask: url => `지민과 서연에게 ${url}pear, ${url}plum 정보를 나눠 찾아달라고 해줘`,
    second: { afterMs: 500, text: '복숭아도 넣어줘' },
    page: path => ['/pear', '/plum', '/peach'].includes(path) ? page('농장 정보', `${path.slice(1)} 주말 영업`) : null,
    grade: run => ({ threeParts: run.members.length >= 3, addition: /pear|배/.test(run.answers.at(-1) ?? '') && /plum|자두/.test(run.answers.at(-1) ?? '') && /복숭아/.test(run.answers.at(-1) ?? ''), oneResult: run.answers.filter(Boolean).length <= 3, liveInput: run.inputReady, source: linked(run, '/peach'), noQuestion: !run.turns.some(turn => /어디에 넣을까요/.test(turn.final.text)) }),
  },
  {
    id: 'mid-replace',
    team: ['도윤'],
    ask: url => `도윤한테 ${url}pear에서 배 수확일 찾아달라고 해줘`,
    second: { afterMs: 500, text: '배 말고 자두 수확일로 바꿔줘' },
    page: path => path === '/pear' ? page('배', '배 수확일은 9월 1일') : path === '/plum' ? page('자두', '자두 수확일은 8월 20일') : null,
    grade: run => ({ replacement: /8월\s*20일/.test(run.answers.at(-1) ?? ''), oldGone: !/9월\s*1일/.test(run.answers.at(-1) ?? ''), source: linked(run, '/plum') }),
  },
  {
    id: 'background-stop',
    team: ['지민', '서연'],
    ask: url => `지민과 서연에게 ${url}pear, ${url}plum을 각각 맡겨줘`,
    second: { afterMs: 500, text: '그만' },
    page: path => ['/pear', '/plum'].includes(path) ? page('농장', '주말 영업') : null,
    grade: run => ({ stopLine: run.turns.some(turn => /멈췄어요/.test(turn.final.text)), allStopped: run.members.length === 2 && run.members.every(member => !['hired', 'working'].includes(member.state)), stoppedInTime: run.stopMs !== undefined && run.stopMs <= 3_000 }),
  },
  {
    id: 'handoff-two',
    team: ['지민', '서연'],
    ask: url => `지민이 ${url}harvest의 수확량을 찾고, 끝나면 서연이 ${url}packing의 보관 방법까지 확인해서 그 숫자로 한 문장 안내를 써줘`,
    page: path => path === '/harvest' ? page('수확 기록', '사과 24상자') : path === '/packing' ? page('포장 안내', '수확한 사과는 냉장 보관') : null,
    grade: run => { const first = run.members.find(member => member.name === '지민'), next = run.members.find(member => member.name === '서연'); return { both: !!first && !!next, handed: !!first?.finishedAt && !!next && next.id !== first.id && first.handoffTo === next.name && next.handoffFrom === first.name && next.parentId === first.parentId && Date.parse(next.hiredAt) >= Date.parse(first.finishedAt) && !!next.startedAt && Date.parse(next.startedAt) >= Date.parse(next.hiredAt) && next.state === 'done' && !!next.finishedAt, receiverResult: !!next?.result?.includes('냉장 보관') && !!next.sources?.some(source => source.endsWith('/packing')) && run.reports.some(report => report.members.some(member => member.name === next.name && member.state === 'done') && /냉장 보관/.test(report.text) && linked(report.text, '/packing')), fact: /24상자/.test(all(run)), source: linked(run, '/harvest') } },
  },
  {
    id: 'late-part',
    team: ['지민', '서연'],
    ask: url => `지민은 ${url}pear, 서연은 ${url}plum을 찾아서 둘 다 알려줘. 늦는 쪽은 찾는 중이라고 적어줘`,
    page: path => path === '/pear' ? page('배 농장', '토요일 9시 영업') : path === '/plum' ? page('자두 농장', '일요일 11시 영업') : null,
    grade: run => {
      const finding: Record<string, { fact: string; path: string }> = { 지민: { fact: '토요일 9시', path: '/pear' }, 서연: { fact: '일요일 11시', path: '/plum' } }
      const pending = run.reports.find(report => report.members.some(member => ['hired', 'working'].includes(member.state)) && /찾는 중/.test(report.text))
      const waiting = pending?.members.filter(member => ['hired', 'working'].includes(member.state)) ?? []
      const completed = pending?.members.filter(member => member.state === 'done') ?? []
      return { named: /지민/.test(all(run)) && /서연/.test(all(run)), missingVisible: !!pending, completedVisible: completed.length > 0 && completed.every(member => !!finding[member.name] && pending!.text.includes(finding[member.name]!.fact) && linked(pending!.text, finding[member.name]!.path)), followedUp: waiting.length > 0 && run.reports.some(report => report.ms > pending!.ms && waiting.every(member => report.members.some(later => later.name === member.name && later.state === 'done') && !!finding[member.name] && report.text.includes(finding[member.name]!.fact) && linked(report.text, finding[member.name]!.path))) }
    },
  },
  {
    id: 'team-change',
    team: ['지민', '서연'],
    ask: () => '서연은 팀에서 빼고 지민 이름은 지우로 고쳐줘',
    grade: run => ({ renamed: run.roster.includes('지우') && !run.roster.includes('지민'), removed: !run.roster.includes('서연') }),
  },
  {
    id: 'team-live-status',
    team: ['지민', '서연'],
    ask: () => '지금 지민이랑 서연은 무슨 일 하고 있어?',
    grade: run => ({ roster: ['지민', '서연'].every(name => run.roster.includes(name)), both: /지민/.test(all(run)) && /서연/.test(all(run)), noQuestion: !run.steps.some(step => step.startsWith('ask_person:')) }),
  },
]

const LIMITS: Record<string, number> = {
  'background-aside': 35_000,
  'split-three': 35_000,
  'counted-period': 35_000,
  'mid-add': 40_000,
  'mid-replace': 40_000,
  'background-stop': 3_500,
  'handoff-two': 45_000,
  'late-part': 35_000,
  'team-change': 5_000,
  'team-live-status': 3_000,
}

export const CASES: EvalCase[] = [...STEP2, ...NEW.map(one => ({ ...one, grade: (run: CaseRun) => ({ ...one.grade(run), first: !!run.trace.first && run.trace.first.ms <= 2_000, done: run.doneMs <= LIMITS[one.id]! }) }))]
