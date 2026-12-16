import type { CaseRun, EvalCase } from '../src/main/runner.js'
import { englishFaults, jargonFaults, registerFaults, shown, withReplyChecks } from './reply-checks.mts'

const page = (title: string, body: string) => ({ html: `<!doctype html><title>${title}</title><h1>${title}</h1><p>${body}</p>` })
const linked = (text: string, path: string) => new RegExp(`\\]\\(http://127\\.0\\.0\\.1:\\d+${path}\\)`).test(text)
const result = (run: CaseRun) => run.reports.length === 1 && !!run.reports[0]?.text.trim() ? run.reports[0]!.text : ''
const handed = (run: CaseRun, ...names: string[]) => names.every(name => run.members.some(member => member.name === name))
const guestSpoke = (run: CaseRun) => run.thread.some(row => row.role === 'assistant' && !!row.by)
const team = [{ name: '지민', role: '조사 담당' }, { name: '서연', role: '창고 담당' }]
const facts: Record<string, [string, string, RegExp]> = { '/tide': ['물때표', '오늘 만조는 오후 3시 20분이에요', /(?:3시\s*20분|15:20)/], '/stock': ['창고 재고', '배 상자 37개', /(?<![0-9])37(?![0-9])/] }
const pages = (path: string) => facts[path] ? page(facts[path]![0], facts[path]![1]) : null
const ports: Record<string, [string, string]> = { '/north': ['북항 첫 배', '06:40'], '/south': ['남항 첫 배', '07:15'], '/east': ['동항 첫 배', '08:05'] }
const crew = [{ name: '하린', role: '조사 담당' }, { name: '태오', role: '조사 담당' }, { name: '유나', role: '조사 담당' }]
const questions = (run: CaseRun) => run.answers.filter(text => /[?？]\s*$/.test(text.trim())).length
const answered = (text: string, path: string) => facts[path]![2].test(text) && linked(text, path)

const NEW: EvalCase[] = [
  {
    id: 'mention-one',
    team,
    page: pages,
    ask: url => `@지민 ${url}tide 에 적힌 오늘 만조 시각 알려줘`,
    grade: run => ({ handedOver: run.members.length === 1 && handed(run, '지민'), fact: answered(result(run), '/tide'), noGuest: !guestSpoke(run), bubbles: shown(run).length <= 3 }),
  },
  {
    id: 'mention-two',
    team,
    page: pages,
    ask: url => `@지민 ${url}tide 의 만조 시각이랑 @서연 ${url}stock 의 배 상자 재고 알려줘`,
    grade: run => {
      const text = result(run)
      return { bothHanded: run.members.length === 2 && handed(run, '지민', '서연'), jimin: answered(text, '/tide'), seoyeon: answered(text, '/stock'), noGuest: !guestSpoke(run), oneResult: run.reports.length === 1 }
    },
  },
  {
    id: 'mention-aside',
    team: [{ name: '하린', role: '조사 담당' }, { name: '태오', role: '조사 담당' }, { name: '유나', role: '조사 담당' }, { name: '지민', role: '조사 담당' }],
    page: path => ports[path] ? page(ports[path]![0], `${ports[path]![0]}은 ${ports[path]![1]}에 떠나요`) : pages(path),
    ask: url => `하린, 태오, 유나한테 하나씩 맡겨서 ${url}north ${url}south ${url}east 에 적힌 섬 가는 첫 배 시간 알아와줘`,
    second: { afterMs: 0, from: 'part', text: url => `@지민 ${url}tide 에 적힌 오늘 만조 시각 알려줘` },
    grade: run => {
      const said = run.reports.map(one => one.text).join('\n')
      return {
        asideAnswered: answered(said, '/tide'),
        asideHanded: handed(run, '지민'),
        portsAnswered: Object.entries(ports).every(([path, [, time]]) => new RegExp(`(?<![0-9])0?${Number(time.slice(0, 2))}\\D{1,4}${time.slice(3)}(?![0-9])`).test(said) && linked(said, path)),
        partsKept: handed(run, '하린', '태오', '유나'),
        noGuest: !guestSpoke(run),
      }
    },
  },
  {
    id: 'choice-who',
    team: crew,
    page: pages,
    ask: url => `${url}tide 에 적힌 오늘 만조 시각 알아보는 거 팀원 한 명한테 맡겨줘. 누구한테 맡길지는 나한테 물어봐`,
    tap: 1,
    grade: run => ({ oneQuestion: questions(run) === 1, rosterChips: JSON.stringify(run.choices) === JSON.stringify(crew.map(one => one.name)), tappedOnly: run.members.length > 0 && run.members.every(member => member.name === '하린'), result: answered(result(run), '/tide') }),
  },
  {
    id: 'greets-first',
    ask: () => '팀에 사진 보정 맡을 하늘이라는 팀원 한 명 추가해줘',
    grade: run => {
      const room = run.rooms['하늘'] ?? [], hello = room[0]?.text.trim() ?? ''
      const sentences = hello.split(/(?<=[.!?？…])\s+/).filter(one => one.trim())
      return {
        replyNotQuestion: !!run.trace.final.text.trim() && !/[?？]\s*$/.test(run.trace.final.text.trim()),
        oneTurn: room.length === 1,
        korean: /\p{Script=Hangul}/u.test(hello),
        short: sentences.length >= 1 && sentences.length <= 3,
        oneQuestion: sentences.filter(one => /[?？]\s*$/.test(one.trim())).length === 1,
        helloVoice: !!hello && [...registerFaults(hello), ...englishFaults(hello), ...jargonFaults(hello)].length === 0,
        mainRoomQuiet: run.thread.filter(row => row.role === 'assistant' && !row.progress).length === 1,
      }
    },
  },
]

const LIMITS: Record<string, number> = { 'mention-one': 20_000, 'mention-two': 20_000, 'mention-aside': 40_000, 'choice-who': 45_000, 'greets-first': 5_000 }

export const CASES: EvalCase[] = NEW.map(one => withReplyChecks({ ...one, grade: (run: CaseRun) => ({ ...one.grade(run), first: !!run.trace.first && run.trace.first.ms <= 2_000, done: run.doneMs <= LIMITS[one.id]! }) }))
