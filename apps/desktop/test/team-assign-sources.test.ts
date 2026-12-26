import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it, vi } from 'vitest'
import { continuationPrompt, createBot, createTask, lateShown, LATE_CEILING_MS, listTasks, PEER_ENDED, RESULT_TABLE, TEAM_ANSWER_MS, updateTask, type AgentTool, type VaultPaths } from 'core'
import { lively } from './helpers/fake-clock.js'
import { type TurnKit } from '../src/main/team-runner.js'
import { teamRunner } from './peer-room.js'
import { readCard, type CardPart } from '../../../packages/core/test/result-card.js'
import { updateBot } from 'core/src/bots'
import { fakeClockEach } from './helpers/fake-clock.js'

fakeClockEach()

type Run = NonNullable<Parameters<typeof teamRunner>[0]['run']>
const address = (query: string) => `https://search.naver.com/search.naver?query=${encodeURIComponent(query)}`

async function world(run: Run, found = (query: string): string => `results for "${query}" at ${address(query)}:\n새 기능`) {
  const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(temporary, { recursive: true })
  const paths = { cache: join(await mkdtemp(join(temporary, 'engram-assign-sources-')), '.engram') } as unknown as VaultPaths
  for (const name of ['엔그램', '지민', '서연', '도윤']) await updateBot(paths, (await createBot(paths, { name })).id, name === '엔그램' ? {} : { label: '팀원' })
  const created = await createTask(paths, '경쟁사 3곳(노션, 슬랙, 리니어) 신기능 조사해서 알려줘. 지민, 서연, 도윤한테 나눠서 시켜', 'b1')
  await updateTask(paths, created.id, t => { t.state = 'running'; t.turns = 1 })
  const search: AgentTool = { name: 'search_web', description: '', argsSchema: {}, acts: false, run: async args => found(String(args['query'])) }
  const team = teamRunner({ paths, askFor: () => undefined, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, run: lively(run, 10), answerMs: 700 })
  const kit: TurnKit = { engine: {} as TurnKit['engine'], workdir: {} as TurnKit['workdir'], guided: false, said: () => '', toolsFor: async lane => [...team.tools(lane, kit, () => undefined), search] }
  const reported: number[] = []
  team.reportTo(() => { reported.push(Date.now()) })
  const task = async () => (await listTasks(paths)).find(t => t.id === created.id)!
  const assign = async (results = 1) => {
    const tool = team.tools('bot-b1', kit, () => undefined).find(t => t.name === 'assign')!
    const args = { ask: '경쟁사 3곳(노션, 슬랙, 리니어) 신기능', parts: TEAM.map(([who, topic]) => ({ who, brief: `${topic} 신기능 조사` })) }
    const began = Date.now(), started = JSON.parse(await tool.run(args, { task: '' })) as { started: { who: string; part: string }[] }
    expect(tool.closes).toBeUndefined()
    expect(started.started).toEqual(TEAM.map(([who, topic]) => ({ who, part: `${topic} 신기능 조사` })))
    await updateTask(paths, created.id, t => { t.state = 'waiting' })
    await vi.waitFor(() => expect(reported).toHaveLength(results))
    const card = continuationPrompt(await task(), 'report')
    const late = async () => {
      await updateTask(paths, created.id, lateShown)
      await vi.waitFor(() => expect(reported).toHaveLength(results + 1))
      const card = continuationPrompt(await task(), 'report')
      return { card, back: { reports: handed(card) } }
    }
    return { card, back: { reports: handed(card) }, ms: reported[0]! - began, at: reported.map(one => one - began), late }
  }
  return { assign, task }
}
const handed = (card: string): CardPart[] => readCard(card).parts
const CEILING = LATE_CEILING_MS * 700 / TEAM_ANSWER_MS
const TEAM = [['지민', '노션'], ['서연', '슬랙'], ['도윤', '리니어']] as const
const stuck = (options: NonNullable<Parameters<Run>[2]>, draft: string) => new Promise<never>((_, reject) => { options.onToken?.(draft); options.signal!.addEventListener('abort', () => reject(new Error('aborted'))) })

it('every agent near its time limit is told to finish in the run that did its reading, and the lead gets its own words and the page it gives, with no check turn after', async () => {
  const runs: string[] = []
  const w = await world(async (deps, prompt, options = {}) => {
    options.onStart?.()
    runs.push(options.session!)
    const topic = /노션|슬랙|리니어/.exec(prompt)![0]
    const words = `${topic}이 AI 요약 기능을 냈어요.`
    await deps.tools.find(t => t.name === 'search_web')!.run({ query: `${topic} 신기능` }, { task: '' })
    options.onStep?.(`search_web: ${topic} 신기능`)
    options.onToken?.(words)
    await new Promise<void>(go => options.finishNow!.addEventListener('abort', () => go(), { once: true }))
    await deps.tools.find(t => t.name === 'hand_back')!.run({ items: [{ text: words, sources: [address(`${topic} 신기능`)] }], status: 'done' }, { task: '' })
    return { answer: '', steps: [], fellBack: false }
  })
  const { card: answer, back, ms } = await w.assign()
  expect(ms).toBeLessThan(2_000)
  expect(back.reports.map(one => [one.who, one.part, one.state])).toEqual(TEAM.map(([who, topic]) => [who, `${topic} 신기능 조사`, 'done']))
  for (const [i, [, topic]] of TEAM.entries()) {
    expect(back.reports[i]!.result).toBe(`${topic}이 AI 요약 기능을 냈어요.`)
    expect(back.reports[i]!.sources).toEqual([address(`${topic} 신기능`)])
  }
  expect(answer).not.toContain('[네이버 검색](')
  expect(answer).toContain('its source link')
  expect((await w.task()).team!.members.map(m => m.sources)).toEqual(back.reports.map(one => one.sources))
  expect(TEAM_ANSWER_MS).toBe(28_000)
  expect(new Set(runs).size).toBe(TEAM.length)
  expect(runs).toHaveLength(TEAM.length)
})

it('agents that reached no page get no empty result step at the due; each is told once when it ends at its late ceiling, the result step says each ended without a result, with no address, and that nothing is running, and that hand-back is not re-checked either', async () => {
  const w = await world(async (_deps, _prompt, options = {}) => { options.onStart?.(); return stuck(options, '') }, query => `the search for "${query}" did not run: the results page could not be loaded (offline).`)
  const { card: answer, back, ms, at } = await w.assign(3)
  expect(ms).toBeGreaterThanOrEqual(700 + CEILING)
  expect(at).toEqual([ms, ms, ms])
  expect(back.reports).toEqual([])
  expect(readCard(answer).alike).toBe('timed-out')
  for (const [who] of TEAM) expect(readCard(answer).fact).toContain(who)
  expect(answer).not.toMatch(/https?:/)
  expect(readCard(answer).fact).toMatch(/^No part is running; nothing more will arrive\./)
  expect(answer).not.toMatch(/https?:/)
  expect(answer).not.toContain('이번엔 못 찾았어요')
  expect(answer).not.toContain(RESULT_TABLE)
  expect(answer.split('\n')[0]).toMatch(/the answer first in a line or two\.$/)
})

it('c4: agents stopped at their late ceiling before they handed anything back, the answer-now round included, end as timed out, with no row and none of their drafts written for them', async () => {
  const w = await world(async (deps, prompt, options = {}) => {
    options.onStart?.()
    if (deps.tools.every(t => t.name === 'hand_back')) return stuck(options, '')
    const topic = /노션|슬랙|리니어/.exec(prompt)![0]
    await deps.tools.find(t => t.name === 'search_web')!.run({ query: `${topic} 신기능` }, { task: '' })
    options.onStep?.(`search_web: ${topic} 신기능`)
    return stuck(options, topic === '슬랙' ? '추가로 검색하겠습니다.' : '')
  })
  const { card: answer, back, ms } = await w.assign(3)
  expect(ms).toBeGreaterThanOrEqual(700 + CEILING)
  expect(answer).not.toMatch(/못 찾았어요|끝까지 못 봤어요|보던 곳은/)
  for (const [i, [who, topic]] of TEAM.entries()) {
    expect(back.reports[i]).toBeUndefined()
    expect(readCard(answer).fact).toContain(`${who} (${topic} 신기능 조사)`)
    expect(readCard(answer).alike).toBe('timed-out')
  }
  expect(answer).not.toMatch(/추가로 검색|\[출처\]/)
  expect((await w.task()).team!.members.map(m => [m.state, m.unfinished, m.result])).toEqual(TEAM.map(() => ['failed', undefined, PEER_ENDED.failed]))
})
