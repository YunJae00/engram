import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it, vi } from 'vitest'
import { continuationPrompt, createBot, createTask, lateShown, listTasks, TEAM_ANSWER_MS, updateTask, type AgentTool, type VaultPaths } from 'core'
import { teamRunner, type TurnKit } from '../src/main/team-runner.js'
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
  const team = teamRunner({ paths, askFor: () => undefined, waitingForPerson: () => false, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, run, answerMs: 700 })
  const kit: TurnKit = { engine: {} as TurnKit['engine'], workdir: {} as TurnKit['workdir'], guided: false, said: () => '', toolsFor: async lane => [...team.tools(lane, kit, () => undefined), search] }
  const reported: number[] = []
  team.reportTo(() => { reported.push(Date.now()) })
  const task = async () => (await listTasks(paths)).find(t => t.id === created.id)!
  const assign = async () => {
    const tool = team.tools('bot-b1', kit, () => undefined).find(t => t.name === 'assign')!
    const args = { ask: '경쟁사 3곳(노션, 슬랙, 리니어) 신기능', parts: TEAM.map(([who, topic]) => ({ who, brief: `${topic} 신기능 조사` })) }
    const began = Date.now(), started = JSON.parse(await tool.run(args, { task: '' })) as { started: { who: string; part: string }[] }
    expect(tool.closes).toBeUndefined()
    expect(started.started).toEqual(TEAM.map(([who, topic]) => ({ who, part: `${topic} 신기능` })))
    await updateTask(paths, created.id, t => { t.state = 'waiting' })
    await vi.waitFor(() => expect(reported).toHaveLength(1))
    const card = continuationPrompt(await task(), 'report')
    const late = async () => {
      await updateTask(paths, created.id, lateShown)
      await vi.waitFor(() => expect(reported).toHaveLength(2))
      const card = continuationPrompt(await task(), 'report')
      return { card, back: { reports: handed(card) } }
    }
    return { card, back: { reports: handed(card) }, ms: reported[0]! - began, late }
  }
  return { assign, task }
}
const handed = (card: string): CardPart[] => readCard(card).parts
const TEAM = [['지민', '노션'], ['서연', '슬랙'], ['도윤', '리니어']] as const
const stuck = (options: NonNullable<Parameters<Run>[2]>, draft: string) => new Promise<never>((_, reject) => {
  options.onToken?.(draft); options.onProgress?.()
  const gap = Math.max(1, Math.floor(25_000 * (700 / 28_000) / 2))
  let beat: ReturnType<typeof setTimeout> | undefined
  const pulse = (): void => { options.onProgress?.(); beat = setTimeout(pulse, gap) }
  pulse()
  options.signal!.addEventListener('abort', () => { clearTimeout(beat); reject(new Error('aborted')) })
})

it('every agent near its time limit is asked to hand back now with the hand-back tool alone, and the lead gets its own words and the page it gives, with no check turn after', async () => {
  const parts = new Map<string, string>()
  const w = await world(async (deps, prompt, options = {}) => {
    options.onStart?.()
    const topic = /노션|슬랙|리니어/.exec(prompt)?.[0] ?? parts.get(options.session!)!
    const words = `${topic}이 AI 요약 기능을 냈어요.`
    if (parts.has(options.session!)) {
      expect(deps.tools.map(t => t.name)).toEqual(['hand_back'])
      await deps.tools[0]!.run({ items: [{ text: words, sources: [address(`${topic} 신기능`)] }], status: 'done' }, { task: '' })
      return { answer: '', steps: [], fellBack: false }
    }
    parts.set(options.session!, topic)
    await deps.tools.find(t => t.name === 'search_web')!.run({ query: `${topic} 신기능` }, { task: '' })
    options.onStep?.(`search_web: ${topic} 신기능`)
    return stuck(options, words)
  })
  const { card: answer, back, ms } = await w.assign()
  expect(ms).toBeLessThan(2_000)
  expect(back.reports.map(one => [one.who, one.part, one.state])).toEqual(TEAM.map(([who]) => [who, undefined, 'done']))
  for (const [i, [, topic]] of TEAM.entries()) {
    expect(back.reports[i]!.result).toBe(`${topic}이 AI 요약 기능을 냈어요.`)
    expect(back.reports[i]!.sources).toEqual([address(`${topic} 신기능`)])
  }
  expect(answer).not.toContain('[네이버 검색](')
  expect(answer).toContain('finding and source link')
  expect((await w.task()).team!.members.map(m => m.sources)).toEqual(back.reports.map(one => one.sources))
  expect(TEAM_ANSWER_MS).toBe(28_000)
})

it('agents that reached no page get no empty result step at the due; the one result step says each ended without a result, with no address, and that nothing is running, and that hand-back is not re-checked either', async () => {
  const w = await world(async (_deps, _prompt, options = {}) => { options.onStart?.(); return stuck(options, '') }, query => `the search for "${query}" did not run: the results page could not be loaded (offline).`)
  const { card: answer, back, ms } = await w.assign()
  expect(ms).toBeGreaterThanOrEqual(700)
  expect(back.reports.map(one => [one.who, one.state, one.sources])).toEqual(TEAM.map(([who]) => [who, 'ended:timed-out', undefined]))
  expect(readCard(answer).fact).toMatch(/^No part is running; nothing more will arrive\./)
  expect(answer).not.toMatch(/https?:/)
  expect(answer).not.toContain('이번엔 못 찾았어요')
  expect(answer).toContain('its name, finding and source link. Never mention internal work units')
})

it('c4: agents stopped before they handed anything back are unfinished, with no row and none of their drafts written for them', async () => {
  const w = await world(async (deps, prompt, options = {}) => {
    options.onStart?.()
    const topic = /노션|슬랙|리니어/.exec(prompt)![0]
    await deps.tools.find(t => t.name === 'search_web')!.run({ query: `${topic} 신기능` }, { task: '' })
    options.onStep?.(`search_web: ${topic} 신기능`)
    return stuck(options, topic === '슬랙' ? '추가로 검색하겠습니다.' : '')
  })
  const { card: answer, back } = await w.assign()
  expect(answer).not.toMatch(/못 찾았어요|끝까지 못 봤어요|보던 곳은/)
  for (const [i, [who, topic]] of TEAM.entries()) {
    expect(back.reports[i]).toEqual({ who, part: `${topic} 신기능`, state: 'ended:timed-out' })
  }
  expect(answer).not.toMatch(/추가로 검색|\[출처\]/)
  expect((await w.task()).team!.members.map(m => [m.state, m.unfinished, m.result])).toEqual([['done', true, undefined], ['done', true, undefined], ['done', true, undefined]])
})
