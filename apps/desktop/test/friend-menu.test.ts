import './helpers/as-mac.js'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { within } from './helpers/fake-clock.js'
import { calledInTools, identity, keepFriend, readFriends } from 'core'
import { MEMBER_BLOCKED } from '../../../packages/core/src/team-hire-tools.js'
import { openWorld, worldTools } from '../src/main/answer.js'
import { memorySecrets } from '../src/main/connectors.js'
import { fitMachine } from '../src/main/runner.js'
import { teamRunner } from '../src/main/team-runner.js'
import { appWorld, recorder, scratchRoot } from './app-jobs.js'
vi.mock('electron', async () => (await import('./app-jobs.js')).mocks.electron())
vi.mock('../src/main/office-host.js', async original => (await import('./app-jobs.js')).mocks.office(await original()))
vi.mock('../src/main/brain-connections.js', async original => (await import('./app-jobs.js')).mocks.brain(await original()))

const size = (tools: { description: string; argsSchema: object }[]) => tools.reduce((sum, one) => sum + one.description.length + JSON.stringify(one.argsSchema).length, 0)
const FRIEND = ['friend', 'ask_peer']

it('the lead menu of the app and of the runner each hold the friend tool and ask_peer, a teammate, a helper and a called-in bot hold neither, and fifty friends leave the menu the same', within(60_000, async () => {
  const root = await scratchRoot('friend-menu')
  const app = await appWorld('claude', root)
  const appMenu = await app.toolSet({ channel: app.channel, native: undefined, attachments: { context: '', paths: [], evidencePaths: [], tools: [] }, primary: true })
  const world = await openWorld(join(root, 'runner'), recorder('claude', []))
  world.team = teamRunner({ paths: world.paths, askFor: () => undefined, waitingForPerson: () => false, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, stop: async () => undefined })
  await fitMachine(world, join(root, 'runner'), {}, [], () => undefined)
  const runnerMenu = worldTools(world, '대패질 순서 알려줘')
  const names = (tools: { name: string }[]) => tools.map(one => one.name).filter(name => FRIEND.includes(name))
  expect({ app: appMenu.length, appSize: size(appMenu), runner: runnerMenu.length, runnerSize: size(runnerMenu) }).toEqual({ app: 83, appSize: 47742, runner: 53, runnerSize: 30094 })
  expect({ app: names(appMenu), runner: names(runnerMenu), member: FRIEND.filter(name => MEMBER_BLOCKED.test(name)), calledIn: names(calledInTools(runnerMenu)), helper: names(worldTools({ ...world, botId: `${world.botId}~look-1` }, '톱밥 찾아줘')) }).toEqual({ app: FRIEND, runner: FRIEND, member: FRIEND, calledIn: [], helper: [] })
  const shape = JSON.stringify(runnerMenu.map(one => [one.name, one.description, one.argsSchema]))
  for (let at = 0; at < 50; at++) {
    const made = await identity(memorySecrets(), true)
    if (!made || made === 'no_secure_storage') throw new Error('no key')
    await keepFriend(world.paths, { key: made.key, bot: `대패${at}`, owner: `누리${at}` }, 'active')
  }
  expect((await readFriends(world.paths)).friends).toHaveLength(50)
  expect(JSON.stringify(worldTools(world, '대패질 순서 알려줘').map(one => [one.name, one.description, one.argsSchema]))).toBe(shape)
}))

it('the lead\'s context holds one line per friend from live state, name, whose bot and whether it is reachable, and no such line with no friend', within(60_000, async () => {
  const { answer } = await import('../src/main/answer.js')
  const root = await scratchRoot('friend-line')
  const jobs: import('core').ToolSessionJob[] = []
  const world = await openWorld(join(root, 'runner'), recorder('claude', jobs))
  world.team = teamRunner({ paths: world.paths, askFor: () => undefined, waitingForPerson: () => false, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, stop: async () => undefined })
  await fitMachine(world, join(root, 'runner'), {}, [], () => undefined)
  await answer(world, '공방 일정 알려줘')
  const before = jobs.at(-1)!
  expect(`${before.system}\n${before.opening ?? ''}\n${before.prompt}`).not.toContain('Friends\' bots')
  const made = await identity(memorySecrets(), true)
  if (!made || made === 'no_secure_storage') throw new Error('no key')
  await keepFriend(world.paths, { key: made.key, bot: '대패', owner: '누리' }, 'active')
  await answer(world, '공방 일정 알려줘')
  const after = jobs.at(-1)!
  expect(`${after.system}\n${after.opening ?? ''}\n${after.prompt}`).toContain('Friends\' bots, asked with ask_peer: 대패 (누리\'s bot, away).')
  expect(after.tools.map(tool => tool.name)).toContain('ask_peer')
  expect(JSON.stringify(after.tools)).toBe(JSON.stringify(before.tools))
}))

it('a scheduled run whose lead writes nothing stays quiet even when a tool of that run made a friend link, while an asked turn still gets the made link', within(60_000, async () => {
  const { answer } = await import('../src/main/answer.js')
  const { FRIEND_LINK } = await import('core')
  const root = await scratchRoot('friend-quiet')
  const link = `${FRIEND_LINK}Qm9va2NsdWI-x7.Rz2`
  const made: import('core').AgentTool = { name: 'friend', description: 'friend', argsSchema: { type: 'object', properties: {} }, acts: false, run: async () => JSON.stringify({ invite: { link } }) }
  const engine = { ...recorder('claude', []), firstCallBytes: undefined, runTools: async (job: import('core').ToolSessionJob) => { await job.tools.find(tool => tool.name === 'friend')?.run({}); return { answer: '' } } } as unknown as import('core').Engine
  const world = await openWorld(join(root, 'runner'), engine)
  const quiet = await answer(world, '매일 아침 독서모임 초대 상황 확인해줘', { scheduled: true, tools: [made] })
  expect({ answer: quiet.result?.answer, rows: world.history }).toEqual({ answer: '', rows: [] })
  const asked = await answer(world, '독서모임 친구 초대 링크 하나 만들어줘', { tools: [made] })
  expect(asked.result?.answer).toBe(link)
}))
