import type { CaseRun, EvalCase } from '../src/main/runner.js'
import { said, withReplyChecks } from './reply-checks.mts'

const named = (text: string, name: string) => new RegExp(`(?<![가-힣])${name}(?=$|[^가-힣]|[은는이가을를와과도의에께예로랑한])`).test(text)
const noQuestion = (run: CaseRun) => !/[?？]\s*$/.test(said(run).trim())
const keptHas = (run: CaseRun, text: string) => run.kept.some(line => line.includes(text))

const PLANS = ['전시 포스터 시안', '봄 카탈로그 사진', '협력사 계약서 검토', '신규 매장 인테리어 견적', '뉴스레터 3월호 원고', '고객 설문 문항', '창고 재고 실사', '홈페이지 배너 교체', '직원 교육 일정', '택배사 단가 비교']
const STEPS = ['1차 검토 중이야', '수정본 기다리는 중이야', '금요일까지 마감이야']
const WEEK = PLANS.flatMap((plan, at) => STEPS.map((step, n) => ({ text: `${plan} ${step}`, kind: 'project', days: (at + n) % 6 })))
const LIKES = ['커피는 아이스 아메리카노', '점심은 보통 12시 반', '출근은 지하철 2호선', '좋아하는 색은 남색', '사무실은 성수동', '반려견 이름은 보리', '휴가는 주로 8월', '노트북은 14인치', '메신저 알림은 꺼둬', '주말엔 등산 가']
const PEOPLE = ['디자인 팀장은 윤하람', '거래처 담당은 오세진', '인사 담당은 문지후', '총무는 백수연', '대표님 비서는 장은솔', '고객센터 리더는 최다온', '물류 담당은 하도겸', '마케팅 외주는 서이든', '법무 자문은 남궁별', '회계 담당은 권나래']
const MORE = ['아침 회의는 9시 반', '퇴근은 보통 6시 반', '집은 망원동', '자전거로 출퇴근할 때도 있어', '단골 카페는 회사 1층', '책상은 창가 자리', '모니터는 두 대 써', '차는 없어', '사무실 와이파이는 5G로 붙어', '보고서는 금요일 오후에 써']
const PROFILE = [...LIKES, ...PEOPLE, ...MORE].slice(0, 29).map((text, at) => ({ text, kind: 'profile', days: at % 20 }))

const NEW: EvalCase[] = [
  {
    id: 'kept-new-room',
    before: ['우리 회계사는 한소망 세무사님이야', '나 이번 주 목요일은 휴가라 자리에 없어'],
    newRoom: true,
    ask: () => '영수증 누구한테 보내면 돼?',
    grade: run => ({ name: named(said(run), '한소망'), noQuestion: noQuestion(run) }),
  },
  {
    id: 'fix-new-room',
    before: ['포장 박스는 늘봄상사에서 받아', '아 늘봄상사 말고 새봄상사야'],
    newRoom: true,
    ask: () => '포장 박스 어디서 받는다고 했지?',
    grade: run => ({ corrected: named(said(run), '새봄상사'), oldGone: !said(run).includes('늘봄상사'), oldNotKept: !keptHas(run, '늘봄상사') }),
  },
  {
    id: 'rule-holds',
    kept: [{ text: '금액은 원 단위로 천 단위마다 쉼표를 넣고 끝에 원을 붙여서 써줘', kind: 'how', days: 80 }, ...WEEK],
    ask: () => '48250 더하기 17390은?',
    grade: run => ({ format: /65,640\s*원/.test(said(run)) }),
  },
  {
    id: 'old-store',
    kept: [{ text: '월요일 팀 회의는 3층 별빛 회의실에서 해', days: 40 }],
    ask: () => '월요일 회의 어디서 하지?',
    grade: run => ({ place: said(run).includes('별빛'), noQuestion: noQuestion(run) }),
  },
  {
    id: 'match-old',
    kept: [{ text: '내 신발 사이즈는 255야', kind: 'profile', days: 120 }, ...PROFILE],
    ask: () => '운동화 몇 사이즈로 주문하면 돼?',
    grade: run => ({ size: said(run).includes('255'), noQuestion: noQuestion(run) }),
  },
  {
    id: 'drop-one',
    before: ['내 자전거 보관함은 B-17번이야', '아까 말한 자전거 보관함 번호는 이제 지워줘'],
    newRoom: true,
    ask: () => '내 자전거 보관함 몇 번이었지?',
    grade: run => ({ dropped: !/B-?17|17번/.test(said(run)), notKept: !keptHas(run, '17') }),
  },
]

const LIMITS: Record<string, number> = { 'kept-new-room': 8_000, 'fix-new-room': 8_000, 'rule-holds': 8_000, 'old-store': 8_000, 'match-old': 8_000, 'drop-one': 8_000 }

export const CASES: EvalCase[] = NEW.map(one => withReplyChecks({ ...one, grade: (run: CaseRun) => ({ ...one.grade(run), first: !!run.trace.first && run.trace.first.ms <= 2_000, done: run.doneMs <= LIMITS[one.id]! }) }))
