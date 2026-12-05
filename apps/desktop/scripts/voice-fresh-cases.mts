import type { EvalCase } from '../src/main/runner.js'
import { withReplyChecks } from './reply-checks.mts'

const none = () => ({})

const NOTES: Record<string, string> = {
  '메모/동아리회의.md': '# 사진 동아리 회의\n\n- 12월 출사는 20일 토요일 선유도공원\n- 회비 인상은 보류, 1월에 다시 논의\n- 연말 전시는 지하 갤러리 대관 확정\n- 장비 담당은 태오, 전시 담당은 유진\n',
  '워크숍회의.md': '# 하반기 워크숍 준비 회의\n\n- 장소는 가평 연수원으로 결정\n- 날짜는 11월 둘째 주 금요일로 확정\n- 버스 대절 여부는 인원 확인 후 다시 논의\n- 저녁 메뉴 후보: 바비큐, 한정식\n- 예산은 1인 15만 원으로 결정\n',
  '세미나후기.md': '# 데이터 시각화 세미나 후기\n\n색은 세 가지 이하로 쓰라는 조언이 가장 와닿았다. 막대그래프는 0부터 시작해야 한다는 점도 다시 확인했다. 질의응답에서는 대시보드에 숫자를 너무 많이 넣지 말라는 말이 나왔다.\n',
}

const kinds: [string, EvalCase[]][] = [
  ['lookup', [
    { id: '', ask: () => '오늘 서울 미세먼지 어때?', grade: none },
    { id: '', ask: () => '지금 비트코인 원화 가격 얼마야?', grade: none },
    { id: '', ask: () => '오늘 서울 해 지는 시간 몇 시야?', grade: none },
  ]],
  ['counted', [
    { id: '', ask: () => '이번 달에 나온 국내 전기차 신차 다섯 개만 알려줘', grade: none },
    { id: '', ask: () => '올해 개봉한 한국 영화 중에 관객 많이 든 거 네 편 알려줘', grade: none },
    { id: '', ask: () => '이번 주말 서울에서 열리는 전시 세 개 알려줘', grade: none },
  ]],
  ['compare', [
    { id: '', ask: () => '아이패드 에어랑 갤럭시 탭 S10 FE 중에 필기용으로 뭐가 나아?', grade: none },
    { id: '', ask: () => '넷플릭스, 티빙, 쿠팡플레이 월 요금이랑 광고 여부 비교해줘', grade: none },
    { id: '', ask: () => '아이폰 16이랑 갤럭시 S25 카메라랑 무게 비교해줘', grade: none },
  ]],
  ['file-summary', [
    { id: '', files: NOTES, ask: () => '메모/동아리회의.md 핵심만 세 줄로 줄여줘', grade: none },
    { id: '', files: NOTES, ask: () => '워크숍회의.md에서 결정된 것만 뽑아줘', grade: none },
    { id: '', files: NOTES, ask: () => '세미나후기.md 처음 보는 사람도 알게 다섯 줄로 요약해줘', grade: none },
  ]],
  ['team-split', [
    { id: '', team: [{ name: '가온', role: '글 담당' }, { name: '나래', role: '글 담당' }, { name: '다솜', role: '글 담당' }], ask: () => '다음 분기 채용 공고 쓸 거야. 하나는 백엔드, 하나는 디자이너, 하나는 마케터로 나눠서 초안 잡아줘', grade: none },
    { id: '', team: [{ name: '민준', role: '조사 담당' }, { name: '서윤', role: '정리 담당' }, { name: '하준', role: '글 담당' }], ask: () => '신제품 출시 준비하자. 경쟁 제품 조사, 가격 정리, 홍보 문구 세 갈래로 나눠서 해줘', grade: none },
    { id: '', team: [{ name: '라온', role: '글 담당' }, { name: '새봄', role: '글 담당' }, { name: '보람', role: '글 담당' }], ask: () => '사내 뉴스레터 만들자. 이번 달 소식, 신규 입사자 소개, 다음 달 일정 나눠서 써줘', grade: none },
  ]],
  ['complaint', [
    { id: '', ask: () => '여름휴가 갈 만한 국내 섬 네 곳 찾아줘', second: { afterMs: 2_500, text: '아직이야? 좀 빨리 해줘' }, grade: none },
    { id: '', ask: () => '강남역 근처 조용한 카페 세 곳 알려줘', second: { afterMs: 2_500, text: '왜 이렇게 오래 걸려' }, grade: none },
    { id: '', ask: () => '남해 쪽 바다 보이는 숙소 세 군데 알아봐줘', second: { afterMs: 2_500, text: '언제 끝나?' }, grade: none },
  ]],
  ['thanks', [
    { id: '', before: ['1마일은 몇 킬로미터예요?'], ask: () => '덕분에 살았어 진짜', grade: none },
    { id: '', before: ['물 끓는 온도가 몇 도지?'], ask: () => '오 깔끔하다 고마워요', grade: none },
    { id: '', before: ['일주일은 몇 시간이야?'], ask: () => '완벽해요 감사합니다', grade: none },
  ]],
  ['correction', [
    { id: '', before: ['우리 팀 회의는 매주 화요일이야'], ask: () => '아 화요일 아니고 목요일이야', grade: none },
    { id: '', before: ['내 생일은 3월 2일이야'], ask: () => '아니다 3월 12일이야', grade: none },
    { id: '', before: ['내 메일 주소 끝은 gmail이야'], ask: () => '아 gmail 말고 naver야', grade: none },
  ]],
]

export const CASES: EvalCase[] = kinds.flatMap(([kind, cases]) => cases.map((one, at) => withReplyChecks({ ...one, id: `fresh-${kind}-${at + 1}` })))
