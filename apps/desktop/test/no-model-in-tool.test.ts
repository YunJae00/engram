import { readFileSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { within } from './helpers/fake-clock.js'
import { listTasks, type Engine, type ToolSessionJob } from 'core'
import { navigationTools } from '../../../packages/core/src/bot-navigation-tools.js'
import { quietDesktopTools } from '../../../packages/core/src/desktop-quiet-tools.js'

const chosen = vi.hoisted(() => ({ engine: undefined as unknown }))
vi.mock('electron', async () => (await import('./app-jobs.js')).mocks.electron())
vi.mock('../src/main/office-host.js', async original => (await import('./app-jobs.js')).mocks.office(await original()))
vi.mock('../src/main/brain-connections.js', async original => (await import('./app-jobs.js')).mocks.brain(await original()))
vi.mock('../src/main/ai-selection.js', async original => ({ ...(await original() as object), chatEngine: async () => chosen.engine }))
import { appWorld, host, scratchRoot } from './app-jobs.js'
import { REPO, repoSources } from './helpers/repo.js'
import { registerIpc } from '../src/main/ipc.js'

let base = ''
beforeAll(async () => { base = await scratchRoot('no-model-in-tool'); await import('../src/main/deck-render.js') })
afterAll(async () => { await rm(base, { recursive: true, force: true }) })

const ASK = '동아리 신입생 환영회 안내 슬라이드 두 장 만들어 줘'
const SLIDES = [{ title: '신입생 환영회 안내' }, { title: '준비물', bullets: ['편한 옷차림', '이름표는 입구에서 나눠 드려요'] }]

async function build(name: string): Promise<{ during: number; menus: string[][]; built: string }> {
  const world = await appWorld('claude', join(base, name))
  await mkdir(join(host.home, 'userData'), { recursive: true })
  let during = -1, built = '', calls = 0
  const menus: string[][] = []
  chosen.engine = {
    ...world.engine,
    run: async function* () { calls++; yield { type: 'result', text: '{"queries":[]}' } },
    runTools: async (job: ToolSessionJob) => {
      calls++
      world.jobs.push(job)
      job.onResponseStart?.()
      job.onCallInput?.(20_000)
      menus.push(job.tools.map(tool => tool.name.replace(/^mcp__\w+__/, '')))
      const handOff = job.tools.find(one => one.name.replace(/^mcp__\w+__/, '') === 'build')
      if (handOff) {
        job.onToken?.('슬라이드 만들게요.')
        await handOff.run({ what: '환영회 슬라이드 두 장' })
        throw new Error('handed to the build step')
      }
      const tool = job.tools.find(one => one.name.endsWith('ppt_build'))
      if (tool) {
        const before = calls
        built = String(await tool.run({ slides: SLIDES, theme: { field: '#1F2937', accent: '#7C3AED', fonts: { title: 'Pretendard', body: 'Pretendard' } } }).catch((error: Error) => error.message))
        during = calls - before
      }
      job.onToken?.('만들었어요.')
      return { answer: '만들었어요.' }
    },
  } as Engine
  registerIpc(world.ctx)
  await host.handlers.get('chat:send')!({}, { message: ASK, botId: world.bot.id, channel: world.channel, history: [], attachments: [] })
  await vi.waitFor(async () => expect((await listTasks(world.paths)).every(task => !['queued', 'running'].includes(task.state))).toBe(true))
  return { during, menus, built }
}

it('a Korean deck ask goes from the chat menu through build to the build menu, makes no model call while the tool runs, and the deck is built', within(30_000, async () => {
  const { during, menus, built } = await build('deck')
  expect(menus[0]).toContain('build')
  expect(menus[0]).not.toContain('ppt_build')
  expect(menus[1]).toContain('ppt_build')
  expect(menus[1]).not.toContain('build')
  expect(built).toContain('신입생 환영회 안내')
  expect(during).toBe(0)
}))

const page = { url: 'https://shop.example/', title: '상품', text: '#1 [button] 담기', refs: [] }
const move = async () => ({ ok: true, page })
const courier = { fetchPage: async () => page, readOpen: async () => page, press: move, typeText: move, choose: move, pressKey: move, scroll: move } as never
const menuNames = (deps: object): string[] => navigationTools({ paths: {} as never, retrieve: async () => [], courier, ...deps } as never).map(tool => tool.name)

it('no page menu holds page_do, with or without a decision function in the dependencies', () => {
  expect(menuNames({ decidePage: async () => ({ choice: 'done', confidence: 1, ms: 1 }) })).toEqual(menuNames({}))
  expect(menuNames({})).not.toContain('page_do')
  expect(menuNames({})).toContain('page_steps')
})

it('no app menu holds app_do, whatever the courier offers', () => {
  const quiet = { scan: async () => '', set: async () => '', press: async () => '', text: async () => '' }
  expect(quietDesktopTools({ ...quiet, do: async () => '{}' } as never).map(tool => tool.name)).toEqual(quietDesktopTools(quiet).map(tool => tool.name))
  expect(quietDesktopTools(quiet).map(tool => tool.name)).not.toContain('app_do')
})

const product = (): [string, string][] => repoSources(['apps/desktop/src', 'packages/core/src'])

it('no product file holds a quick call written with a non-null mark, and none posts to a decision endpoint', () => {
  const sweep = /engine\.run\(|collectResult\(|\.quick\(|runTools\.call\(|sdk\.query\(|thread\/start|turn\/start/
  const marked = product().filter(([, text]) => /\.quick!\(/.test(text) && !sweep.test(text.replace(/\.quick!\(/g, ''))).map(([path]) => path)
  expect(product().filter(([, text]) => /\.quick!\(/.test(text)).map(([path]) => path)).toEqual([])
  expect(marked).toEqual([])
  expect(product().filter(([, text]) => /questions: \{ next: \{ type: 'choice'/.test(text)).map(([path]) => path)).toEqual([])
})

it('the connection kinds are two', () => {
  expect(readFileSync(join(REPO, 'apps/desktop/src/shared/ipc-types-3.ts'), 'utf8')).toMatch(/BrainConnectionProvider = 'claude' \| 'codex'\n/)
})
