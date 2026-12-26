import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initVault, type AgentTool, type VaultPaths } from 'core'

const state = vi.hoisted(() => ({ home: '' }))
vi.mock('electron', () => ({ app: { getPath: (name: string) => `${state.home}/${name}`, isPackaged: false }, net: {}, shell: { openPath: vi.fn(), showItemInFolder: vi.fn() }, nativeImage: {}, BrowserWindow: class {}, session: {}, ipcMain: { removeHandler: vi.fn(), handle: vi.fn() }, screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }), getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }) } }))
vi.mock('../src/main/desktop-control.js', () => ({ assertDesktopTurnNotStopped: () => undefined }))
vi.mock('../src/main/agent-view.js', () => ({ handedBack: () => null }))
vi.mock('../src/main/office-host.js', () => ({ officeApps: () => ({ word: true, powerpoint: true, excel: true, outlook: true }), officeSupported: () => true, officeRequest: vi.fn() }))
vi.mock('../src/main/desktop-access.js', () => ({ bindDesktopForLane: vi.fn() }))
vi.mock('../src/main/work-preview.js', () => ({ showWorkPreview: vi.fn(), officeWorkPreview: () => () => {} }))
vi.mock('../src/main/application-work.js', () => ({ applicationWork: () => ({ signal: undefined, show: vi.fn() }), clearApplicationWork: vi.fn() }))

const { toolKit } = await import('../src/main/tool-kit.js')
const { appFileHost } = await import('../src/main/file-host.js')
const { appCourier } = await import('../src/main/app-courier.js')
const { agentCourier } = await import('../src/main/agent-courier.js')
const { officeAgentTools } = await import('../src/main/office-live.js')
const { appOffice } = await import('../src/main/office-port.js')
const { taskOutputs } = await import('../src/main/file-work.js')

type Inputs = Parameters<typeof toolKit>[0]
type Ask = NonNullable<NonNullable<Inputs['files']>['consent']['ask']>

const THEME = { field: '#204030', accent: '#C08020', fonts: { title: 'Georgia', body: 'Verdana' } }
const offline = { fetch: () => Promise.reject(new Error('offline')), follow: async () => null }
const plainHost = (home: string) => ({ app: { getPath: (name: string) => join(home, name) }, assertDesktopTurnNotStopped: () => undefined, trash: async () => undefined })
const shape = (tools: AgentTool[]) => tools.map(tool => ({ name: tool.name, description: tool.description, schema: JSON.stringify(tool.argsSchema) }))

let root: string, paths: VaultPaths, work: string
beforeEach(async () => {
  await mkdir('tmp', { recursive: true })
  root = await realpath(await mkdtemp(resolve('tmp/tool-kit-')))
  state.home = join(root, 'home')
  paths = await initVault(join(root, 'vault'), { git: false })
  work = join(paths.workspace, 'tasks', 'bot-orchard')
  await mkdir(work, { recursive: true })
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

const schedule = { list: async () => [], add: async () => { throw new Error('not in this test') }, remove: async () => false, watchable: ['notifications'] }

function kitFor(how: 'app' | 'plain', ask: Ask = async () => 'approve', korean = false) {
  const made = new Set<string>()
  return toolKit({
    paths, channel: 'bot-orchard', log: () => undefined, retrieve: async () => [],
    courier: how === 'app' ? appCourier({ lane: 'bot-orchard' }) : agentCourier({ network: offline, handedBack: () => null, lane: 'bot-orchard' }),
    bot: { schedule, changed: () => undefined, said: () => '' },
    files: { readable: [], workFolder: work, consent: { ask, korean: () => korean, made, turn: 't-1' }, host: how === 'app' ? appFileHost : plainHost(state.home) },
    office: { outputs: taskOutputs(paths, async () => work, made, 't-1'), assertActive: () => undefined },
  })
}

const officeBuilders = (kit: ReturnType<typeof kitFor>) => officeAgentTools('bot-orchard', kit.office, appOffice).filter(tool => tool.name === 'word_write' || tool.name === 'ppt_build')

const facts = (text: string) => JSON.parse(text.split(root).join('<root>').replace(/[0-9a-f]{64}/g, '<sha>').replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, '<id>')) as unknown

describe('the tool kit built from plain inputs', () => {
  it('tells the job runner which bots the team tool removed, so a removed bot is taken off the part it holds', async () => {
    const { createBot } = await import('core')
    await createBot(paths, { name: '온실지기' })
    const gardener = await createBot(paths, { name: '모종 담당' })
    const gone: string[][] = []
    const runner = { gone: async (ids: readonly string[]) => { gone.push([...ids]) } } as unknown as NonNullable<Inputs['team']>['runner']
    const kit = toolKit({ paths, channel: 'bot-orchard', log: () => undefined, retrieve: async () => [], courier: agentCourier({ network: offline, handedBack: () => null, lane: 'bot-orchard' }), bot: { schedule, changed: () => undefined, said: () => '', here: () => '', rooms: () => undefined }, team: { runner, kit: {} as NonNullable<Inputs['team']>['kit'], changed: () => undefined } })
    const team = kit.team.find(tool => tool.name === 'team')!
    expect(JSON.parse(await team.run({ add: [{ name: '물주기 담당', role: '물주기' }] }, { task: '' }))).toMatchObject({ changed: true })
    expect(gone).toEqual([])
    expect(JSON.parse(await team.run({ remove: ['모종 담당'] }, { task: '' }))).toMatchObject({ removed: ['모종 담당'] })
    expect(gone).toEqual([[gardener.id]])
  })

  it('offers, per group, the same names, descriptions and schemas as the app wiring', () => {
    const app = kitFor('app'), plain = kitFor('plain')
    expect(shape(plain.web)).toEqual(shape(app.web))
    expect(shape(plain.team)).toEqual(shape(app.team))
    expect(shape(plain.learning)).toEqual(shape(app.learning))
    expect(shape(plain.office)).toEqual(shape(app.office))
    expect(shape(plain.files)).toEqual(shape(app.files.filter(tool => tool.name !== 'render_file')))
    expect(app.files.map(tool => tool.name).filter(name => !plain.files.some(tool => tool.name === name))).toEqual(['render_file'])
    expect(plain.team.map(tool => tool.name)).toEqual(['schedule', 'team', 'room'])
    expect(shape(kitFor('plain').office)).toEqual(shape(officeBuilders(kitFor('app'))))
    expect(kitFor('plain').web.map(tool => tool.name)).toEqual(expect.arrayContaining(['search_web', 'open_page', 'search_memory']))
  })

  it('puts the kit\'s own document builders into the app\'s office menu and builds no second pair', () => {
    const kit = kitFor('plain')
    const menu = officeAgentTools('bot-orchard', kit.office, appOffice)
    const builders = menu.filter(tool => tool.name === 'word_write' || tool.name === 'ppt_build')
    expect(builders).toHaveLength(2)
    for (const tool of builders) expect(kit.office).toContain(tool)
    expect(menu.length).toBeGreaterThan(builders.length)
    const bare = officeAgentTools('bot-orchard', [], appOffice)
    expect(bare.map(tool => tool.name)).toEqual(menu.map(tool => tool.name).filter(name => name !== 'word_write' && name !== 'ppt_build'))
  })

  it('moves, reads and builds with the same returned facts as the app wiring', async () => {
    const runAll = async (kit: ReturnType<typeof kitFor>, office: AgentTool[]) => {
      const tool = (name: string) => [...kit.files, ...office].find(one => one.name === name)!
      await mkdir(join(paths.workspace, 'garden'), { recursive: true })
      await writeFile(join(paths.workspace, 'garden', 'seeds.txt'), '토마토 12\n바질 7\n')
      const read = await tool('file_read').run({ path: join(paths.workspace, 'garden', 'seeds.txt') }, { task: '씨앗 목록 읽어줘' })
      const moved = await tool('file_move').run({ moves: [{ from: 'garden/seeds.txt', to: 'garden/spring/seeds.txt' }] }, { task: '씨앗은 봄 칸에 넣어둬' })
      const sheet = await tool('file_create_workbook').run({ name: 'harvest.xlsx', sheet: 'Harvest', rows: [['crop', 'kg'], ['tomato', 4]] }, { task: '수확표 만들어줘' })
      const doc = await tool('word_write').run({ title: '텃밭 일지', blocks: [{ kind: 'title', text: '텃밭 일지' }, { kind: 'paragraph', text: '토마토가 익었어요.' }], theme: THEME }, { task: '일지 문서로 써줘' })
      await rm(join(paths.workspace, 'garden'), { recursive: true, force: true })
      await rm(work, { recursive: true, force: true })
      await mkdir(work, { recursive: true })
      const { bytes, ...stamped } = facts(doc) as { bytes: number }
      expect(bytes).toBeGreaterThan(1000)
      return [...[read, moved, sheet].map(facts), stamped]
    }
    const appKit = kitFor('app')
    const app = await runAll(appKit, officeBuilders(appKit))
    const plain = await runAll(kitFor('plain'), kitFor('plain').office)
    expect(plain).toEqual(app)
    expect((plain[1] as { moved: number }).moved).toBe(1)
  })

  it('asks before reading outside the box and refuses on a no, exactly as the app wiring does', async () => {
    await mkdir(join(root, 'elsewhere'), { recursive: true })
    const outside = join(root, 'elsewhere', 'ledger.txt')
    await writeFile(outside, '장부')
    await writeFile(join(paths.workspace, 'plan.txt'), '계획')
    await writeFile(join(paths.privateDir, 'key.txt'), '비밀')
    for (const korean of [true, false]) {
      const asked: Record<string, string[]> = { app: [], plain: [] }
      for (const how of ['app', 'plain'] as const) {
        const read = kitFor(how, async (what) => { asked[how]!.push(what.words); return 'cancel' }, false, korean).files.find(tool => tool.name === 'file_read')!
        await expect(read.run({ path: outside }, { task: '장부 읽어줘' })).rejects.toThrow('File access was declined')
        const fresh = kitFor(how, async (what) => { asked[how]!.push(what.words); return 'cancel' }, false, korean).files.find(tool => tool.name === 'file_read')!
        expect(JSON.parse(await fresh.run({ path: join(paths.workspace, 'plan.txt') }, { task: '계획 읽어줘' })).content).toBe('계획')
        await expect(fresh.run({ path: join(paths.privateDir, 'key.txt') }, { task: '열쇠 읽어줘' })).rejects.toThrow('Private vault')
      }
      expect(asked['plain']).toEqual(asked['app'])
      expect(asked['plain']).toHaveLength(1)
      expect(asked['plain']![0]).toContain(outside)
    }
  })

  it('leaves a group empty when its inputs are not given', () => {
    const bare = toolKit({ paths, channel: 'lane-orchard', log: () => undefined, retrieve: async () => [], courier: null })
    expect({ team: bare.team, learning: bare.learning, files: bare.files, office: bare.office }).toEqual({ team: [], learning: [], files: [], office: [] })
    expect(bare.web.map(tool => tool.name)).toContain('search_memory')
    expect(bare.web.map(tool => tool.name)).not.toContain('open_page')
  })

  it('still returns the built file and its audit with no side-effect callbacks', async () => {
    const kit = kitFor('plain')
    const sheet = JSON.parse(await kit.files.find(tool => tool.name === 'file_create_workbook')!.run({ name: 'beds.xlsx', sheet: 'Beds', rows: [['bed', 'crop'], [1, 'kale']] }, { task: '화단표 만들어줘' })) as { path: string; completeReadback: boolean; taskPath: string }
    expect(sheet.completeReadback).toBe(true)
    expect((await readFile(sheet.taskPath)).length).toBeGreaterThan(0)
    const deck = await kit.office.find(tool => tool.name === 'ppt_build')!.run({ slides: [{ title: '가을 텃밭' }, { title: '심을 것', bullets: ['배추', '무'] }], theme: THEME }, { task: '발표 자료 만들어줘' })
    const built = JSON.parse(deck) as { markdownLink: string; slides: number; verification: string; taskPath: string }
    expect(built.slides).toBe(2)
    expect(built.markdownLink).toMatch(/\.pptx\]\(engram-artifact:/)
    expect(built.verification).toContain('2 slides')
    expect((await readFile(built.taskPath)).subarray(0, 2).toString()).toBe('PK')
    expect(deck).toContain('checked')
  })
})

describe('who reads several pages in one call', () => {
  const webOf = (channel: string, web?: Inputs['web']) => toolKit({ paths, channel, log: () => undefined, retrieve: async () => [], courier: agentCourier({ network: offline, handedBack: () => null, lane: channel }), ...(web ? { web } : {}) }).web.map(tool => tool.name)

  it('the voice in a room reads one page at a time and hands several to the team; a teammate or helper keeps the batch reader', () => {
    expect(webOf('bot-greenhouse')).toContain('open_page')
    expect(webOf('bot-greenhouse')).not.toContain('read_pages')
    expect(webOf('bot-greenhouse~team-m2')).toContain('read_pages')
    expect(webOf('bot-greenhouse~look-1')).toContain('read_pages')
    expect(webOf('bot-greenhouse~team-m2', { batchReads: false })).not.toContain('read_pages')
  })
})
