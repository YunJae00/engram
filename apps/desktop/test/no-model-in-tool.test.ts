import { readdirSync, readFileSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { listTasks, type Engine, type ToolSessionJob } from 'core'
import { navigationTools } from '../../../packages/core/src/comet-navigation-tools.js'
import { quietDesktopTools } from '../../../packages/core/src/desktop-quiet-tools.js'

const chosen = vi.hoisted(() => ({ engine: undefined as unknown }))
vi.mock('electron', async () => (await import('./app-jobs.js')).mocks.electron())
vi.mock('../src/main/office-host.js', async original => (await import('./app-jobs.js')).mocks.office(await original()))
vi.mock('../src/main/brain-connections.js', async original => (await import('./app-jobs.js')).mocks.brain(await original()))
vi.mock('../src/main/ai-selection.js', async original => ({ ...(await original() as object), chatEngine: async () => chosen.engine }))
import { appWorld, host, scratchRoot } from './app-jobs.js'
import { registerIpc } from '../src/main/ipc.js'

let base = ''
beforeAll(async () => { base = await scratchRoot('no-model-in-tool') })
afterAll(async () => { await rm(base, { recursive: true, force: true }) })

const ASK = '동아리 신입생 환영회 안내 슬라이드 두 장 만들어 줘'
const SLIDES = [{ title: '신입생 환영회 안내' }, { title: '준비물', bullets: ['편한 옷차림', '이름표는 입구에서 나눠 드려요'] }]

async function build(name: string): Promise<{ during: number; menu: string[]; built: string }> {
  const world = await appWorld('claude', join(base, name))
  await mkdir(join(host.home, 'userData'), { recursive: true })
  let during = -1, built = '', menu: string[] = []
  chosen.engine = {
    ...world.engine,
    run: async function* () { yield { type: 'result', text: '{"queries":[]}' } },
    runTools: async (job: ToolSessionJob) => {
      world.jobs.push(job)
      menu = job.tools.map(tool => tool.name.replace(/^mcp__\w+__/, ''))
      const tool = job.tools.find(one => one.name.endsWith('ppt_build'))
      if (tool) {
        const before = world.quick.length
        built = String(await tool.run({ slides: SLIDES, theme: { field: '#1F2937', accent: '#7C3AED', fonts: { title: 'Pretendard', body: 'Pretendard' } } }).catch((error: Error) => error.message))
        during = world.quick.length - before
      }
      job.onToken?.('만들었어요.')
      return { answer: '만들었어요.' }
    },
  } as Engine
  registerIpc(world.ctx)
  await host.handlers.get('chat:send')!({}, { message: ASK, botId: world.bot.id, channel: world.channel, history: [], attachments: [] })
  await vi.waitFor(async () => expect((await listTasks(world.paths)).every(task => !['queued', 'running'].includes(task.state))).toBe(true), { timeout: 20_000 })
  return { during, menu, built }
}

it('today a Korean deck build makes one quick model call while the tool runs, and the deck is built', async () => {
  const { during, menu, built } = await build('deck')
  expect(menu).toContain('ppt_build')
  expect(built).toContain('신입생 환영회 안내')
  expect(during).toBe(1)
}, 30_000)

const page = { url: 'https://shop.example/', title: '상품', text: '#1 [button] 담기', refs: [] }
const move = async () => ({ ok: true, page })
const courier = { fetchPage: async () => page, readOpen: async () => page, press: move, typeText: move, choose: move, pressKey: move, scroll: move } as never
const menuNames = (deps: object): string[] => navigationTools({ paths: {} as never, retrieve: async () => [], courier, ...deps } as never).map(tool => tool.name)

it('today the page menu holds page_do only when a decision connection is stored', () => {
  expect(menuNames({ decidePage: async () => ({ choice: 'done', confidence: 1, ms: 1 }) })).toContain('page_do')
  expect(menuNames({})).not.toContain('page_do')
  expect(menuNames({})).toContain('page_steps')
})

it('today the app menu holds app_do only when the courier can decide', () => {
  const quiet = { scan: async () => '', set: async () => '', press: async () => '', text: async () => '' }
  expect(quietDesktopTools({ ...quiet, do: async () => '{}' }).map(tool => tool.name)).toContain('app_do')
  expect(quietDesktopTools(quiet).map(tool => tool.name)).not.toContain('app_do')
})

const ROOT = new URL('../../../', import.meta.url).pathname
const product = (): [string, string][] => ['apps/desktop/src', 'packages/core/src'].flatMap(dir => (readdirSync(join(ROOT, dir), { recursive: true }) as string[])
  .filter(file => /\.tsx?$/.test(file)).map(file => [relative(ROOT, join(ROOT, dir, file)), readFileSync(join(ROOT, dir, file), 'utf8')] as [string, string]))

it('today a quick call written with a non-null mark slips past the 4.4 sweep, and one file posts to a decision endpoint', () => {
  const sweep = /engine\.run\(|collectResult\(|\.quick\(|runTools\.call\(|sdk\.query\(|thread\/start|turn\/start/
  const marked = product().filter(([, text]) => /\.quick!\(/.test(text) && !sweep.test(text.replace(/\.quick!\(/g, ''))).map(([path]) => path)
  expect(product().filter(([, text]) => /\.quick!\(/.test(text)).map(([path]) => path)).toEqual(['apps/desktop/src/main/ipc.ts'])
  expect(marked).toEqual([])
  expect(product().filter(([, text]) => /questions: \{ next: \{ type: 'choice'/.test(text)).map(([path]) => path).sort()).toEqual(['apps/desktop/src/main/brain-connections.ts', 'apps/desktop/src/main/decision-provider.ts'])
})

it('today the connection kinds are three', () => {
  expect(readFileSync(join(ROOT, 'apps/desktop/src/shared/ipc-types-3.ts'), 'utf8')).toMatch(/BrainConnectionProvider = 'claude' \| 'codex' \| 'decision'/)
})
