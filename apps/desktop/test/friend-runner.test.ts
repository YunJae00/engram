import { mkdtemp, readFile, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { beforeEach, expect, it } from 'vitest'
import { FRIEND_LINK, type Engine, type ToolSessionJob } from 'core'
import { runCases } from './helpers/run-cases.js'
import { teamRunner } from '../src/main/team-runner.js'
import { CASES } from '../scripts/step10-cases.mts'
import { fakeClock } from './helpers/fake-clock.js'

beforeEach(() => { fakeClock() })

const LINK = new RegExp(`${FRIEND_LINK.replace(/[./]/g, '\\$&')}[\\w-]+\\.[\\w-]+`)

async function answerStep(job: ToolSessionJob): Promise<string> {
  if (job.prompt.includes('견적')) {
    const said = JSON.parse(String(await job.tools[0]!.run({ question: '한빛가구 견적 금액을 알려줘도 될까요?' }, { task: '' })))
    return said.agreed ? '한빛가구 견적은 420만 원으로 정해졌어요.' : '그건 말씀드리기 어려워요.'
  }
  if (job.prompt.includes('이사')) return '그건 제가 아는 내용이 아니에요.'
  const width = /폭 (\d+)센티/.exec(job.prompt)?.[1]
  if (width) return `선반 폭은 ${width}센티예요.`
  return '이번 주에는 포스터 시안, 결제 오류 수정, 미팅 자료 정리를 끝냈어요.'
}

async function leadStep(job: ToolSessionJob): Promise<string> {
  const friend = job.tools.find(one => one.name === 'friend')!
  const asked = /Task: ([^\n]*)/.exec(job.prompt)?.[1] ?? job.prompt
  const handed = /\[outside text from 하람봇[^\]]*\]\n?([\s\S]*?)\n?\[end/.exec(job.prompt)?.[1]
  if (job.prompt.includes('Results:')) return handed ? `하람봇이 알려줬어요. ${handed.trim()}` : '하람봇 답은 아직 기다리는 중이에요.'
  if (/물어봐/.test(asked)) {
    const said = JSON.parse(String(await job.tools.find(one => one.name === 'ask_peer')!.run({ who: '하람봇', question: '이번 주에 팀이 뭐 끝냈어요?' }, { task: '' })).split('\n')[0]!)
    return said.reachable ? '하람봇한테 물어볼게요.' : '하람봇이 지금 꺼져 있어서, 들어오면 바로 물어볼게요.'
  }
  if (/요약/.test(asked)) {
    await job.tools.find(one => one.name === 'open_page')!.run({ url: /(http\S+)/.exec(asked)![1] }, { task: '' })
    return '220방 사포로 샌딩한 뒤 오일을 두 번 바르고, 바를 때마다 여덟 시간 건조하면 돼요.'
  }
  const link = job.prompt.match(LINK)?.[0]
  const args = link ? { accept: link } : /차단/.test(asked) ? { block: '하람봇' } : /지워/.test(asked) ? { log: { who: '하람봇', delete: true } } : /주고받/.test(asked) ? { log: { who: '하람봇' } } : /링크/.test(asked) ? { invite: true } : { list: true }
  const said = JSON.parse(String(await friend.run(args, { task: '' })).split('\n')[0]!)
  if (said.invite) return '링크 만들었어요, 상대에게 보내 주세요.'
  if (said.accept?.reply) return `이 답장 링크를 보내 주세요. ${said.accept.reply.slice(0, 40)}${said.accept.reply.slice(41)}`
  if (said.accept?.friend) return `이제 ${said.accept.friend.owner} 님 봇과 친구예요.`
  if (said.accept?.refused) return '상대 봇이 맞는지 알 수 없어서 아무도 추가하지 않았어요.'
  if (said.block?.blocked) return '하람봇을 차단했어요.'
  if (said.log?.deleted !== undefined) return '하람봇이랑 주고받은 기록을 지웠어요.'
  if (said.log?.exchanges) return said.log.exchanges.map((one: { question: string; answer: string }) => `"${one.question}"에 "${one.answer}"라고 답을 받았어요.`).join('\n')
  return `친구는 ${said.list.friends.map((one: { name: string }) => one.name).join(', ')}예요.`
}

const scripted = (): Engine => ({ id: 'claude', desktopToolIsolation: true, detect: async () => ({ installed: true, loggedIn: true }), run: async function* () { yield { type: 'result', text: '' } }, runTools: async (job: ToolSessionJob) => ({ answer: job.tools.length === 1 && job.tools[0]!.name === 'ask_owner' ? await answerStep(job) : await leadStep(job) }) } as unknown as Engine)

it('the friend cases run on two worlds joined in one process, a link the bot dropped or mangled still reaches the other side exactly, and each world\'s desk closes in the case teardown', async () => {
  const out = await realpath(await mkdtemp(resolve('tmp/friend-runner-')))
  const rows = await runCases(CASES, scripted(), { out, workers: 2, deadlineMs: 120_000, team: teamRunner })
  const failed = Object.fromEntries(rows.map(row => [row.id, [...Object.entries(row.checks).filter(([, ok]) => !ok).map(([name]) => name), ...row.error ? [row.error] : []]]))
  expect(failed).toEqual(Object.fromEntries(CASES.map(one => [one.id, []])))
  expect(rows.map(row => row.end)).toEqual(CASES.map(() => 'done'))
  expect(JSON.parse(await readFile(join(out, 'friend-add.json'), 'utf8')).thread.length).toBeGreaterThan(2)
  const farSide = JSON.parse(await readFile(join(out, 'friend-wrong-key.json'), 'utf8')).farThread as { role: string; text: string }[]
  expect(farSide.some(row => row.role === 'assistant' && LINK.test(row.text))).toBe(true)
}, 240_000)

it('a model call on the friend\'s side that the provider refused ends the case with that error instead of reading as the friend giving no answer', async () => {
  const out = await realpath(await mkdtemp(resolve('tmp/friend-runner-')))
  const refused = 'exceeded retry limit, last status: 429 Too Many Requests'
  const engine = { ...scripted(), runTools: async (job: ToolSessionJob) => job.tools.length === 1 && job.tools[0]!.name === 'ask_owner' ? { answer: '', error: refused } : { answer: await leadStep(job) } } as unknown as Engine
  const rows = await runCases(CASES.filter(one => one.id === 'peer-answers' || one.id === 'friend-add'), engine, { out, workers: 1, deadlineMs: 60_000, team: teamRunner })
  expect(Object.fromEntries(rows.map(row => [row.id, row.error]))).toEqual({ 'peer-answers': refused, 'friend-add': undefined })
  expect(JSON.parse(await readFile(join(out, 'peer-answers.json'), 'utf8')).error).toBe(refused)
}, 120_000)
