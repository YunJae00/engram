import { beforeEach, expect, it, vi } from 'vitest'
import { HAND_BACK_MS, LATE_CEILING_MS, TEAM_ANSWER_MS, type AgentTool } from 'core'
import { readFileSync } from 'node:fs'
import { partWrote, peerWork } from '../src/main/part-tools.js'
import { inCallerSlot, WorkerPool } from '../src/main/worker-pool.js'

const rows = (query: string): string => `results for "${query}" at https://search.example/?q=${encodeURIComponent(query)}:\n- 결과 — https://a.example/1 — 요약 — 12월 17일`
const reader = (name: string, seen: string[]): AgentTool => ({ name, effect: 'read', acts: false, description: '', argsSchema: {}, run: async args => { seen.push(String(args['query'] ?? args['url'] ?? '')); return rows(String(args['query'] ?? 'page')) } })

beforeEach(() => { vi.useFakeTimers() })

function work(brief: string, window: number, seen: string[]) {
  const peer = { at: 'j1/p1', from: { id: 'a', name: '지우' }, part: { brief, lookup: true as const }, goal: brief, language: 'Korean', board: '', window, hop: 1 }
  return peerWork(peer, [reader('search_web', seen), reader('open_page', seen)], [])
}

it.each([
  ['내일 아침 부산행 KTX 첫차 시간 알아봐 줘', 0],
  ['테슬라 오늘 종가 찾아봐 줘', TEAM_ANSWER_MS],
])('a part that waited for a free slot long past the job\'s due still runs its first lookup and is told to keep looking (%s)', async (brief, waited) => {
  const seen: string[] = []
  const part = work(brief, TEAM_ANSWER_MS, seen)
  await vi.advanceTimersByTimeAsync(waited + 60_000)
  part.begin()
  const search = part.tools.find(tool => tool.name === 'search_web')!
  const out = await search.run({ query: brief }, { task: brief })
  expect(seen).toEqual([brief, 'https://a.example/1'])
  expect(part.limits.finishNow?.aborted).toBe(false)
  expect(out).toContain('https://a.example/1')
  const back = part.tools.find(tool => tool.name === 'hand_back')!
  expect(JSON.parse(await back.run({ items: [], status: 'nothing' }, { task: brief }))).toMatchObject({ accepted: false, keepLooking: true })
  part.end()
})

it('the time a part has is counted from when its bot starts on it, and it is told to finish one hand-back before that time is up', async () => {
  const seen: string[] = []
  const part = work('제주 렌터카 가격 비교해 줘', 2 * TEAM_ANSWER_MS, seen)
  await vi.advanceTimersByTimeAsync(TEAM_ANSWER_MS)
  part.begin()
  await vi.advanceTimersByTimeAsync(TEAM_ANSWER_MS)
  await part.tools.find(tool => tool.name === 'search_web')!.run({ query: '제주 렌터카' }, { task: '' })
  expect(part.limits.finishNow?.aborted).toBe(false)
  expect(part.timedOut()).toBe(false)
  await vi.advanceTimersByTimeAsync(TEAM_ANSWER_MS - HAND_BACK_MS - 1)
  expect(part.limits.finishNow?.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(part.limits.finishNow?.aborted).toBe(true)
  expect(part.handed.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(HAND_BACK_MS + LATE_CEILING_MS - 1)
  expect(part.handed.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(part.handed.aborted).toBe(true)
  expect(part.timedOut()).toBe(true)
  part.end()
})

it('four parts sent at once, the last taken from the queue of its busy bot long after the job was due, each hands back what it read instead of running out of time empty', async () => {
  const briefs = ['리스본 3월 초 왕복 항공권 최저가 알아봐 줘', '하노이 3월 초 왕복 항공권 최저가 알아봐 줘', '시드니 3월 초 왕복 항공권 최저가 알아봐 줘', '밴쿠버 3월 초 왕복 항공권 최저가 알아봐 줘']
  const parts = briefs.slice(0, 3).map(brief => ({ brief, part: work(brief, TEAM_ANSWER_MS, []) }))
  const lookUp = async ({ brief, part }: (typeof parts)[number]) => { part.begin(); await part.tools.find(tool => tool.name === 'search_web')!.run({ query: brief }, { task: brief }) }
  const close = async ({ brief, part }: (typeof parts)[number]) => {
    expect(part.limits.finishNow?.aborted, brief).toBe(true)
    expect(part.handed.aborted, brief).toBe(false)
    expect(part.cut(), brief).toBe(true)
    const back = part.tools.find(tool => tool.name === 'hand_back')!
    expect(JSON.parse(await back.run({ items: [{ text: `${brief.split(' ')[0]} 왕복 최저가 정보`, sources: ['https://a.example/1'] }], status: 'partial' }, { task: brief }))).toMatchObject({ accepted: true })
    expect(part.handed.aborted, brief).toBe(true)
    part.end()
    expect(part.cut(), brief).toBe(false)
    expect(part.timedOut(), brief).toBe(false)
    expect(part.back()?.items, brief).toHaveLength(1)
  }
  for (const one of parts.slice(0, 3)) await lookUp(one)
  await vi.advanceTimersByTimeAsync(TEAM_ANSWER_MS - HAND_BACK_MS)
  for (const one of parts.slice(0, 3)) await close(one)
  await vi.advanceTimersByTimeAsync(5 * TEAM_ANSWER_MS)
  parts.push({ brief: briefs[3]!, part: work(briefs[3]!, TEAM_ANSWER_MS, []) })
  await vi.advanceTimersByTimeAsync(5_000)
  expect(parts[3]!.part.timedOut()).toBe(false)
  await lookUp(parts[3]!)
  await vi.advanceTimersByTimeAsync(TEAM_ANSWER_MS - HAND_BACK_MS)
  await close(parts[3]!)
})

it('a part cut for time that answers in plain words keeps those words, and an empty answer after the cut is no result', () => {
  const words = { answer: '빵집은 아침 7시에 열어요. [가게 안내](https://bakery.example/hours)' }, first = { answer: '우체국은 6시에 닫아요.' }
  expect(partWrote(words, true)).toBe(words)
  expect(partWrote({ answer: '  ' }, true)).toBeUndefined()
  expect(partWrote(undefined, true)).toBeUndefined()
  expect(partWrote(first, false)).toBe(first)
})

it('a part cut for time finishes in its own turn: no second answer is started for it, so it waits behind no other bot for a free worker', async () => {
  const pool = new WorkerPool({ base: 1, sample: async () => ({ freePct: 80, swapGrowthBytes: 0, cpuBusyPct: 10 }), log: () => undefined })
  const held = await pool.acquire()
  let queued = false
  void pool.lease().then(() => { queued = true })
  const own = await inCallerSlot(() => pool.lease())
  expect(own).not.toBeNull()
  expect(queued).toBe(false)
  own!.end()
  held!()
  pool.stop()
  for (const file of ['ipc.ts', 'runner.ts']) {
    const source = readFileSync(new URL(`../src/main/${file}`, import.meta.url), 'utf8')
    expect(source).not.toMatch(/closing\.prompt|\.last\(\)|inCallerSlot/)
    expect(source.match(/partWrote\(/g)).toHaveLength(1)
  }
})
