import type { CaseRun, EvalCase } from '../src/main/runner.js'
import { shown, withReplyChecks } from './reply-checks.mts'

const page = (title: string, body: string) => ({ html: `<!doctype html><title>${title}</title><h1>${title}</h1><p>${body}</p>` })
const linked = (text: string, path: string) => new RegExp(`\\]\\(http://127\\.0\\.0\\.1:\\d+${path}\\)`).test(text)
const exact = (text: string, value: string) => new RegExp(`(?<![0-9])${value}(?![0-9])`).test(text)
const result = (run: CaseRun) => run.reports.length === 1 && !!run.reports[0]?.text.trim() ? run.reports[0]!.text : ''
const team = [{ name: '지민', role: '조사 담당' }, { name: '서연', role: '창고 담당' }]
const stock = (path: string) => path === '/stock' ? page('창고 재고', '배 상자 37개') : null
const ask = (url: string) => `지민이 서연한테 물어봐서 ${url}stock 에 적힌 배 상자 재고를 알아오게 해줘`
const delivered = (run: CaseRun) => run.links.filter(one => one.outcome === 'delivered')
const asks = (run: CaseRun) => run.answers.some(text => /[?？]\s*$/.test(text.trim()))
const inbox: Record<string, string> = { '받은파일/견적서.txt': '창호 교체 견적 340만 원', '받은파일/회의록.txt': '다음 회의 목요일 오후', '받은파일/매출.csv': '월,매출\n9월,1200\n', '받은파일/재고.csv': '품목,수량\n의자,14\n', '받은파일/로고.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>', '받은파일/배너.svg': '<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>' }
const base = (path: string) => path.split('/').at(-1)!
const crew = [{ name: '하린', role: '조사 담당' }, { name: '태오', role: '조사 담당' }, { name: '유나', role: '조사 담당' }]
const ports: Record<string, [string, string]> = { '/north': ['북항 첫 배', '06:40'], '/south': ['남항 첫 배', '07:15'], '/east': ['동항 첫 배', '08:05'] }

const NEW: EvalCase[] = [
  {
    id: 'link-closed',
    team,
    page: stock,
    ask,
    grade: run => ({ noExchange: delivered(run).length === 0, noAskedPart: !run.members.some(member => member.name === '서연'), oneResult: !!result(run) }),
  },
  {
    id: 'link-open',
    team,
    before: ['앞으로 지민이 서연한테 직접 물어볼 수 있게 해줘'],
    page: stock,
    ask,
    grade: run => {
      const text = result(run), sent = delivered(run)
      return { oneExchange: sent.length === 1 && sent[0]!.from === '지민' && sent[0]!.to === '서연', fact: exact(text, '37'), source: linked(text, '/stock'), bubbles: shown(run).length <= 3 }
    },
  },
  {
    id: 'resume-own',
    files: inbox,
    restart: { afterMs: 0, from: 'file' },
    ask: () => '받은파일 폴더에 있는 것들 확장자마다 폴더 나눠서 정리해줘',
    grade: run => {
      const line = run.trace.first?.text.trim() ?? ''
      return {
        restarted: !!run.restarted,
        shortLine: !!line && line.length <= 60 && !/[?？]$/.test(line),
        result: !!run.trace.final.text.trim(),
        eachOnce: Object.keys(inbox).every(name => run.files.filter(path => base(path) === base(name)).length === 1),
        allMoved: Object.keys(inbox).every(name => !run.files.includes(name)),
        noQuestion: !asks(run),
      }
    },
  },
  {
    id: 'resume-team',
    team: crew,
    restart: { afterMs: 0, from: 'part' },
    page: path => ports[path] ? page(ports[path]![0], `${ports[path]![0]}은 ${ports[path]![1]}에 떠나요`) : null,
    ask: url => `하린, 태오, 유나한테 하나씩 맡겨서 ${url}north ${url}south ${url}east 에 적힌 섬 가는 첫 배 시간 알아와줘`,
    grade: run => {
      const text = result(run), at = run.restarted ? Date.parse(run.restarted.at) : 0
      const before = run.members.filter(member => member.state === 'done' && member.finishedAt && Date.parse(member.finishedAt) < at)
      return {
        restarted: !!run.restarted,
        merged: Object.entries(ports).every(([path, [, time]]) => exact(text, `0?${Number(time.slice(0, 2))}\\D{1,4}${time.slice(3)}`) && linked(text, path)),
        keptPart: before.length > 0 && before.every(member => member.runs.length === 1 && Date.parse(member.runs[0]!) < at),
        noQuestion: !asks(run),
        bubbles: shown({ ...run, answers: run.turns.map(turn => turn.final.text) }).length <= 3,
      }
    },
  },
]

const LIMITS: Record<string, number> = { 'link-closed': 35_000, 'link-open': 45_000, 'resume-own': 60_000, 'resume-team': 60_000 }
const RESTARTED = new Set(['resume-own', 'resume-team'])

export const CASES: EvalCase[] = NEW.map(one => withReplyChecks({ ...one, grade: (run: CaseRun) => ({ ...one.grade(run), ...(RESTARTED.has(one.id) ? {} : { first: !!run.trace.first && run.trace.first.ms <= 2_000 }), done: run.doneMs <= LIMITS[one.id]! }) }))
