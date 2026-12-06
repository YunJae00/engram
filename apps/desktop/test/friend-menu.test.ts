import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { calledInTools } from 'core'
import { MEMBER_BLOCKED } from '../../../packages/core/src/team-hire-tools.js'
import { openWorld, worldTools } from '../src/main/answer.js'
import { fitMachine } from '../src/main/runner.js'
import { teamRunner } from '../src/main/team-runner.js'
import { appWorld, recorder, scratchRoot } from './app-jobs.js'
vi.mock('electron', async () => (await import('./app-jobs.js')).mocks.electron())
vi.mock('../src/main/office-host.js', async original => (await import('./app-jobs.js')).mocks.office(await original()))
vi.mock('../src/main/brain-connections.js', async original => (await import('./app-jobs.js')).mocks.brain(await original()))

const size = (tools: { description: string; argsSchema: object }[]) => tools.reduce((sum, one) => sum + one.description.length + JSON.stringify(one.argsSchema).length, 0)
const FRIEND = ['friend']

it('measures the lead menu of the app and of the runner, and where the friend tool is', async () => {
  const root = await scratchRoot('friend-menu')
  const app = await appWorld('claude', root)
  const appMenu = await app.toolSet({ channel: app.channel, native: undefined, computerUse: true, attachments: { context: '', paths: [], evidencePaths: [], tools: [] }, primary: true })
  const world = await openWorld(join(root, 'runner'), recorder('claude', []))
  world.team = teamRunner({ paths: world.paths, askFor: () => undefined, waitingForPerson: () => false, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, stop: async () => undefined, busy: () => false })
  await fitMachine(world, join(root, 'runner'), {}, [], () => undefined)
  const runnerMenu = worldTools(world, '대패질 순서 알려줘')
  const names = (tools: { name: string }[]) => tools.map(one => one.name).filter(name => FRIEND.includes(name))
  expect({ app: appMenu.length, appSize: size(appMenu), runner: runnerMenu.length, runnerSize: size(runnerMenu) }).toEqual({ app: 82, appSize: 46394, runner: 52, runnerSize: 28732 })
  expect({ app: names(appMenu), runner: names(runnerMenu), member: FRIEND.filter(name => MEMBER_BLOCKED.test(name)), calledIn: names(calledInTools(runnerMenu)), helper: names(worldTools({ ...world, botId: `${world.botId}~look-1` }, '톱밥 찾아줘')) }).toEqual({ app: [], runner: [], member: [], calledIn: [], helper: [] })
}, 60_000)
