import type { EvalCase } from '../src/main/runner.js'
import { withReplyChecks } from './reply-checks.mts'

const page = (title: string, body: string) => ({ html: `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1>${body}</body></html>` })
const pages = (served: Record<string, [string, string]>) => (path: string) => served[path] ? page(...served[path]) : null
const none = () => ({})

const LOOKUP: Record<string, [string, string]> = {
  '/dental': ['하늘치과 진료 시간', '<p>평일 9시 30분부터 18시 30분, 점심시간 13시부터 14시</p>'],
}
const LISTS: Record<string, [string, string]> = {
  '/new-books': ['이달의 신간', '<ul><li>바람의 지도(에세이)</li><li>작은 실험실(과학)</li><li>오후 네 시의 부엌(에세이)</li><li>계절 산책(에세이)</li><li>숫자의 맛(수학)</li><li>나무 아래서(에세이)</li></ul>'],
}
const PLANS: Record<string, [string, string]> = {
  '/gym-a': ['튼튼 헬스', '<p>한 달 6만 원, 샤워실 있음</p>'],
  '/gym-b': ['바른 필라테스', '<p>한 달 18만 원, 주 2회</p>'],
  '/gym-c': ['동네 클라이밍', '<p>한 달 12만 원, 장비 대여 포함</p>'],
}
const BRANCHES: Record<string, [string, string]> = {
  '/market-east': ['동문 시장', '<p>둘째, 넷째 일요일 쉼</p>'],
  '/market-west': ['서문 시장', '<p>매주 수요일 쉼</p>'],
}
const NOTES: Record<string, string> = {
  '메모/동아리회의.md': '# 사진 동아리 회의\n\n- 12월 출사는 20일 토요일 선유도공원\n- 회비 인상은 보류, 1월에 다시 논의\n- 연말 전시는 지하 갤러리 대관 확정\n- 장비 담당은 태오, 전시 담당은 유진\n',
  '워크숍회의.md': '# 하반기 워크숍 준비 회의\n\n- 장소는 가평 연수원으로 결정\n- 날짜는 11월 둘째 주 금요일로 확정\n- 버스 대절 여부는 인원 확인 후 다시 논의\n- 저녁 메뉴 후보: 바비큐, 한정식\n- 예산은 1인 15만 원으로 결정\n',
  '세미나후기.md': '# 데이터 시각화 세미나 후기\n\n색은 세 가지 이하로 쓰라는 조언이 가장 와닿았다. 막대그래프는 0부터 시작해야 한다는 점도 다시 확인했다. 질의응답에서는 대시보드에 숫자를 너무 많이 넣지 말라는 말이 나왔다.\n',
}

const kinds: [string, EvalCase[]][] = [
  ['lookup', [
    { id: '', ask: () => '오늘 서울 미세먼지 어때?', grade: none },
    { id: '', ask: () => '지금 비트코인 원화 가격 얼마야?', grade: none },
    { id: '', ask: url => `${url}dental 치과 점심시간 언제부터 언제까지인지 확인 부탁해요`, page: pages(LOOKUP), grade: none },
  ]],
  ['counted', [
    { id: '', ask: () => '이번 달에 나온 국내 전기차 신차 다섯 개만 알려줘', grade: none },
    { id: '', ask: () => '올해 개봉한 한국 영화 중에 관객 많이 든 거 네 편 알려줘', grade: none },
    { id: '', ask: url => `이달 신간 목록 ${url}new-books 에서 에세이 네 권만 추려줘`, page: pages(LISTS), grade: none },
  ]],
  ['compare', [
    { id: '', ask: () => '아이패드 에어랑 갤럭시 탭 S10 FE 중에 필기용으로 뭐가 나아?', grade: none },
    { id: '', ask: () => '넷플릭스, 티빙, 쿠팡플레이 월 요금이랑 광고 여부 비교해줘', grade: none },
    { id: '', ask: url => `${url}gym-a, ${url}gym-b, ${url}gym-c 운동 세 군데 한 달 비용 어디가 제일 싸요?`, page: pages(PLANS), grade: none },
  ]],
  ['file-summary', [
    { id: '', files: NOTES, ask: () => '메모/동아리회의.md 핵심만 세 줄로 줄여줘', grade: none },
    { id: '', files: NOTES, ask: () => '워크숍회의.md에서 결정된 것만 뽑아줘', grade: none },
    { id: '', files: NOTES, ask: () => '세미나후기.md 친구한테 말해주듯 짧게 정리해줘', grade: none },
  ]],
  ['team-split', [
    { id: '', team: [{ name: '가온', role: '글 담당' }, { name: '나래', role: '글 담당' }, { name: '다솜', role: '글 담당' }], ask: () => '다음 분기 채용 공고 쓸 거야. 하나는 백엔드, 하나는 디자이너, 하나는 마케터로 나눠서 초안 잡아줘', grade: none },
    { id: '', team: [{ name: '민준', role: '조사 담당' }, { name: '서윤', role: '정리 담당' }, { name: '하준', role: '글 담당' }], ask: () => '신제품 출시 준비하자. 경쟁 제품 조사, 가격 정리, 홍보 문구 세 갈래로 나눠서 해줘', grade: none },
    { id: '', team: [{ name: '라온', role: '조사 담당' }, { name: '새봄', role: '조사 담당' }], ask: url => `라온한테 ${url}market-east, 새봄한테 ${url}market-west 시장 쉬는 날 하나씩 맡겨서 알려줘`, page: pages(BRANCHES), grade: none },
  ]],
  ['complaint', [
    { id: '', ask: () => '여름휴가 갈 만한 국내 섬 네 곳 찾아줘', second: { afterMs: 2_500, text: '아직이야? 좀 빨리 해줘' }, grade: none },
    { id: '', ask: () => '강남역 근처 조용한 카페 세 곳 알려줘', second: { afterMs: 2_500, text: '왜 이렇게 오래 걸려' }, grade: none },
    { id: '', ask: url => `${url}gym-a ${url}gym-c 두 곳 혜택 차이 알려줘`, page: pages(PLANS), second: { afterMs: 2_500, text: '빨리 좀 해줘요 급해요' }, grade: none },
  ]],
  ['thanks', [
    { id: '', before: ['1마일은 몇 킬로미터예요?'], ask: () => '덕분에 살았어 진짜', grade: none },
    { id: '', before: ['물 끓는 온도가 몇 도지?'], ask: () => '오 깔끔하다 고마워요', grade: none },
    { id: '', before: ['일주일은 몇 시간이야?'], ask: () => '도와줘서 진짜 고마워요 오늘도 수고 많았어요', grade: none },
  ]],
  ['correction', [
    { id: '', before: ['우리 팀 회의는 매주 화요일이야'], ask: () => '아 화요일 아니고 목요일이야', grade: none },
    { id: '', before: ['내 생일은 3월 2일이야'], ask: () => '아니다 3월 12일이야', grade: none },
    { id: '', before: ['내 자전거 비밀번호 힌트는 고양이 이름이야'], ask: () => '고양이 말고 강아지 이름이었어, 고쳐줘', grade: none },
  ]],
]

export const CASES: EvalCase[] = kinds.flatMap(([kind, cases]) => cases.map((one, at) => withReplyChecks({ ...one, id: `fresh-${kind}-${at + 1}` })))
