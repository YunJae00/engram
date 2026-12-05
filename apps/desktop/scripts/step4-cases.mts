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
]

const LIMITS: Record<string, number> = { 'link-closed': 35_000, 'link-open': 45_000 }

export const CASES: EvalCase[] = NEW.map(one => withReplyChecks({ ...one, grade: (run: CaseRun) => ({ ...one.grade(run), first: !!run.trace.first && run.trace.first.ms <= 2_000, done: run.doneMs <= LIMITS[one.id]! }) }))
