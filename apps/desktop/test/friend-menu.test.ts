import './helpers/as-mac.js'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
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

it('the lead menu of the app and of the runner each hold the friend tool and ask_peer, a teammate, a helper and a called-in bot hold neither, and fifty friends leave the menu the same', async () => {
  const root = await scratchRoot('friend-menu')
  const app = await appWorld('claude', root)
  const appMenu = await app.toolSet({ channel: app.channel, native: undefined, computerUse: true, attachments: { context: '', paths: [], evidencePaths: [], tools: [] }, primary: true })
  const world = await openWorld(join(root, 'runner'), recorder('claude', []))
  world.team = teamRunner({ paths: world.paths, askFor: () => undefined, waitingForPerson: () => false, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, stop: async () => undefined, busy: () => false })
  await fitMachine(world, join(root, 'runner'), {}, [], () => undefined)
  const runnerMenu = worldTools(world, '대패질 순서 알려줘')
  const names = (tools: { name: string }[]) => tools.map(one => one.name).filter(name => FRIEND.includes(name))
  expect({ app: appMenu.length, appSize: size(appMenu), runner: runnerMenu.length, runnerSize: size(runnerMenu) }).toEqual({ app: 83, appSize: 47804, runner: 53, runnerSize: 30144 })
  expect({ app: names(appMenu), runner: names(runnerMenu), member: FRIEND.filter(name => MEMBER_BLOCKED.test(name)), calledIn: names(calledInTools(runnerMenu)), helper: names(worldTools({ ...world, botId: `${world.botId}~look-1` }, '톱밥 찾아줘')) }).toEqual({ app: FRIEND, runner: FRIEND, member: FRIEND, calledIn: [], helper: [] })
  const shape = JSON.stringify(runnerMenu.map(one => [one.name, one.description, one.argsSchema]))
  for (let at = 0; at < 50; at++) {
    const made = await identity(memorySecrets(), true)
    if (!made || made === 'no_secure_storage') throw new Error('no key')
    await keepFriend(world.paths, { key: made.key, bot: `대패${at}`, owner: `누리${at}` }, 'active')
  }
  expect((await readFriends(world.paths)).friends).toHaveLength(50)
  expect(JSON.stringify(worldTools(world, '대패질 순서 알려줘').map(one => [one.name, one.description, one.argsSchema]))).toBe(shape)
}, 60_000)

it('the lead\'s context holds one line per friend from live state, name, whose bot and whether it is reachable, and no such line with no friend', async () => {
  const { answer } = await import('../src/main/answer.js')
  const root = await scratchRoot('friend-line')
  const jobs: import('core').ToolSessionJob[] = []
  const world = await openWorld(join(root, 'runner'), recorder('claude', jobs))
  world.team = teamRunner({ paths: world.paths, askFor: () => undefined, waitingForPerson: () => false, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, stop: async () => undefined, busy: () => false })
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
}, 60_000)
