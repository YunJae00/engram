import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { pairedHub, pairedTransport } from 'core'
import { openWorld, worldTools, type World } from '../src/main/answer.js'
import { appCourier } from '../src/main/app-courier.js'
import { connectorAddressRule, connectorClient, memorySecrets } from '../src/main/connectors.js'
import { appDesk } from '../src/main/desk-port.js'
import { friendDesk } from '../src/main/friends.js'
import { appOffice } from '../src/main/office-port.js'
import { scriptedDesk, scriptedOffice } from '../src/main/scripted-desk.js'
import { teamRunner } from './peer-room.js'
import { appWorld, recorder, scratchRoot } from './app-jobs.js'
vi.mock('electron', async () => (await import('./app-jobs.js')).mocks.electron())
vi.mock('../src/main/office-host.js', async original => (await import('./app-jobs.js')).mocks.office(await original()))
const onLane = vi.hoisted(() => ({ now: [] as string[] }))
vi.mock('../src/main/agent-browser.js', async original => ({ ...(await original() as object), workOnLane: async (lane: string, work: () => Promise<unknown>) => { onLane.now.push(lane); try { return await work() } finally { onLane.now.splice(onLane.now.indexOf(lane), 1) } } }))
vi.mock('../src/main/brain-connections.js', async original => (await import('./app-jobs.js')).mocks.brain(await original()))

const shape = (tools: { name: string; description: string; argsSchema: object }[]) => tools.map(one => ({ name: one.name, description: one.description, schema: JSON.stringify(one.argsSchema) }))
const DESKTOP = ['app_read', 'app_set', 'app_press', 'app_text', 'list_apps', 'open_app', 'list_windows', 'read_desktop', 'look_desktop', 'desktop_action', 'desktop_sequence', 'system_volume']
const BROWSER_LANE = ['run_procedure', 'wait_for', 'verify', 'capture_evidence', 'upload_file', 'render_file']

async function runnerWorld(root: string, machine?: World['machine']): Promise<World> {
  const world = await openWorld(root, recorder('claude', []))
  world.team = teamRunner({ paths: world.paths, askFor: () => undefined, waitingForPerson: () => false, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, stop: async () => undefined })
  if (machine) world.machine = machine
  return world
}
const machineWith = async (root: string, desk: NonNullable<World['machine']>['desk'], office: NonNullable<World['machine']>['office']): Promise<NonNullable<World['machine']>> => {
  const home = ['documents', 'desktop', 'downloads'].map(name => join(root, 'home', name))
  await Promise.all(home.map(folder => mkdir(folder, { recursive: true })))
  return { desk, office, home, ask: async () => 'cancel', onCommand: () => undefined, connectors: { client: connectorClient({ secrets: memorySecrets(), openBrowser: async () => undefined }), allowed: connectorAddressRule() }, friends: friendDesk({ paths: { cache: join(root, 'cache') } as never, secrets: memorySecrets(), transport: allowed => pairedTransport(pairedHub(), '127.0.0.1', allowed), answer: { engine: async () => undefined, owner: async () => 'cancel' } }) }
}

it('with the same courier, desk and office the runner menu is the app menu, tool for tool, apart from the tools that need the app\'s own browser window', async () => {
  const root = await scratchRoot('one-menu')
  const app = await appWorld('claude', root)
  const appMenu = await app.toolSet({ channel: app.channel, native: undefined, attachments: { context: '', paths: [], evidencePaths: [], tools: [] }, primary: true })
  const world = await runnerWorld(join(root, 'runner'), await machineWith(join(root, 'runner'), appDesk, appOffice))
  world.courier = { ...appCourier({ askBeforePress: async () => 'approve', lane: 'x', onLook: () => undefined, onAside: () => undefined }), fetchPage: async () => { throw new Error('offline') } }
  const runnerMenu = worldTools(world, '가마일지 정리해줘')
  expect(shape(runnerMenu)).toEqual(shape(appMenu.filter(one => !BROWSER_LANE.includes(one.name))))
  expect(appMenu.map(one => one.name)).toEqual(expect.arrayContaining(BROWSER_LANE))
}, 60_000)

it('a desktop tool is on the runner menu only when a desk is given, and a mail tool only when the office has mail', async () => {
  const root = await scratchRoot('one-menu-ports')
  const bare = worldTools(await runnerWorld(join(root, 'bare')), '장부 열어줘').map(one => one.name)
  expect(bare.filter(name => DESKTOP.includes(name) || /^(excel|outlook|word|ppt)_/.test(name))).toEqual([])
  const sheetOnly = await machineWith(join(root, 'sheet'), scriptedDesk([{ name: '장부', controls: [] }]).desk, scriptedOffice({ excel: { workbook: '가마일지.xlsx', sheet: '3월', cells: [[1]] } }))
  const names = worldTools(await runnerWorld(join(root, 'sheet'), sheetOnly), '장부 열어줘').map(one => one.name)
  expect(names).toEqual(expect.arrayContaining([...DESKTOP, 'excel_read', 'excel_workbooks']))
  expect(names.filter(name => /^(outlook|word|ppt)_/.test(name))).toEqual([])
  const noOffice = await machineWith(join(root, 'none'), scriptedDesk().desk, scriptedOffice())
  expect(worldTools(await runnerWorld(join(root, 'none'), noOffice), '장부 열어줘').filter(one => /^(excel|outlook|word|ppt)_/.test(one.name))).toEqual([])
}, 60_000)

it('every tool of a room counts as work on that room\'s page from its start to its end, also when it fails', async () => {
  const world = await runnerWorld(await scratchRoot('one-menu-lane'))
  const seen: string[][] = []
  world.courier = { ...appCourier({ lane: 'x' }), readOpen: async () => { seen.push([...onLane.now]); throw new Error('the page is gone') } }
  const tool = worldTools(world, '가마 온도표 읽어줘').find(one => one.name === 'read_open_page')!
  await tool.run({}, { task: '' }).catch(() => undefined)
  expect(seen).toEqual([[expect.stringMatching(/^bot-/)]])
  expect(onLane.now).toEqual([])
}, 60_000)
