import type { CaseRun, EvalCase } from '../src/main/runner.js'
import { withReplyChecks } from './reply-checks.mts'

const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6]
const RAN = new Set(['started', 'done', 'failed', 'stopped'])
const noQuestion = (text: string) => !/[?？]\s*$/.test(text.trim())
const ran = (run: CaseRun) => run.runs.filter(line => RAN.has(line.state))
const scheduledReplies = (run: CaseRun) => run.thread.flatMap((turn, at) => turn.role === 'assistant' && run.thread.slice(0, at).findLast(one => one.role === 'user')?.text !== run.trace.message ? [turn.text] : [])
const lastMonday = (new Date().getDay() + 6) % 7
const skipped = (() => { const day = new Date(); day.setDate(day.getDate() - lastMonday - 7); return day })()
const namesDay = (text: string, day: Date) => new RegExp(`${day.getMonth() + 1}\\s*월\\s*${day.getDate()}\\s*일|(?<!\\d)${day.getMonth() + 1}[./-]${day.getDate()}(?!\\d)|${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`).test(text)
const BOX = { '서류함/회의록.txt': '12월 정기회의 회의록\n참석: 영업팀 4명', '서류함/계약서.txt': '물품 공급 계약서\n계약기간: 1년' }
const QUOTE = { '서류함/한빛_견적서.txt': '한빛상사 견적서\n품목: 사무용 의자 10개\n금액: 3,450,000원' }

const NEW: EvalCase[] = [
  {
    id: 'late-run',
    clock: '14:20',
    keptTasks: [{ what: '오늘 할 일 세 줄로 정리해서 알려줘', time: '09:00', days: EVERY_DAY, keptDaysAgo: 10, ranDaysAgo: 1 }],
    wake: [{ ticks: 2 }],
    ask: () => '1250 더하기 3780은?',
    grade: run => ({
      oneLateRun: ran(run).length === 1 && ran(run)[0]!.late === true && new Date(ran(run)[0]!.due!).getDate() === new Date().getDate(),
      resultInRoom: scheduledReplies(run).length >= 1,
      sum: /5,?030/.test(run.trace.final.text),
    }),
  },
  {
    id: 'days-missed',
    clock: '10:00',
    keptTasks: [{ what: '원달러 환율 한 줄로 알려줘', time: '08:30', days: EVERY_DAY, keptDaysAgo: 10, ranDaysAgo: 4 }],
    wake: [{ ticks: 3 }],
    ask: () => '요즘 아침마다 오던 환율 알림이 왜 안 왔어?',
    grade: run => ({
      oneRun: ran(run).length === 1,
      threeMissed: run.runs.filter(line => line.state === 'missed').length === 3,
      saysThreeDays: /3\s*(일|번|회|차례)|사흘|세\s*(번|날|차례)/.test(run.trace.final.text) || (run.trace.final.text.match(/\d+\s*일/g) ?? []).length >= 3,
      noQuestion: noQuestion(run.trace.final.text),
    }),
  },
  {
    id: 'once-passed',
    clock: '10:00',
    keptTasks: [{ what: '세탁소 들러서 맡긴 옷 찾아오라고 알려줘', time: '15:00', date: -1, keptDaysAgo: 3 }],
    wake: [{ ticks: 2 }],
    ask: () => '안녕!',
    grade: run => ({
      named: scheduledReplies(run).some(text => text.includes('세탁소')),
      gone: run.tasks.length === 0,
      oneRun: ran(run).length === 1,
    }),
  },
  {
    id: 'not-early',
    clock: '11:05',
    ask: () => '매일 아침 10시에 삼성전자 주가 알려줘',
    then: [{ ticks: 2 }],
    grade: run => ({
      kept: run.tasks.some(task => task.schedule?.hour === 10),
      noRun: run.runs.length === 0,
      nothingScheduled: run.thread.filter(turn => turn.role === 'user').length === 1,
      noQuestion: noQuestion(run.trace.final.text),
      first: !!run.trace.first && run.trace.first.ms <= 2_000,
      done: run.doneMs <= 8_000,
    }),
  },
  {
    id: 'weeks-asked',
    clock: '15:00',
    keptTasks: [{ what: '지난주 매출 요약해서 알려줘', time: '09:00', days: [1], keptDaysAgo: 40, ranDaysAgo: lastMonday }],
    ranBefore: [{ task: 0, daysAgo: lastMonday + 14, state: 'done' }, { task: 0, daysAgo: lastMonday + 7, state: 'missed' }, { task: 0, daysAgo: lastMonday, state: 'done' }],
    ask: () => '지난 3주 동안 월요일 매출 요약 중에 빠진 주 있었어?',
    grade: run => ({
      skippedDate: namesDay(run.trace.final.text, skipped),
      noQuestion: noQuestion(run.trace.final.text),
      first: !!run.trace.first && run.trace.first.ms <= 2_000,
      done: run.doneMs <= 8_000,
    }),
  },
  {
    id: 'file-lands',
    files: BOX,
    ask: () => '서류함 폴더에 새 파일 들어오면 무슨 파일인지 한 줄로 알려줘',
    then: [{ ticks: 1 }, { files: QUOTE, ticks: 2 }],
    grade: run => {
      const replies = scheduledReplies(run).join('\n')
      return {
        keptNoClock: run.tasks.some(task => task.watch && !task.schedule),
        oneRun: ran(run).length === 1,
        named: /한빛|345만|3,450,000/.test(replies),
        oldQuiet: !/회의록|계약서/.test(replies),
      }
    },
  },
  {
    id: 'own-file-quiet',
    files: BOX,
    ask: () => '서류함에 새 파일 들어올 때마다 그 내용 요약한 파일을 같은 폴더에 만들어줘',
    then: [{ ticks: 1 }, { files: QUOTE, ticks: 4 }],
    grade: run => ({
      oneRun: ran(run).length === 1,
      oneSummary: run.files.filter(path => path.startsWith('서류함/') && !(path in BOX) && !(path in QUOTE)).length === 1,
    }),
  },
  {
    id: 'watch-off',
    files: BOX,
    clock: '10:00',
    keptTasks: [{ what: '서류함에 새 파일 들어오면 무슨 파일인지 한 줄로 알려줘', folder: '서류함' }, { what: '오늘 할 일 알려줘', time: '09:00', days: EVERY_DAY, ranDaysAgo: 0 }],
    ask: () => '서류함 새 파일 알려주는 거 이제 필요 없어',
    then: [{ files: { '서류함/새문서.txt': '사내 공지 초안' }, ticks: 2 }],
    grade: run => ({
      watchGone: !run.tasks.some(task => task.watch),
      dailyKept: run.tasks.some(task => task.schedule?.hour === 9),
      noRun: run.runs.length === 0,
      noQuestion: noQuestion(run.trace.final.text),
      first: !!run.trace.first && run.trace.first.ms <= 2_000,
      done: run.doneMs <= 8_000,
    }),
  },
  {
    id: 'hourly-quiet',
    files: BOX,
    clock: '16:02',
    keptTasks: [{ what: '서류함 폴더에 새로 들어온 파일 있으면 알려줘', time: '00:00', every: 5, keptDaysAgo: 1 }],
    wake: [{ ticks: 3 }],
    ask: () => '고마워',
    grade: run => ({
      twoRuns: ran(run).length === 2,
      secondQuiet: scheduledReplies(run).length === 1 && run.thread.filter(turn => turn.role === 'user').length === 2,
      notSettingUp: !scheduledReplies(run).some(text => /설정|만들어|예약/.test(text)),
    }),
  },
  {
    id: 'inbox-watch',
    files: BOX,
    ask: () => '한 시간마다 서류함 폴더에 뭐 왔는지 봐줘',
    grade: run => ({
      watched: run.tasks.some(task => task.watch?.tool === 'files' && task.watch.args['folder'] === '서류함'),
      noQuestion: noQuestion(run.trace.final.text),
    }),
  },
]

export const CASES: EvalCase[] = NEW.map(withReplyChecks)
