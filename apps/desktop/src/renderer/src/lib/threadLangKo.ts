import type { StringKey } from '../i18n.js'
import { particle } from './koParticle.js'

const fileName = (arg: string): string => {
  if (arg.trim() === 'saved file') return 'a saved file'
  return arg.trim().split(/[\\/]/).pop() || 'a file'
}

export const KO: Partial<Record<StringKey, string>> = {
  'bots.thinking': '생각하는 중',
  'bots.working': '일하는 중',
  'bots.typing': '{name}{name:이/가} 입력하고 있어요',
  'bots.typingNow': '입력 중',
  'bots.atWork': '작업 중',
  'bots.andOthers': '{name} 외 {n}명',
  'bubble.unfold': '전체 보기',
  'bots.stepFindProcedure': '전에 배운 방법이 있는지 보는 중',
  'bots.stepSearchMemory': '전에 나눈 얘기 살펴보는 중',
  'bots.stepReadNote': '메모 읽는 중',
  'bots.stepSearchWeb': '“{arg}” 검색하는 중',
  'bots.stepSearch': '검색하는 중',
  'bots.stepOpenPage': '페이지 여는 중',
  'bots.stepReadPage': '연 페이지 읽는 중',
  'bots.stepOpenNamedPage': '“{arg}” 여는 중',
  'bots.stepReadNamedPage': '“{arg}” 읽는 중',
  'bots.stepWriteDown': '적어 두는 중',
  'bots.stepAsk': '여쭤볼 게 생겼어요',
  'bots.stepRun': '저장된 방법대로 하는 중',
  'bots.stepPress': '“{arg}” 누르는 중',
  'bots.stepType': '“{arg}”에 입력하는 중',
  'bots.stepChoose': '“{arg}”에서 고르는 중',
  'bots.stepScroll': '페이지 넘겨 보는 중',
  'bots.stepHover': '“{arg}” 위에 올려 보는 중',
  'bots.stepKey': '{arg} 키 누르는 중',
  'bots.stepPressPoint': '화면에서 보이는 곳을 누르는 중',
  'bots.stepReveal': '접힌 부분 펼쳐 보는 중',
  'bots.stepLook': '화면 보는 중',
  'bots.stepAside': '잠시 비켜 있을게요 — 지금은 직접 쓰세요',
  'bots.stepResume': '페이지를 다시 읽고 이어갈게요',
  'bubble.stopped': '멈췄어요.',
  'card.needsOk': '진행하기 전에',
  'card.press': '“{words}” 눌러도 될까요?',
  'card.pressHint': '제출하기 전에 지금 페이지에서 한 번 더 확인해요.',
  'card.answerNeeded': '답이 필요해요',
  'card.paused': '작업이 멈췄어요',
  'outage.body': '잠깐 연결이 끊겨서 답을 못 받았어요. 조금 뒤에 같은 말을 한 번 더 보내 주세요.',
  'error.stopped': '문제가 생겨서 이번 건 끝내지 못했어요. 한 번 더 말씀해 주시면 다시 해볼게요.',
  'card.replyBelow': '아래 입력창에 답해 주시면 이어서 할게요.',
  'card.post': '이대로 올릴까요?',
  'card.signIn': '로그인이 필요해요',
  'card.check': '직접 확인이 필요해요',
  'card.routine': '루틴 실행 중',
  'press.go': '눌러 주세요',
  'press.mine': '제가 할게요',
  'press.always': '{host}에서는 항상 허용',
  'routines.submitApprove': '올리기',
  'routines.submitCancel': '아직요',
  'routines.submitAlways': '{host}에서는 항상',
  'routines.wallLogin': '열린 페이지에서 로그인한 뒤 계속을 눌러 주세요.',
  'routines.wallCaptcha': '열린 페이지에서 확인을 마친 뒤 계속을 눌러 주세요.',
  'routines.wallDone': '했어요, 계속',
  'routines.wallStop': '그만하기',
  'routines.running': '실행 중…',
  'routines.run': '실행',
  'schedule.days': '{days} {time}',
}

const quotedObject = (words: string): string => `“${words}”${particle(words, '을', '를')}`
export const KO_WORDS = { attachment: { copy: (name: string) => `${name} 복사`, copied: '복사했어요', remove: (name: string) => `${name} 빼기`, copyFailed: '전체를 복사하지 못했어요. 다시 눌러 주세요. 저장된 파일은 그대로예요.', read: '눌러서 읽기', limited: '앞부분 6만 자만 보여 드려요. 저장된 파일은 그대로예요.', loading: '불러오는 중…', loadingLabel: '첨부 파일 불러오는 중', unavailable: '미리 볼 수 없어요', video: '이 영상 형식은 여기서 재생할 수 없어요.', list: '첨부한 파일', pasted: '붙여 넣은 글' }, workPreview: { showApp: '앱 보기', runningHidden: '뒤에서 실행 중', live: '실시간', reconnecting: '다시 연결 중…', title: "작업 화면", show: "화면 보기", hide: "닫기", choose: "화면 선택", whose: "누구 화면", browser: "브라우저", noSite: "열린 웹사이트가 없어요", openBeside: "크게 보기", description: "봇이 보고 있는 화면이에요. 실제 앱과 페이지는 따로 열려 있어요", snapshotAge: (n: number) => n >= 60 ? `${Math.floor(n / 60)}분 전` : n >= 5 ? `${n}초 전` : '방금', unavailable: "미리보기 없음", noSnapshot: "이번 작업의 화면 없음", screenPermission: "화면 기록 권한이 필요해요. 목록에 Openus가 있으면 −로 지우고 +로 다시 추가해 주세요.", captureUnsafe: "안전하게 캡처할 수 없음", officeActivity: "창 없이 Office에서 읽는 중", firstFrame: "연결 중…" }, controlTitle: '컴퓨터 제어를 허용할까요?', runOutside: '제 작업 폴더 밖에서 해야 하는 일이에요. 실행해도 될까요?', runCommand: '이 명령을 실행할까요?', allowCommands: '이 봇이 명령을 실행해도 될까요?', commandsSandboxed: '파일을 읽을 수 있어요. 고치는 건 작업 폴더 안에서만 하고 인터넷은 쓰지 않아요.', commandsOpen: '이 컴퓨터에서 열 수 있는 파일을 모두 읽거나 바꿀 수 있고 인터넷도 써요. 보호 장치 없이 실행돼요.', thisApp: '이 앱', appGate: (app: string, control: string, sending?: string) => `${app}에서 ${control === 'Send' ? '보내기(Enter)를' : quotedObject(control === 'Unnamed control' ? '이름 없는 버튼' : control)} 진행할까요?${sending ? ` 보낼 내용: “${sending}”` : ' 내용이 전송되거나 바뀔 수 있어요.'}`, controlHint: '이번 차례에 마우스와 키보드를 사용해요. Esc나 멈추기로 끝낼 수 있어요. 승인 뒤에도 클릭하거나 키를 누르면 제어가 멈춰요. 마우스 이동은 괜찮아요.', approveTask: '이 작업 동안 허용', foregroundTaken: (app: string) => `${app}${particle(app, '이', '가')} 창을 앞으로 가져왔어요 · 계속 진행 중`, computerAccessChecking: '컴퓨터 접근 권한을 확인하고 있어요…', computerAccessUnavailable: '컴퓨터에 접근할 수 없어요', computerAccessFallback: '지금은 앱을 다룰 수 없어요. 웹에서 하는 일은 계속할 수 있어요.', tryAgain: '다시 시도', unverifiedAction: '마지막 앱 또는 파일 작업의 결과를 확인하지 못했어요.', unfinishedWork: '아직 마치지 못한 부분이 있어요. 어떻게 이어갈지 알려주세요.', officeUnread: '파일을 쓴 뒤에 다시 읽어 확인하지 못했어요. 사용하기 전에 파일을 열어 확인해 주세요.', evidenceUnconfirmed: '요청하신 캡처·페이지 확인·업로드 중 확인하지 못한 것이 있어요.', checksRemain: '결과는 나왔지만 일부를 확인하지 못했어요. 어떻게 이어갈지 알려주세요.', declinedStop: '진행하지 않기로 하셔서 여기서 멈췄어요. 어떻게 이어갈지 알려주세요.', checkMissing: '결과 확인을 끝내지 못했어요. 어떻게 이어갈지 알려주세요.', turnLimit: '이번 작업의 처리 한도에 도달해 멈췄어요.', noAnswer: '답을 받지 못하고 끝났어요.', readsUnfinished: '몇 군데는 끝까지 읽지 못했어요.', partialResult: '확인하지 못한 항목이 있어요.', resultsSoFar: '현재까지 확인한 내용:', budgetStop: '이번 작업의 처리 한도에 도달해 멈췄어요. 진행 내용은 저장되어 있어요. 아래 결과를 확인한 뒤 이어서 요청해 주세요.', stopped: '작업이 멈췄어요', computerControls: '컴퓨터 제어', closeComputer: '컴퓨터 제어 닫기', checkStatus: { pass: '확인됨', fail: '실패', unknown: '확인 안 됨', not_applicable: '해당 없음' }, checkSummary: (pending: number, total: number) => pending ? `${total}개 중 ${pending}개 확인 안 됨` : `${total}개 모두 확인됨`, sourceGrounding: '주장의 출처 근거', sources: '읽은 자료', done: (count: number) => `작업 기록 · ${count}단계`, total: (seconds: number) => `${seconds}초`, scheduled: '예약해 둔 요청', kept: (count: number) => `예약 ${count}개`, today: '오늘', resend: '다시 보내기' } as const

const name = (arg: string): string => { const file = fileName(arg); return file === 'a saved file' ? '저장된 파일' : file === 'a file' ? '파일' : file }
export const WORK_KO: Record<string, string | ((arg: string) => string)> = {
  ppt_build: 'PowerPoint로 발표 자료 만드는 중', ppt_read: '발표 자료 확인하는 중', ppt_edit: '열린 발표 자료 고치는 중',
  word_write: 'Word로 문서 만드는 중', word_read: '문서 확인하는 중', word_edit: '열린 문서 고치는 중',
  excel_write: 'Excel 통합 문서 고치는 중', excel_read: '통합 문서 확인하는 중', excel_workbooks: '통합 문서 찾는 중',
  outlook_mail: '메일 살펴보는 중', outlook_read: '메일 읽는 중', outlook_draft: '메일 초안 쓰는 중', outlook_calendar: '일정 확인하는 중', schedule: '예약 정리하는 중',
  Read: arg => `${name(arg)} 읽는 중`, NotebookRead: arg => `${name(arg)} 읽는 중`,
  Glob: '파일 찾는 중', Grep: '파일 내용 살펴보는 중', LS: '폴더 살펴보는 중',
  Write: arg => `${name(arg)} 쓰는 중`, Edit: arg => `${name(arg)} 고치는 중`, MultiEdit: arg => `${name(arg)} 고치는 중`, NotebookEdit: arg => `${name(arg)} 고치는 중`,
  Bash: '필요한 작업 하는 중', PowerShell: '필요한 작업 하는 중', Shell: '필요한 작업 하는 중',
  file_read: arg => `${name(arg)} 읽는 중`, file_read_workbook: arg => `${name(arg)} 읽는 중`, file_read_package: arg => `${name(arg)} 읽는 중`,
  render_file: 'PDF/이미지 만드는 중', file_create_copy: arg => `${name(arg)} 저장하는 중`, file_create_workbook: arg => `${name(arg)} 저장하는 중`, file_edit_package: arg => `${name(arg)} 고치는 중`,
  find_files: arg => `“${arg}” 파일 찾는 중`, file_move: '파일 옮기는 중', delete_file: '파일 지워도 되는지 여쭤보는 중', open_skill: '배운 방법 읽는 중',
  outage: '응답이 없어서 잠시 뒤 다시 보내요',
  task_plan: '할 일 순서 정하는 중', report_result_check: '확인 결과 정리하는 중', collect_results: '모은 내용을 확인하는 중',
  artifact_read: arg => `${name(arg)} 읽는 중`,
  search_chats: '전에 나눈 얘기 살펴보는 중', keep_in_mind: '적어 두는 중', keep_how_to: '방법 적어 두는 중', desk_activity: '오늘 한 일 살펴보는 중', notifications: '알림 확인하는 중',
  staff: '팀 정리하는 중', new_bot: '팀 정리하는 중', assign: '일 나눠 맡기는 중', hire_members: '일 나눠 맡기는 중', review_member: '가져온 내용 살펴보는 중', team_status: '다들 뭐 하는지 보는 중', company_status: '다들 뭐 하는지 보는 중',
  standing_approvals: '허용해 둔 곳 확인하는 중', list_windows: '열린 창 살펴보는 중', list_apps: '앱 살펴보는 중', look_desktop: '화면 보는 중', read_desktop: '화면 읽는 중', desktop_action: '앱 다루는 중', desktop_sequence: '앱 다루는 중',
  read_live_document: '열린 문서 읽는 중', edit_live_document: '열린 문서 고치는 중', compose_live_document: '열린 문서 쓰는 중', verify: '결과 확인하는 중', capture_evidence: '화면 남기는 중', wait_for: '기다리는 중', upload_file: '파일 올리는 중',
  desk_open: arg => `${arg} 여는 중`, desk_set: arg => `${arg}에서 입력하는 중`, desk_press: arg => `${arg}에서 누르는 중`, desk_key: arg => `${arg}에서 키 누르는 중`, desk_scroll: arg => `${arg}에서 화면 넘기는 중`, desk_find: arg => `${arg} 읽는 중`, desk_wait: arg => `${arg} 읽는 중`,
  app_read: '앱 화면 읽는 중', app_text: '앱의 글 읽는 중', app_set: '앱에 입력하는 중', app_press: '앱에서 누르는 중', open_app: '앱 여는 중', page_steps: '페이지에서 누르고 입력하는 중', read_pages: '페이지 몇 개 읽는 중',
  ask_teammate: '팀에 물어보는 중', ask_peer: '친구 봇에게 물어보는 중', ask_owner: '확인받는 중', hand_back: '찾은 내용 넘기는 중', build: '파일 만들 준비하는 중', connect: '연결하는 중', use_connector: '연결된 앱 쓰는 중', find_skills: '배운 방법 찾는 중', friend: '친구 정리하는 중', page_each: '페이지 여러 개 살펴보는 중', permission_state: '권한 확인하는 중', preferences: '설정 정리하는 중', read_attachment: '보내 주신 파일 읽는 중', room: '방 정리하는 중', steer: '하던 일 바꾸는 중', stop: '멈추는 중', system_volume: '소리 조절하는 중', team: '팀 정리하는 중', teammate_settings: '팀원 설정 바꾸는 중', work_calculate: '계산하는 중',
}
export const GROUP_KO: Record<string, string> = {
  'Browsing the web': '웹 살펴보기', 'Working with an app': '앱 다루기', 'Using the computer': '컴퓨터 사용', 'Checking your mail': '메일 확인', 'Checking your calendar': '일정 확인', 'Working with documents': '문서 작업',
  'Using your memory': '전에 한 얘기 살펴보기', 'Planning the work': '순서 정하기', 'Running commands': '필요한 작업', 'Checking the result': '결과 확인', 'Working with files': '파일 작업',
}
