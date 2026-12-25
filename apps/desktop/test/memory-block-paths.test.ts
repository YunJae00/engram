import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadBots, PERSON_MEMORY, recordFacts, teamTool, type Engine, type ToolSessionJob } from 'core'
import { answer, openWorld } from '../src/main/answer.js'
import { appLeadJob, appWorld, scratchRoot } from './app-jobs.js'
vi.mock('electron', async () => (await import('./app-jobs.js')).mocks.electron())
vi.mock('../src/main/office-host.js', async original => (await import('./app-jobs.js')).mocks.office(await original()))
vi.mock('../src/main/brain-connections.js', async original => (await import('./app-jobs.js')).mocks.brain(await original()))

const scratch: string[] = []
afterEach(async () => { await Promise.all(scratch.splice(0).map(dir => rm(dir, { recursive: true, force: true }))) })
const temp = async () => { const dir = await mkdtemp(join(tmpdir(), 'memory-block-')); scratch.push(dir); return dir }
const LEAD_IN = 'What the person said to the team earlier.'
const count = (text: string, piece: string) => text.split(piece).length - 1
const scripted = (jobs: ToolSessionJob[]): Engine => ({
  id: 'mock', desktopToolIsolation: true,
  detect: async () => ({ installed: true, loggedIn: true }),
  run: async function* () { yield { type: 'result', text: '' } },
  runTools: async (job: ToolSessionJob) => { jobs.push(job); return { answer: '화요일이에요.' } },
}) as unknown as Engine

describe('every reader gets the remembered block from the one function', () => {
  it('the lead step inside answer holds it, for the runner as for the app', async () => {
    const jobs: ToolSessionJob[] = []
    const world = await openWorld(await temp(), scripted(jobs))
    await recordFacts(world.paths, PERSON_MEMORY, [{ text: '꽃 배달은 화요일과 금요일에만 간다', kind: 'how' }])
    await answer(world, '다음 배달 언제야?')
    expect(count(jobs[0]!.prompt, LEAD_IN)).toBe(1)
    expect(jobs[0]!.prompt).toContain('How they want things done:\n- (')
    expect(jobs[0]!.prompt).toContain('꽃 배달은 화요일과 금요일에만 간다')
  })

  it('the app\'s lead holds it once, next to the app\'s other context', async () => {
    const root = await scratchRoot('memory-block-app')
    scratch.push(root)
    const world = await appWorld('claude', root)
    await recordFacts(world.paths, PERSON_MEMORY, [{ text: '청구서 파일 이름은 날짜로 시작한다', kind: 'how' }])
    const { job } = await appLeadJob(world, { message: '이번 달 청구서 정리해줘' })
    expect(count(`${job.system}${job.prompt}`, LEAD_IN)).toBe(1)
    expect(job.prompt).toContain('청구서 파일 이름은 날짜로 시작한다')
  }, 60_000)

  it('a teammate speaking in a group room reads its own file and the person\'s through it', async () => {
    const jobs: ToolSessionJob[] = []
    const world = await openWorld(await temp(), scripted(jobs))
    await teamTool(world.paths, () => {}).run({ add: [{ name: '다온', role: '꽃 시세 담당' }] }, { task: '' })
    const daon = (await loadBots(world.paths)).find(bot => bot.name === '다온')!
    await recordFacts(world.paths, PERSON_MEMORY, [{ text: '시세는 부가세 포함으로 적는다', kind: 'how' }])
    await recordFacts(world.paths, daon.id, [{ text: '도매 시장은 새벽 4시에 연다', kind: 'how', told: true }])
    await answer({ ...world, botId: daon.id, history: [], room: { id: 'room-flowers', name: '꽃집 방', speaker: '다온' } }, '@다온 장미 시세 알려줘', { internal: true })
    const job = jobs.find(one => one.sessionKey?.includes(daon.id))!
    expect(count(job.prompt, LEAD_IN)).toBe(1)
    expect(job.prompt).toContain('시세는 부가세 포함으로 적는다')
    expect(job.prompt).toContain('도매 시장은 새벽 4시에 연다')
  })
})
