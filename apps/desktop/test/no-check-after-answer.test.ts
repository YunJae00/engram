import { readFileSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { within } from './helpers/fake-clock.js'
import { listTasks, QuotaError, readBotTranscript, type Engine, type ToolSessionJob } from 'core'

const chosen = vi.hoisted(() => ({ engine: undefined as unknown }))
vi.mock('electron', async () => (await import('./app-jobs.js')).mocks.electron())
vi.mock('../src/main/office-host.js', async original => (await import('./app-jobs.js')).mocks.office(await original()))
vi.mock('../src/main/brain-connections.js', async original => (await import('./app-jobs.js')).mocks.brain(await original()))
vi.mock('../src/main/ai-selection.js', async original => ({ ...(await original() as object), chatEngine: async () => chosen.engine }))
import { appWorld, host, scratchRoot, type AppWorld } from './app-jobs.js'
import { registerIpc } from '../src/main/ipc.js'

let base = ''
beforeAll(async () => { base = await scratchRoot('no-check-after-answer') })
afterAll(async () => { await rm(base, { recursive: true, force: true }) })

const CHECKED = '납품 단가표 엑셀로 만들고 합계 맞는지 확인까지 해줘'
const PLAIN = '납품 단가표 엑셀로 만들어줘'
const ENGLISH = 'Draft the supplier price sheet and make sure the totals add up'
const ANSWERS = ['단가표 만들었어요. 합계는 412,000원이에요.', '다시 보니 합계는 421,000원이에요.']

async function turn(name: string, message: string, later?: Error): Promise<{ world: AppWorld; menus: string[][]; stored: string[]; streamed: string[]; errors: number }> {
  const world = await appWorld('claude', join(base, name))
  await mkdir(join(host.home, 'userData'), { recursive: true })
  const menus: string[][] = [], streamed: string[] = []
  chosen.engine = {
    ...world.engine,
    run: async function* () { yield { type: 'result', text: '{"queries":[]}' } },
    runTools: async (job: ToolSessionJob) => {
      world.jobs.push(job)
      menus.push(job.tools.map(tool => tool.name.replace(/^mcp__\w+__/, '')))
      if (later && menus.length > 1) throw later
      const check = job.tools.find(tool => tool.name.endsWith('report_result_check'))
      if (check) await check.run({ checks: [{ requirement: '합계', status: 'unknown', basis: '합계를 다시 더해 보지 않았어요.' }], grounding: { status: 'pass', basis: '요청대로 만들었어요.' } }).catch(() => '')
      const answer = ANSWERS[Math.min(menus.length, ANSWERS.length) - 1]!
      job.onToken?.(answer)
      streamed.push(answer)
      return { answer }
    },
  } as Engine
  registerIpc(world.ctx)
  await host.handlers.get('chat:send')!({}, { message, botId: world.bot.id, channel: world.channel, history: [], attachments: [] })
  await vi.waitFor(async () => expect((await listTasks(world.paths)).every(task => !['queued', 'running'].includes(task.state))).toBe(true))
  const saved = await readBotTranscript(world.paths, world.bot.id)
  const stored = saved.filter(one => one.role === 'assistant' && !one.error).map(one => one.text)
  return { world, menus, stored, streamed, errors: saved.filter(one => one.error).length }
}

it('an ask that names a check gets one lead turn: the answer is stored as streamed and no second turn reads it', within(30_000, async () => {
  const { menus, stored, streamed } = await turn('checked', CHECKED)
  expect(menus).toHaveLength(1)
  expect(streamed).toEqual([ANSWERS[0]])
  expect(stored).toEqual(streamed)
}))

it('a usage limit in a later call of the same task after the answer adds no error line and the task ends done', within(30_000, async () => {
  const { world, menus, stored, errors } = await turn('later-limit', CHECKED, new QuotaError())
  expect(menus).toHaveLength(1)
  expect(stored).toEqual([ANSWERS[0]])
  expect(errors).toBe(0)
  expect((await listTasks(world.paths)).map(task => task.state)).toEqual(['done'])
}))

it('a message with check words, in the old pattern or not, builds the same menu as one without, and none holds a check tool', within(90_000, async () => {
  const plain = (await turn('menu-plain', PLAIN)).menus[0]!
  for (const [name, message] of [['menu-checked', CHECKED], ['menu-english', ENGLISH], ['menu-unlisted', '납품 단가표 엑셀로 만들고 끝나면 숫자 하나하나 훑어봐 줘']] as const) {
    expect((await turn(name, message)).menus[0], message).toEqual(plain)
  }
  expect(plain.filter(name => /check/.test(name))).toEqual([])
}))

it('the ledger has no wording entry that chooses a tool by the message, and no product file names the check tool', () => {
  const ledger = readFileSync(new URL('../../../scripts/prompt-ledger.json', import.meta.url), 'utf8')
  expect(ledger).not.toMatch(/CHECK_ASK|asksForCheck|result-check\.ts/)
  for (const file of ['ipc.ts', 'task-runner.ts']) expect(readFileSync(new URL(`../src/main/${file}`, import.meta.url), 'utf8')).not.toMatch(/report_result_check|verification|readbackPrompt|BARRIER|teamCheckDue/)
})
