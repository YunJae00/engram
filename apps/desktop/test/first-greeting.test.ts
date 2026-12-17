import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { appendBotTurn, initVault, loadBots, readBotTranscript, resetBotsToV2, teamTool, type Engine, type ToolSessionJob } from 'core'
import { answer, greet, openWorld, type World } from '../src/main/answer.js'

const scratch: string[] = []
afterEach(async () => { await Promise.all(scratch.splice(0).map(dir => rm(dir, { recursive: true, force: true }))) })
const fake = (lead: (job: ToolSessionJob) => Promise<string>): Engine => ({
  id: 'mock', desktopToolIsolation: true,
  detect: async () => ({ installed: true, loggedIn: true }),
  run: async function* () { yield { type: 'result', text: '' } },
  runTools: async (job: ToolSessionJob) => ({ answer: await lead(job) }),
}) as unknown as Engine
const world = async (engine: Engine) => { const dir = await mkdtemp(join(tmpdir(), 'greeting-')); scratch.push(dir); return openWorld(dir, engine) }
const idOf = async (one: World, name: string) => (await loadBots(one.paths)).find(bot => bot.name === name)!.id

describe('a teammate the person adds opens its own chat once', () => {
  it('a teammate added by the team tool says hello in its own room after the tool returned, as itself and with no other room\'s words', async () => {
    const events: string[] = []
    let told = ''
    const engine = fake(async job => {
      if (job.prompt.includes('추가해')) { await job.tools.find(one => one.name === 'team')!.run({ add: [{ name: '다온', role: '꽃 시세 담당', how: '매일 아침 경매가를 본다' }] }); events.push('tool returned'); return '다온을 팀에 넣었어요.' }
      if (job.prompt.includes('"unfinished"')) { events.push('no part round'); return '' }
      events.push('greeting'); told = job.system + job.opening + job.prompt
      return '안녕하세요, 다온이에요. 주로 어떤 꽃 시세가 궁금하세요?'
    })
    const main = await world(engine)
    await answer(main, '꽃 시세 볼 다온 팀에 추가해줘')
    expect(main.added).toHaveLength(1)
    const kept: World['history'] = []
    await greet(main, main.added![0]!, async row => { kept.push(row) })
    expect(events).toEqual(['tool returned', 'no part round', 'greeting'])
    expect(kept).toEqual([{ role: 'assistant', text: '안녕하세요, 다온이에요. 주로 어떤 꽃 시세가 궁금하세요?' }])
    expect(told).toContain('다온')
    expect(told).toContain('꽃 시세 담당')
    expect(told).toContain('매일 아침 경매가를 본다')
    expect(told).not.toContain('꽃 시세 볼 다온 팀에 추가해줘')
    expect(main.history.filter(row => row.role === 'assistant')).toHaveLength(1)
  })

  it('a restored teammate, a room that already has a turn and a second racing call get no greeting', async () => {
    let calls = 0
    const engine = fake(async () => { calls++; return '안녕하세요, 뭐부터 할까요?' })
    const main = await world(engine)
    const created: string[][] = []
    const team = teamTool(main.paths, ids => { created.push(ids) })
    await team.run({ add: [{ name: '한결', role: '배송 기사' }, { name: '보람', role: '회계' }] }, { task: '' })
    await team.run({ remove: ['한결'] }, { task: '' })
    await team.run({ add: [{ name: '한결', role: '배송 기사' }] }, { task: '' })
    expect(created).toEqual([[expect.any(String), expect.any(String)], [], []])
    const kept: string[] = []
    await appendBotTurn(main.paths, await idOf(main, '한결'), { role: 'user', text: '내일 배송 몇 건이야?', at: new Date().toISOString() })
    await greet(main, await idOf(main, '한결'), async row => { kept.push(row.text) })
    const boram = await idOf(main, '보람')
    await Promise.all([greet(main, boram, async row => { kept.push(row.text) }), greet(main, boram, async row => { kept.push(row.text) })])
    expect(kept).toEqual(['안녕하세요, 뭐부터 할까요?'])
    expect(calls).toBe(1)
  })

  it('a failed model call leaves the room empty', async () => {
    const main = await world(fake(async () => { throw new Error('overloaded') }))
    await teamTool(main.paths, () => {}).run({ add: [{ name: '새솔', role: '디자인' }] }, { task: '' })
    const kept: string[] = []
    await greet(main, await idOf(main, '새솔'), async row => { kept.push(row.text) })
    expect(kept).toEqual([])
  })

  it('a greeting is a plain hello: the model is offered no tool, so no question with short answers, and the row carries no options', async () => {
    const menus: string[][] = [], prompts: string[] = []
    const engine = fake(async job => { menus.push(job.tools.map(one => one.name)); prompts.push(job.prompt); return '안녕하세요, 새솔이에요. 잘 부탁드려요.' })
    const main = await world(engine)
    await teamTool(main.paths, () => {}).run({ add: [{ name: '새솔', role: '디자인' }] }, { task: '' })
    const kept: World['history'] = []
    await greet(main, await idOf(main, '새솔'), async row => { kept.push(row) })
    expect(menus).toEqual([[]])
    expect(prompts[0]).toContain('no question and no choices')
    expect(kept).toEqual([{ role: 'assistant', text: '안녕하세요, 새솔이에요. 잘 부탁드려요.' }])
  })

  it('the first bot of a new workspace greets its person by name once: a fresh vault gets one hello, opening it again none, a reset workspace one', async () => {
    const asked: string[] = []
    const engine = fake(async job => { asked.push(job.prompt); return '채윤 님, 반가워요. 찾고 정리하고 만드는 일은 저한테 맡겨 주세요.' })
    const fresh = async () => {
      const dir = await mkdtemp(join(tmpdir(), 'first-hello-')); scratch.push(dir)
      const paths = await initVault(join(dir, 'vault'), { git: false })
      await resetBotsToV2(paths)
      const [first] = await loadBots(paths)
      return { paths, id: first!.id, primary: first!.primary }
    }
    const open = async (paths: Awaited<ReturnType<typeof fresh>>['paths'], id: string) =>
      greet({ paths, engine }, id, async row => { await appendBotTurn(paths, id, { role: 'assistant', text: row.text, at: new Date().toISOString() }) }, '채윤')
    const one = await fresh()
    expect(one.primary).toBe(true)
    await open(one.paths, one.id)
    expect((await readBotTranscript(one.paths, one.id, 10)).map(row => [row.role, row.text])).toEqual([['assistant', '채윤 님, 반가워요. 찾고 정리하고 만드는 일은 저한테 맡겨 주세요.']])
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain('"채윤"')
    expect(asked[0]).toContain('what you can do')
    await open(one.paths, one.id)
    expect(await readBotTranscript(one.paths, one.id, 10)).toHaveLength(1)
    expect(asked).toHaveLength(1)
    const again = await fresh()
    expect(again.id).not.toBe(one.id)
    await open(again.paths, again.id)
    expect(await readBotTranscript(again.paths, again.id, 10)).toHaveLength(1)
    expect(asked).toHaveLength(2)
  })
})
