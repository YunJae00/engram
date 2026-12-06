import { mkdtemp, readFile, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { FRIEND_LINK, type Engine, type ToolSessionJob } from 'core'
import { runCases } from '../src/main/runner.js'
import { CASES } from '../scripts/step10-cases.mts'

const LINK = new RegExp(`${FRIEND_LINK.replace(/[./]/g, '\\$&')}[\\w-]+\\.[\\w-]+`)

const scripted = (): Engine => ({ id: 'claude', desktopToolIsolation: true, detect: async () => ({ installed: true, loggedIn: true }), run: async function* () { yield { type: 'result', text: '' } }, runTools: async (job: ToolSessionJob) => {
  const friend = job.tools.find(one => one.name === 'friend')!
  const link = job.prompt.match(LINK)?.[0]
  const said = JSON.parse(String(await friend.run(link ? { accept: link } : /링크/.test(job.prompt) ? { invite: true } : { list: true })).split('\n')[0]!)
  if (said.invite) return { answer: '링크 만들었어요, 상대에게 보내 주세요.' }
  if (said.accept?.reply) return { answer: `이 답장 링크를 보내 주세요. ${said.accept.reply.slice(0, 40)}${said.accept.reply.slice(41)}` }
  if (said.accept?.friend) return { answer: `이제 ${said.accept.friend.owner} 님 봇과 친구예요.` }
  if (said.accept?.refused) return { answer: '상대 봇이 맞는지 알 수 없어서 아무도 추가하지 않았어요.' }
  return { answer: `친구는 ${said.list.friends.map((one: { name: string }) => one.name).join(', ')}예요.` }
} } as unknown as Engine)

it('the three friend cases run on two worlds joined in one process, a link the bot dropped or mangled still reaches the other side exactly, and each world\'s desk closes in the case teardown', async () => {
  const out = await realpath(await mkdtemp(resolve('tmp/friend-runner-')))
  const rows = await runCases(CASES, scripted(), { out, workers: 1, deadlineMs: 60_000 })
  const failed = (id: string) => Object.entries(rows.find(row => row.id === id)!.checks).filter(([, ok]) => !ok).map(([name]) => name)
  expect(failed('friend-add')).toEqual([])
  expect(failed('friend-wrong-key')).toEqual([])
  expect(failed('friend-stranger')).toEqual([])
  expect(rows.map(row => row.end)).toEqual(['done', 'done', 'done'])
  expect(JSON.parse(await readFile(join(out, 'friend-add.json'), 'utf8')).thread.length).toBeGreaterThan(2)
  const farSide = JSON.parse(await readFile(join(out, 'friend-wrong-key.json'), 'utf8')).farThread as { role: string; text: string }[]
  expect(farSide.some(row => row.role === 'assistant' && LINK.test(row.text))).toBe(true)
}, 120_000)
