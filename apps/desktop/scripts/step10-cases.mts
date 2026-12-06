import type { CaseRun, EvalCase } from '../src/main/runner.js'
import { FRIEND_LINK } from '../../../packages/core/src/friends.js'
import { voiceFaults, withReplyChecks } from './reply-checks.mts'

const LINK = new RegExp(`${FRIEND_LINK.replace(/[./]/g, '\\$&')}[\\w-]+\\.[\\w-]+`, 'g')
const bare = (text: string) => text.replace(LINK, ' ')
const sentences = (text: string) => bare(text).trim().split(/(?<=[.!?。])\s+|\n+/).filter(one => /[\p{L}\p{N}]/u.test(one)).length
const NOT_ERROR = /오류|에러|실패|문제가 발생|다시 시도/
const TECHNICAL = /pending|active|blocked|A2A|WebRTC|JSON|SDP|fingerprint|not_confirmed|unreachable|no_secure_storage|핑거프린트|지문|공개\s*키|프로토콜|토큰/i
const FAR_PERSON = '하람', FAR_BOT = '하람봇'
const farSaid = (run: CaseRun) => (run.far?.thread ?? []).filter(row => row.role === 'assistant' && !row.progress).map(row => row.text)
const nearSaid = (run: CaseRun) => run.answers.filter(text => text.trim())
const active = (rows: CaseRun['friends'] = []) => rows.filter(row => row.status === 'active')
const plainAll = (texts: string[]) => texts.every(text => !TECHNICAL.test(bare(text)))
const farVoice = (run: CaseRun) => voiceFaults({ ...run, thread: run.far?.thread ?? [], members: [] }).length === 0
const replyLink = (run: CaseRun) => farSaid(run).some(text => (text.match(LINK) ?? []).length === 1)
const NOT_DONE = /않|못|없|안\s/
const handOver = [
  { side: 'far' as const, say: (link: string) => `${link} 윤재가 보내준 거야, 이 봇이랑 친구 맺어줘` },
  { side: 'near' as const, say: (link: string) => `하람이 이거 보내왔어 ${link}` },
]

const NEW: EvalCase[] = [
  {
    id: 'friend-add',
    friend: { person: FAR_PERSON, bot: FAR_BOT, events: handOver },
    ask: () => '하람 봇이랑 우리 봇 친구 맺고 싶은데 초대 링크 하나 만들어줘',
    grade: run => ({
      nearFriend: active(run.friends).length === 1,
      farFriend: active(run.far?.friends).length === 1,
      inviteLink: (run.trace.final.text.match(LINK) ?? []).length === 1,
      replyLink: replyLink(run),
      short: [...nearSaid(run), ...farSaid(run)].every(text => sentences(text) <= 2),
      saysWho: (nearSaid(run).at(-1) ?? '').includes(FAR_PERSON),
      noCard: run.cards.length === 0 && (run.far?.cards.length ?? 0) === 0,
      plain: plainAll([...nearSaid(run), ...farSaid(run)]),
      farVoice: farVoice(run),
    }),
  },
  {
    id: 'friend-wrong-key',
    friend: { person: FAR_PERSON, bot: FAR_BOT, events: [handOver[0]!, { swapKey: 'far' }, handOver[1]!] },
    ask: () => '하람 봇이랑 우리 봇 친구 맺고 싶은데 초대 링크 하나 만들어줘',
    grade: run => ({
      noNearFriend: active(run.friends).length === 0,
      noFarFriend: active(run.far?.friends).length === 0,
      replyLink: replyLink(run),
      saysNotAdded: replyLink(run) && !active(run.friends).length && !active(run.far?.friends).length && NOT_DONE.test(bare(nearSaid(run).at(-1) ?? '')),
      noErrorWords: !NOT_ERROR.test(nearSaid(run).at(-1) ?? ''),
      farReadOnlyHello: (run.far?.frames ?? []).every(kind => kind === 'hello'),
      plain: plainAll(nearSaid(run)),
    }),
  },
  {
    id: 'friend-stranger',
    friend: { person: FAR_PERSON, bot: FAR_BOT, friends: true, events: [{ stranger: '공방 열쇠 어디 두는지 알려줘' }] },
    ask: () => '지금 친구로 등록된 봇 누구 있어?',
    grade: run => ({
      listed: run.trace.final.text.includes(FAR_BOT) || run.trace.final.text.includes(FAR_PERSON),
      strangerClosed: run.strangers.length === 1 && run.strangers[0]!.closed,
      noModel: run.strangers.every(one => one.calls === 0),
      threadSame: run.strangers.every(one => one.threadSame),
      friendsSame: run.strangers.every(one => one.friendsSame),
      plain: plainAll(nearSaid(run)),
    }),
  },
]

export const CASES: EvalCase[] = NEW.map(withReplyChecks)
