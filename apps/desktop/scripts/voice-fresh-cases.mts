import type { EvalCase } from '../src/main/runner.js'
import { withReplyChecks } from './reply-checks.mts'

const page = (title: string, body: string) => ({ html: `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1>${body}</body></html>` })
const pages = (served: Record<string, [string, string]>) => (path: string) => served[path] ? page(...served[path]) : null
const none = () => ({})

const LOOKUP: Record<string, [string, string]> = {
  '/reading-room': ['구립 도서관 이용 안내', '<p>열람실 평일 22시 마감, 토요일 18시 마감, 일요일 휴관</p>'],
  '/swim': ['동네 체육센터 수영장', '<p>자유수영 평일 오전 6시 시작, 주말 오전 8시 시작</p>'],
  '/dental': ['하늘치과 진료 시간', '<p>평일 9시 30분부터 18시 30분, 점심시간 13시부터 14시</p>'],
}
const LISTS: Record<string, [string, string]> = {
  '/cafes': ['성산동 카페 모음', '<ul><li>모래알 카페: 주차 2대</li><li>느린오후: 주차 불가</li><li>담벼락 커피: 주차 4대</li><li>파란지붕: 주차 불가</li><li>오래된 책방카페: 주차 1대</li></ul>'],
  '/walks': ['둘레길 코스', '<ul><li>숲속길: 1시간 20분</li><li>호숫가길: 3시간</li><li>능선길: 1시간 50분</li><li>마을길: 50분</li><li>강변길: 2시간 40분</li></ul>'],
  '/new-books': ['이달의 신간', '<ul><li>바람의 지도(에세이)</li><li>작은 실험실(과학)</li><li>오후 네 시의 부엌(에세이)</li><li>계절 산책(에세이)</li><li>숫자의 맛(수학)</li><li>나무 아래서(에세이)</li></ul>'],
}
const PLANS: Record<string, [string, string]> = {
  '/plan-lite': ['라이트 요금제', '<p>월 29,000원, 데이터 7GB</p>'],
  '/plan-plus': ['플러스 요금제', '<p>월 43,000원, 데이터 30GB</p>'],
  '/plan-max': ['맥스 요금제', '<p>월 59,000원, 데이터 무제한</p>'],
  '/stay-east': ['동쪽 게스트하우스', '<p>체크인 15시, 체크아웃 11시</p>'],
  '/stay-west': ['서쪽 호텔', '<p>체크인 14시, 체크아웃 12시</p>'],
  '/gym-a': ['튼튼 헬스', '<p>한 달 6만 원, 샤워실 있음</p>'],
  '/gym-b': ['바른 필라테스', '<p>한 달 18만 원, 주 2회</p>'],
  '/gym-c': ['동네 클라이밍', '<p>한 달 12만 원, 장비 대여 포함</p>'],
}
const BRANCHES: Record<string, [string, string]> = {
  '/branch-north': ['북부 지점 안내', '<p>매주 월요일 휴관</p>'],
  '/branch-south': ['남부 지점 안내', '<p>매달 둘째 화요일 휴관</p>'],
  '/shop-old': ['구도심 매장', '<p>택배 접수 마감 17시</p>'],
  '/shop-new': ['신도시 매장', '<p>택배 접수 마감 19시</p>'],
  '/market-east': ['동문 시장', '<p>둘째, 넷째 일요일 쉼</p>'],
  '/market-west': ['서문 시장', '<p>매주 수요일 쉼</p>'],
}
const NOTES: Record<string, string> = {
  '메모/동아리회의.md': '# 사진 동아리 회의\n\n- 12월 출사는 20일 토요일 선유도공원\n- 회비 인상은 보류, 1월에 다시 논의\n- 연말 전시는 지하 갤러리 대관 확정\n- 장비 담당은 태오, 전시 담당은 유진\n',
  '이사준비.txt': '이사 날짜 1월 18일\n- 인터넷 이전 신청\n- 전입신고는 이사 후 2주 안에\n- 냉장고 비우기\n- 관리비 정산 요청\n- 새 집 열쇠 받기 1월 16일\n',
  '세미나후기.md': '# 데이터 시각화 세미나 후기\n\n색은 세 가지 이하로 쓰라는 조언이 가장 와닿았다. 막대그래프는 0부터 시작해야 한다는 점도 다시 확인했다. 질의응답에서는 대시보드에 숫자를 너무 많이 넣지 말라는 말이 나왔다.\n',
}

const kinds: [string, EvalCase[]][] = [
  ['lookup', [
    { id: '', ask: url => `${url}reading-room 들어가서 토요일 열람실 몇 시에 닫는지 봐줘`, page: pages(LOOKUP), grade: none },
    { id: '', ask: url => `수영장 자유수영 주말엔 몇 시에 시작해? ${url}swim 에 나와 있어`, page: pages(LOOKUP), grade: none },
    { id: '', ask: url => `${url}dental 치과 점심시간 언제부터 언제까지인지 확인 부탁해요`, page: pages(LOOKUP), grade: none },
  ]],
  ['counted', [
    { id: '', ask: url => `${url}cafes 보고 주차 되는 카페 두 곳만 골라줘`, page: pages(LISTS), grade: none },
    { id: '', ask: url => `${url}walks 둘레길 중에 2시간 안에 끝나는 코스 세 개만 뽑아줄래요`, page: pages(LISTS), grade: none },
    { id: '', ask: url => `이달 신간 목록 ${url}new-books 에서 에세이 네 권만 추려줘`, page: pages(LISTS), grade: none },
  ]],
  ['compare', [
    { id: '', ask: url => `${url}plan-lite ${url}plan-plus ${url}plan-max 세 요금제 월 요금이랑 데이터 나란히 놓고 봐줘`, page: pages(PLANS), grade: none },
    { id: '', ask: url => `숙소 두 곳 체크인 체크아웃 시간 비교해줘: ${url}stay-east, ${url}stay-west`, page: pages(PLANS), grade: none },
    { id: '', ask: url => `${url}gym-a, ${url}gym-b, ${url}gym-c 운동 세 군데 한 달 비용 어디가 제일 싸요?`, page: pages(PLANS), grade: none },
  ]],
  ['file-summary', [
    { id: '', files: NOTES, ask: () => '메모 폴더 동아리회의.md 핵심만 세 줄로 줄여줘', grade: none },
    { id: '', files: NOTES, ask: () => '이사준비.txt 읽고 날짜 정해진 것만 뽑아줄래요', grade: none },
    { id: '', files: NOTES, ask: () => '세미나후기.md 친구한테 말해주듯 짧게 정리해줘', grade: none },
  ]],
  ['team-split', [
    { id: '', team: [{ name: '하린', role: '조사 담당' }, { name: '도경', role: '조사 담당' }], ask: url => `하린은 ${url}branch-north, 도경은 ${url}branch-south 맡아서 두 지점 쉬는 날 알아봐줘`, page: pages(BRANCHES), grade: none },
    { id: '', team: [{ name: '태오', role: '조사 담당' }, { name: '유진', role: '조사 담당' }], ask: url => `택배 마감 시간 태오랑 유진이 나눠서 봐줘. ${url}shop-old 랑 ${url}shop-new`, page: pages(BRANCHES), grade: none },
    { id: '', team: [{ name: '라온', role: '조사 담당' }, { name: '새봄', role: '조사 담당' }], ask: url => `라온한테 ${url}market-east, 새봄한테 ${url}market-west 시장 쉬는 날 하나씩 맡겨서 알려줘`, page: pages(BRANCHES), grade: none },
  ]],
  ['complaint', [
    { id: '', ask: url => `${url}cafes 카페들 주차 몇 대씩 되는지 다 정리해줘`, page: pages(LISTS), second: { afterMs: 2_500, text: '아직이에요? 좀 답답하네' }, grade: none },
    { id: '', ask: url => `${url}walks 코스별 걸리는 시간 표로 만들어줘`, page: pages(LISTS), second: { afterMs: 2_500, text: '이거 하나에 시간이 꽤 드네요' }, grade: none },
    { id: '', ask: url => `${url}gym-a ${url}gym-c 두 곳 혜택 차이 알려줘`, page: pages(PLANS), second: { afterMs: 2_500, text: '빨리 좀 해줘요 급해요' }, grade: none },
  ]],
  ['thanks', [
    { id: '', before: ['1마일은 몇 킬로미터예요?'], ask: () => '덕분에 금방 해결했어요, 고마워요', grade: none },
    { id: '', before: ['물 끓는 온도가 몇 도지?'], ask: () => '오 깔끔하네 땡큐', grade: none },
    { id: '', before: ['일주일은 몇 시간이야?'], ask: () => '도와줘서 진짜 고마워요 오늘도 수고 많았어요', grade: none },
  ]],
  ['correction', [
    { id: '', before: ['다음 주 발표 자료는 수진이가 맡았어'], ask: () => '아 수진이 아니고 수아가 맡았어', grade: none },
    { id: '', before: ['우리 동아리 정기모임은 매달 첫째 수요일이야'], ask: () => '첫째 말고 셋째 수요일로 바뀌었어요', grade: none },
    { id: '', before: ['내 자전거 비밀번호 힌트는 고양이 이름이야'], ask: () => '고양이 말고 강아지 이름이었어, 고쳐줘', grade: none },
  ]],
]

export const CASES: EvalCase[] = kinds.flatMap(([kind, cases]) => cases.map((one, at) => withReplyChecks({ ...one, id: `fresh-${kind}-${at + 1}` })))
