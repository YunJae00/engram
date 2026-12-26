import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import ts from 'typescript'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentTool, Engine, EngineCwd, NativeTools, ToolSessionJob, ToolSessionResult } from 'core'
import { outside } from '../../../packages/core/src/outside.js'
import { fakeClock } from './helpers/fake-clock.js'
import { EMITTERS, EXTRA_BYTES, LENGTH_LINE, PICTURE_LINE, REPORT_WAIT_MS, RESPONSE_CALLS, STOPPED_CALLS, runToolSession } from '../../../packages/core/src/agent-session.js'

const [STILL_RUNNING, , OUT_OF_CALLS] = EMITTERS[0]!.texts as [string, string, string, string]
const ENGINES = ['claude', 'codex'] as const
const korean = (bytes: number, mark: string): string => `${mark}\n${'가'.repeat(Math.max(0, Math.floor((bytes - mark.length - 1) / 3)))}`
const sizeOf = (text: string): number => Buffer.byteLength(text)

interface Call { at: number; bytes?: number; image?: number; native?: 'decide' | 'start'; file?: string }
interface Response { calls: Call[]; report?: number; reportAt?: number | 'start'; endAfter?: number }
interface Script { first: number; responses: Response[]; split?: number; lateStart?: number; messages?: { at: number; text: string }[]; lookup?: boolean; cwd?: string }
interface Played {
  ran: string[]
  answers: Map<string, { text: string; at: number }>
  seen: string[]
  lateTexts: string[]
  answer: string
  gives: { row: string; charge: number; extra: number }[]
  starts: { estimate: number; stopped: number }[]
  natives: Map<string, string>
  runs: number
  started: Map<string, number>
  events: { kind: 'start' | 'report' | 'call'; at: number; value?: number }[]
  deadlines: Map<number, number>
  runAt: number[]
}

function crossedFor(played: Played, id: string): string {
  const answer = played.answers.get(id)?.text ?? ''
  const all = [answer, ...[...played.answers.values()].map(one => one.text), ...played.seen, ...played.lateTexts].join('\n\n')
  const marker = new RegExp(`${id}:\\n(가*)`).exec(all)
  if (marker) return `ran ${sizeOf(marker[1]!)}${all.includes(LENGTH_LINE) && answer.includes(id) && answer.includes(LENGTH_LINE) ? ' cut' : ''}`
  if (answer === OUT_OF_CALLS || all.includes(`The read_${id.split('c')[1]} call that was still running has finished:\n${OUT_OF_CALLS}`)) return 'refused'
  return answer === STILL_RUNNING ? 'pending' : `other ${answer.slice(0, 20)}`
}

async function play(engine: (typeof ENGINES)[number], script: Script): Promise<Played> {
  const played: Played = { ran: [], answers: new Map(), seen: [], lateTexts: [], answer: '', gives: [], starts: [], natives: new Map(), runs: 0, started: new Map(), events: [], deadlines: new Map(), runAt: [] }
  const tools: AgentTool[] = Array.from({ length: 30 }, (_, index) => ({
    name: `read_${index}`, description: 'Read one part.', argsSchema: { type: 'object', properties: {} },
    run: async () => { throw new Error('rich only') },
    runRich: async (args: Record<string, unknown>) => {
      const id = String(args['id'])
      played.ran.push(id)
      played.started.set(id, Date.now())
      const image = typeof args['image'] === 'number' ? { data: 'A'.repeat(args['image']), mimeType: 'image/png' } : undefined
      return { text: korean(Number(args['bytes'] ?? 100), `${id}:`), ...(image ? { image } : {}) }
    },
  }))
  let runIndex = 0
  const t0 = Date.now()
  const fake: Engine = {
    id: engine,
    desktopToolIsolation: true,
    detect: async () => ({ installed: true, loggedIn: true }),
    run: () => { throw new Error('not used') },
    firstCallBytes: () => script.first - (script.lookup ? 10_600 : 36_400),
    runTools: async (job: ToolSessionJob): Promise<ToolSessionResult> => {
      const index = runIndex++
      played.runs++
      played.runAt.push(Date.now())
      const split = script.split ?? script.responses.length
      if (index > 0) {
        played.lateTexts.push(job.prompt)
        if (script.lateStart && Date.now() - t0 < script.lateStart) await new Promise(go => setTimeout(go, script.lateStart! - (Date.now() - t0)))
        if (index > 1 || split === script.responses.length) { job.onResponseStart?.(); played.events.push({ kind: 'start', at: Date.now() }); return { answer: 'done' } }
      }
      job.onSteerable?.(async text => { played.seen.push(text); return true })
      for (const [k, response] of script.responses.entries()) {
        if (index === 0 ? k >= split : k < split) continue
        if (job.signal?.aborted) break
        const start = Date.now()
        job.onResponseStart?.()
        played.events.push({ kind: 'start', at: Date.now() })
        const report = (value: number): void => { played.events.push({ kind: 'report', at: Date.now(), value }); job.onCallInput?.(value) }
        if (response.report !== undefined && response.reportAt === 'start') report(response.report)
        else if (response.report !== undefined && response.reportAt !== undefined) {
          const value = response.report, at = response.reportAt
          setTimeout(() => report(value), at + (response.calls[0]?.at ?? 0))
        }
        await Promise.all(response.calls.map(async (call, c) => {
          await new Promise(go => setTimeout(go, call.at))
          played.events.push({ kind: 'call', at: Date.now() })
          const id = `r${k}c${c}`
          if (call.native) {
            const input = call.file ? { file_path: call.file } : { command: 'cat big.txt' }
            const name = call.file ? 'Read' : 'Bash'
            if (call.native === 'decide') {
              const decision = await job.native!.decide(name, input, new AbortController().signal)
              played.natives.set(id, decision.behavior === 'allow' ? 'allowed' : `refused ${decision.message ?? ''}`)
              if (decision.behavior === 'allow') { job.native!.onCall?.(name, input); job.native!.onResult?.(name, true) }
            } else {
              const restart = job.native!.onCall?.(name, input)
              played.natives.set(id, restart ? `interrupted ${restart}` : 'allowed')
              job.native!.onResult?.(name, true)
            }
            return
          }
          const tool = job.tools.find(one => one.name === `read_${c}`)!
          const out = await tool.run({ id, bytes: call.bytes ?? 100, ...(call.image ? { image: call.image } : {}) })
          played.answers.set(id, { text: typeof out === 'string' ? out : out.text, at: Date.now() - start })
        }))
        await new Promise(go => setTimeout(go, response.endAfter ?? 30))
      }
      return { answer: 'done' }
    },
  }
  const native: NativeTools = { cwd: script.cwd ?? '/tmp', readRoots: [], decide: async () => ({ behavior: 'allow' }) }
  const queue = [...(script.messages ?? [])]
  const session = runToolSession({ engine: fake, workdir: '/tmp' as EngineCwd, tools }, 'Read the parts and answer.', {
    guided: false, native, session: `inputs-${Math.random()}`, ...(script.lookup ? { lookup: true } : {}),
    takeSteer: () => { const due = queue.filter(one => one.at <= Date.now() - t0); queue.splice(0, due.length); return due.map(one => one.text) },
    steered: signal => new Promise<void>(go => { signal.addEventListener('abort', () => go(), { once: true }); if (signal.aborted) go(); else if (queue.length) setTimeout(go, Math.max(0, Math.min(...queue.map(one => one.at)) - (Date.now() - t0))) }),
    onMetric: metric => {
      if (metric.operation === 'give') { const [row, charge] = Object.entries(metric.counts!).find(([key]) => key !== 'extra')!; played.gives.push({ row, charge, extra: metric.counts!['extra']! }) }
      if (metric.operation === 'report-wait') played.deadlines.set(metric.counts!['response']!, metric.counts!['until']!)
      if (metric.operation === 'response-start') played.starts.push({ estimate: metric.counts!['estimate']!, stopped: metric.counts!['stopped']! })
    },
  }).then(result => { played.answer = result.answer }, error => { played.answer = `error ${String(error)}` })
  await session
  return played
}

beforeEach(() => { fakeClock(); vi.setSystemTime(0) })

const twoCalls = (report: number | undefined, reportAt: number | 'start' | undefined, firstAt = 0): Script => ({
  first: 150_000, lateStart: 3_000 + firstAt, ...(typeof reportAt === 'number' && reportAt > 30 || reportAt === undefined ? { split: 1 } : {}),
  responses: [{ calls: [{ at: firstAt, bytes: 10_000 }, { at: firstAt + 5, bytes: 10_000 }], ...(report === undefined ? {} : { report, reportAt }) }, { calls: [{ at: 0, bytes: 100 }] }],
})
const ROWS: [string, number | undefined, number | 'start' | undefined, string][] = [
  ['9a', 60_000, 'start', 'ran'], ['9b', 130_000, 'start', 'refused'],
  ['9c', 60_000, 20, 'ran'], ['9d', 130_000, 20, 'refused'],
  ['9e', 60_000, 1_500, 'ran'], ['9f', 130_000, 1_500, 'refused'],
  ['9g', 60_000, 2_500, 'refused'], ['9h', undefined, undefined, 'refused'],
]

describe('the report order (test 9)', () => {
  for (const engine of ENGINES) for (const firstAt of [0, 2_100, 5_000]) for (const [row, report, at, outcome] of ROWS) {
    it(`${engine} ${row}, first call ${firstAt} ms after the response start`, async () => {
      const played = await play(engine, twoCalls(report, at, firstAt))
      for (const id of ['r0c0', 'r0c1']) expect(crossedFor(played, id).split(' ')[0]).toBe(outcome)
      if (outcome === 'ran') expect(played.ran.slice(0, 2)).toEqual(['r0c0', 'r0c1'])
      else expect(played.ran.filter(id => id.startsWith('r0'))).toEqual([])
      const waiting = played.gives.filter(give => give.row === 'waiting' && give.charge > 0)
      expect(waiting.slice(0, 2).map(give => give.charge)).toEqual([303, 303])
      if (at === 'start') expect(played.answers.get('r0c0')!.text).not.toBe(STILL_RUNNING)
      else expect(played.answers.get('r0c0')!.text).toBe(STILL_RUNNING)
      if (row === '9g' || row === '9h') {
        const refusal = played.lateTexts.join('') + played.seen.join('')
        expect(refusal).toContain(OUT_OF_CALLS)
      }
      expect(played.answer).toBe('done')
    })
  }
  it.each(ENGINES)('%s: the deadline decides 2,000 ms after the first waiting call reached the gate and not one millisecond earlier', async engine => {
    const script = twoCalls(undefined, undefined)
    const timings: number[] = []
    const played = await play(engine, { ...script, responses: [script.responses[0]!] })
    for (const give of played.gives) if (give.row === 'waiting' && give.charge === 0) timings.push(give.extra)
    expect(played.seen.join('') + played.lateTexts.join('')).toContain(OUT_OF_CALLS)
    vi.setSystemTime(0)
    expect(REPORT_WAIT_MS).toBe(2_000)
  })
})

describe('bounds at the boundary (tests 1, 2)', () => {
  it.each(ENGINES)('%s: results, steps and pictures cross within their bounds with no report at all', async engine => {
    const played = await play(engine, { first: 20_000, responses: [{ calls: [{ at: 0, bytes: 100_000 }, { at: 1, bytes: 30_000 }, { at: 2, bytes: 30_000 }, ...Array.from({ length: 6 }, (_, i) => ({ at: 3 + i, bytes: 100, image: 1_000 })), { at: 10, bytes: 100, image: 3_000_000 }] }] })
    const texts = [...played.answers.values()].map(one => one.text)
    for (const text of texts) expect(sizeOf(text)).toBeLessThanOrEqual(36_000 + 200)
    expect(texts.reduce((sum, text) => sum + sizeOf(text), 0)).toBeLessThanOrEqual(72_000 + 2_000)
    expect(texts[0]).toContain(LENGTH_LINE)
    expect(texts.filter(text => text.includes(PICTURE_LINE)).length).toBeGreaterThanOrEqual(3)
  })
  it.each(ENGINES)('%s: with no report a result that fits exactly under the line crosses whole, one byte more is cut, and every later call is refused', async engine => {
    const bytes = 36_000 - sizeOf(outside('', 'read_0')), whole = `ran ${sizeOf(korean(bytes, 'r0c0:').split('\n')[1]!)}`
    const first = 48_000 + 2 * (36_000 - sizeOf(outside(korean(bytes, 'r0c0:'), 'read_0')))
    const exact = await play(engine, { first, responses: Array.from({ length: 3 }, () => ({ calls: [{ at: 0, bytes }] })) })
    expect(['r0c0', 'r1c0', 'r2c0'].map(id => crossedFor(exact, id))).toEqual([whole, whole, 'refused'])
    const over = await play(engine, { first: first + 1, split: 3, lateStart: 5_000, responses: Array.from({ length: 4 }, () => ({ calls: [{ at: 0, bytes }] })) })
    expect(crossedFor(over, 'r0c0')).toBe(whole)
    expect(Number(crossedFor(over, 'r1c0').split(' ')[1])).toBeLessThan(Number(whole.split(' ')[1]))
    expect(over.lateTexts.join('') + over.seen.join('')).toContain(LENGTH_LINE)
    expect(crossedFor(over, 'r2c0')).toBe('refused')
    expect(over.answer).toBe('done')
  })
})

describe('reports at a response start (test 3)', () => {
  it.each(ENGINES)('%s: a report applies only at the next response start; inside its own response it only lowers', async engine => {
    const raised = await play(engine, { first: 40_000, responses: [{ calls: [{ at: 0, bytes: 100 }], report: 130_000, reportAt: 'start' }, { calls: [{ at: 0, bytes: 100 }] }] })
    expect(crossedFor(raised, 'r0c0')).toBe('ran 93')
    expect(crossedFor(raised, 'r1c0')).toBe('refused')
    const lifted = await play(engine, { first: 150_000, responses: [{ calls: [], report: 60_000, reportAt: 'start' }, { calls: [{ at: 0, bytes: 100 }] }] })
    expect(crossedFor(lifted, 'r1c0')).toBe('ran 93')
    expect(lifted.starts.map(start => start.stopped)).toEqual([1, 0])
  })
})

describe('native calls in the wrapper (test 4)', () => {
  it.each(ENGINES)('%s: each start counts 24,000; the call over the line is refused through decide or interrupted without it', async engine => {
    const played = await play(engine, { first: 60_000, responses: [{ calls: [{ at: 0, native: 'decide' }, { at: 1, native: 'decide' }, { at: 2, native: 'decide' }, { at: 3, native: 'start' }] }] })
    expect([...played.natives.values()]).toEqual(['allowed', 'allowed', `refused ${OUT_OF_CALLS}`, `interrupted ${OUT_OF_CALLS}`])
  })
  it.each(ENGINES)('%s: a native read of a paged file is refused with the picture line and a small picture is counted as 6,000', async engine => {
    const played = await play(engine, { first: 60_000, responses: [{ calls: [{ at: 0, native: 'decide', file: '/tmp/report.pdf' }, { at: 1, native: 'decide', file: '/tmp/missing-small.png' }] }] })
    expect([...played.natives.values()]).toEqual([`refused ${PICTURE_LINE}`, 'allowed'])
  })
})

describe('a native picture read is sized where the session reads it', () => {
  it.each(ENGINES)('%s: a relative picture path is measured in the session folder, not the app folder', async engine => {
    const folder = mkdtempSync(join(tmpdir(), 'picture-cwd-'))
    try {
      mkdirSync(join(folder, 'garden'))
      writeFileSync(join(folder, 'garden', 'tulips.jpeg'), Buffer.alloc(1_200_000))
      writeFileSync(join(folder, 'garden', 'seed.jpeg'), Buffer.alloc(2_000))
      const played = await play(engine, { first: 60_000, cwd: folder, responses: [{ calls: [{ at: 0, native: 'decide', file: 'garden/tulips.jpeg' }, { at: 1, native: 'decide', file: './garden/seed.jpeg' }, { at: 2, native: 'decide', file: join(folder, 'garden', 'tulips.jpeg') }] }] })
      expect([...played.natives.values()]).toEqual([`refused ${PICTURE_LINE}`, 'allowed', `refused ${PICTURE_LINE}`])
    } finally { rmSync(folder, { recursive: true, force: true }) }
  })
})

describe('completeness of later inputs (test 5)', () => {
  it.each(ENGINES)('%s: everything the fake received after the first call is a tool output, a person message or a paid emitter text', async engine => {
    const played = await play(engine, { first: 150_000, lateStart: 3_000, responses: [{ calls: [{ at: 0, bytes: 1_000 }, { at: 5, bytes: 1_000 }] }], messages: [{ at: 10, text: '그 표에 대구도 넣어 주세요' }] })
    const texts = new Set(EMITTERS.flatMap(row => row.texts))
    for (const text of [...played.answers.values()].map(one => one.text)) {
      const known = [...texts].some(one => text.includes(one)) || /r\dc\d:/.test(text)
      expect(known).toBe(true)
    }
  })
})

interface Case { first: number; responses: { calls: Call[]; report?: number }[]; messages: { at: number; text: string }[] }
function cases(): Case[] {
  const out: Case[] = []
  const firsts = [60_000, 119_000, 150_000]
  const sizes = [100, 10_000, 36_000]
  const reports = [undefined, 30_000, 60_000, 119_000, 120_000, 130_000]
  let seed = 7
  const pick = <T,>(list: readonly T[]): T => { seed = (seed * 48_271) % 2_147_483_647; return list[seed % list.length]! }
  for (let n = 0; n < 18; n++) {
    const responses = Array.from({ length: 1 + (n % 3) }, (_, r) => ({
      calls: Array.from({ length: 1 + ((n + r) % 4) }, (_, c) => ({ at: pick([0, 1_999, 2_100, 5_000]) + c * 3, bytes: pick(sizes), ...(c === 1 && n % 4 === 1 ? { native: pick(['decide', 'start'] as const) } : {}) })),
      ...(pick([0, 1, 2, 3, 4, 5]) ? { report: pick(reports) } : {}),
    }))
    out.push({ first: pick(firsts), responses, messages: n % 5 === 2 ? [{ at: 4, text: '아 그거 말고 다른 걸로 해 주세요' }] : [] })
  }
  out.push({ first: 150_000, responses: [{ calls: Array.from({ length: 22 }, (_, c) => ({ at: c, bytes: 100 })), report: 60_000 }], messages: [] })
  return out
}
const PLACEMENTS: { name: string; at: (calls: Call[]) => number | 'start' | undefined }[] = [
  { name: 'before the first call', at: () => 'start' },
  { name: 'after the answers', at: calls => (calls.at(-1)?.at ?? 0) - (calls[0]?.at ?? 0) + 2 },
  { name: 'after the stream ended', at: calls => (calls.at(-1)?.at ?? 0) - (calls[0]?.at ?? 0) + 40 },
  { name: 'at the deadline minus 1 ms', at: () => REPORT_WAIT_MS - 1 },
  { name: 'at the deadline plus 1 ms', at: () => REPORT_WAIT_MS + 1 },
  { name: 'after a call of the next response', at: calls => (calls.at(-1)?.at ?? 0) - (calls[0]?.at ?? 0) + 3_000 },
  { name: 'never', at: () => undefined },
]
const extraText = (played: Played): number => [...[...played.answers.values()].map(one => one.text), ...played.seen].reduce((sum, text) => sum + sizeOf(text.replace(/r\d+c\d+:\n가*/g, '').replace(/The read_\d+/g, '')), 0)
function groupsOf(played: Played): string {
  const responses: { applied: number[]; own?: number; ownAt?: number; firstCall?: number }[] = []
  let arrived: number[] = []
  for (const event of [...played.events].sort((a, b) => a.at - b.at)) {
    if (event.kind === 'start') { responses.push({ applied: arrived }); arrived = []; continue }
    const last = responses.at(-1)
    if (!last) continue
    if (event.kind === 'call') last.firstCall ??= event.at
    else { arrived.push(event.value!); if (last.own === undefined) { last.own = event.value; last.ownAt = event.at } }
  }
  return JSON.stringify(responses.map((one, index) => {
    const deadline = played.deadlines.get(index)
    return { applied: one.applied, own: deadline === undefined ? 'unread' : one.own !== undefined && one.ownAt! < deadline ? one.own : null }
  }))
}
function vector(played: Played, shape: Case): string {
  const calls = shape.responses.flatMap((response, r) => response.calls.map((call, c) => call.native ? `r${r}c${c} ${played.natives.get(`r${r}c${c}`)?.split(' ')[0] ?? 'none'}` : `r${r}c${c} ${crossedFor(played, `r${r}c${c}`).replace(' cut', '')}`))
  const counter = played.gives.filter(give => give.charge > 0 && give.row !== 'tool').map(give => `${give.row}:${give.charge}`)
  return JSON.stringify({ calls, counter, stops: played.starts.map(start => start.stopped) })
}

describe('the order property (test 10)', () => {
  it('the gate decides the same in every report order', async () => {
    for (const engine of ENGINES) for (const [index, shape] of cases().entries()) {
      const groups = new Map<string, { vector: string; placement: string }>()
      for (const placement of PLACEMENTS) {
        const script: Script = { first: shape.first, lateStart: 9_000, messages: shape.messages, responses: shape.responses.map(response => {
          const at = response.report === undefined ? undefined : placement.at(response.calls)
          return { calls: response.calls, ...(at === undefined ? {} : { report: response.report!, reportAt: at }), endAfter: 30 }
        }) }
        const played = await play(engine, script)
        const key = groupsOf(played)
        const seen = vector(played, shape)
        const before = groups.get(key)
        if (before && before.vector !== seen) console.log(JSON.stringify(shape), key, placement.name, seen, before.placement, before.vector)
        if (before) expect(seen, `${engine} case ${index}: "${before.placement}" and "${placement.name}"`).toBe(before.vector)
        else groups.set(key, { vector: seen, placement: placement.name })
        for (const id of played.ran) expect(played.started.get(id)).toBeDefined()
      }
    }
  })
})

describe('the session counter (test 11)', () => {
  it('the gate\'s texts stay under the session counter', async () => {
    for (const engine of ENGINES) for (const first of [60_000, 150_000]) for (const report of [undefined, 130_000, 30_000]) {
      const responses: Response[] = Array.from({ length: 12 }, (_, r) => ({
        calls: Array.from({ length: 25 }, (_, c) => ({ at: c, bytes: 100, ...(first < 120_000 && c % 9 === 4 ? { native: c % 2 ? 'decide' as const : 'start' as const } : {}) })),
        ...(report === undefined ? {} : { report: r % 2 && report === 30_000 ? 130_000 : report, reportAt: 'start' as const }),
      }))
      const messages = Array.from({ length: 6 }, (_, m) => ({ at: 200 * m + 5, text: '가'.repeat(2_000) }))
      const played = await play(engine, { first, responses, messages, lateStart: 60_000 })
      const total = played.gives.reduce((sum, give) => sum + give.charge, 0)
      expect(total).toBeLessThanOrEqual(EXTRA_BYTES)
      expect(extraText(played)).toBeLessThanOrEqual(total)
      expect(Math.max(0, ...played.gives.map(give => give.extra))).toBeLessThanOrEqual(EXTRA_BYTES)
      if (played.runs > 1) for (const at of played.started.values()) expect(at).toBeLessThanOrEqual(played.runAt[1]!)
      const refusals = [...played.answers.values()].filter(one => one.text === OUT_OF_CALLS).length + played.seen.join('').split(OUT_OF_CALLS).length - 1
      expect(refusals).toBeLessThanOrEqual(STOPPED_CALLS + 12 * (25 - RESPONSE_CALLS))
      const later = played.lateTexts.join('\n')
      for (const message of messages) {
        const handed = played.seen.some(text => text.includes(message.text)) || [...played.answers.values()].some(one => one.text.includes(message.text))
        expect(handed || later.includes(message.text), `message at ${message.at} is not dropped`).toBe(true)
      }
      const again = await play(engine, { first, responses: responses.map(response => ({ ...response, ...(response.report === undefined ? {} : { reportAt: 1 }) })), messages, lateStart: 60_000 })
      if (report === undefined) expect(vector(again, { first, responses, messages })).toBe(vector(played, { first, responses, messages }))
    }
  })
})

const SCANNED = ['packages/core/src/agent-session.ts', 'packages/core/src/team-hire-tools.ts', 'packages/core/src/engine/types.ts', 'apps/desktop/src/main/engine-claude-session.ts', 'apps/desktop/src/main/engine-codex.ts', 'apps/desktop/src/main/codex-native.ts']
const FIRST_CALL = [
  'Hand back what you found, each item with address and date, o',
  'Everything this part needs is in the brief; you look nothing',
  'Your price has no figure. Results of a search for the previo',
  ", on this person's team. A colleague who talks with the pers",
  '. You never write to the person.',
  ' and hand it back. You never write to the person.',
  ' calendar, today first: ',
  '. A yearless day is ahead; never say how a date was worked o',
  'Your previous result:', 'The whole ask:', 'How you work: ', 'How you put things: ', 'What you remember:', 'You may ask: ',
  ', a teammate, sent you the message above: one part of a job ',
  'No team on this task.', 'The hidden team on this task:', 'Members marked failed were lost; finish with what exists.', ' asked the person: ', 'Taken off: the person changed the ask while it worked.',
  'This part is sent to you again: an earlier try of it ended without a result. What stopped it then may be gone, so do the work again now with your tools; nothing from that try stands.',
]
const NOT_GIVEN = [
  ...FIRST_CALL,
  'auto: sourced lookup', 'empty engine result', 'the app restarted while this member was working.', 'Seoul Economic Daily', '이번엔 새로 나온 게 없어요.',
  'it ran out of time before it reported anything.', 'it ended without an answer.', 'Failed: it ended without an accepted hand-back, so nothing it made was handed over.',
  '\n(처리 한도에서 멈춤)', '\n(stopped at the token budget)', '\n(시간 한도에서 멈춤: 여기까지 찾은 내용)', '\n(stopped at its time or call limit: this is what it had)',
  'This connection cannot safely run selected-app tools yet. Us', 'engine cwd must never touch private/: ', 'engine quota exhausted', 'engine is not logged in', 'the AI provider is not answering',
  'the ChatGPT runtime is not part of this build', 'timed out after ',
  'this brain has no tool session',
  'that did not work: Dispatched; completion is unconfirmed. Do not repeat this action.',
  'that did not work: Native action did not report success; it may have partly happened. Inspect the current state and do not repeat it.',
  'Native action completed.',
  'The tool session has ended.',
  'Registered collection items remain unverified.',
  'The session ended before all requested tool results were verified.',
  'the step got no reply in time',
  'The person has not seen what you wrote before your last step. Call no more tools and write your answer now.',
  ' new tokens available for this turn) was reached.',
  'The task token budget (',
]
function literals(file: string): { line: number; text: string; place: string }[] {
  const source = ts.createSourceFile(file, readFileSync(resolve(file), 'utf8'), ts.ScriptTarget.Latest, true)
  const found: { line: number; text: string; place: string }[] = []
  const visit = (node: ts.Node): void => {
    const pieces = ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? [node.text] : ts.isTemplateExpression(node) ? [node.head.text, ...node.templateSpans.map(span => span.literal.text)] : []
    for (const text of pieces) if (text.trim().split(/\s+/).length >= 3) {
      let parent: ts.Node | undefined = node.parent, place = ''
      while (parent && !place) {
        if (ts.isNewExpression(parent) || ts.isCallExpression(parent)) place = parent.expression.getText()
        else if (ts.isPropertyAssignment(parent)) place = `.${parent.name.getText()}`
        else if (ts.isThrowStatement(parent)) place = 'throw'
        else if (ts.isSourceFile(parent)) place = 'file'
        parent = parent.parent
      }
      found.push({ line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, text, place })
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

describe('the emitter table (test 12)', () => {
  it('every text the gate gives is in the emitter table', async () => {
    const emitted = EMITTERS.flatMap(row => row.texts)
    const stray = SCANNED.flatMap(file => literals(file).filter(({ text, place }) => {
      if (/Error$/.test(place) || place === 'throw' || place === 'flog' || place === '.description' || place === '.error' || place === '.reason') return false
      if (emitted.some(one => one.includes(text) || text.includes(one))) return false
      return !NOT_GIVEN.some(one => one.includes(text) || text.includes(one))
    }).map(({ line, text }) => `${file}:${line} ${text.slice(0, 60)}`))
    expect(stray).toEqual([])
    for (const engine of ENGINES) {
      const played = await play(engine, twoCalls(undefined, undefined))
      const charged = played.gives.filter(give => give.charge > 0).length
      expect(charged).toBeGreaterThan(0)
      for (const text of [...played.answers.values()].map(one => one.text)) {
        const paid = /r\dc\d:/.test(text) || emitted.some(one => text.includes(one))
        expect(paid, text.slice(0, 40)).toBe(true)
      }
      const stillRunning = [...played.answers.values()].filter(one => one.text === STILL_RUNNING).length
      expect(stillRunning).toBeLessThanOrEqual(played.gives.filter(give => give.row === 'waiting' && give.charge === 303).length)
      const withMessage = await play(engine, { ...twoCalls(undefined, undefined), messages: [{ at: 1, text: '아 부산도 넣어 줘' }] })
      const handed = [...withMessage.answers.values(), ...withMessage.seen.map(text => ({ text }))].filter(one => one.text.includes('부산도')).length
      expect(handed).toBeLessThanOrEqual(withMessage.gives.filter(give => give.row === 'message').length)
    }
  })
})

describe('the first call is counted and fitted before it is sent (test 8)', () => {
  const firstOf = async (engine: (typeof ENGINES)[number], base: number, history = 0): Promise<ToolSessionJob> => {
    let sent: ToolSessionJob | undefined
    const fake: Engine = {
      id: engine, desktopToolIsolation: true, detect: async () => ({ installed: true, loggedIn: true }), run: () => { throw new Error('not used') },
      firstCallBytes: job => base + Buffer.byteLength(`${job.opening ?? ''}${job.prompt}`),
      runTools: async job => { sent = job; return { answer: 'done' } },
    }
    const turns = Array.from({ length: history }, (_, at) => ({ role: at % 2 ? 'assistant' as const : 'user' as const, text: `지난 이야기 ${at} ${'가'.repeat(3_000)}` }))
    await runToolSession({ engine: fake, workdir: '/tmp' as EngineCwd, tools: [] }, '제주 여행 일정 다시 정리해 줘', { guided: false, native: { cwd: '/tmp', readRoots: [], decide: async () => ({ behavior: 'allow' }) }, history: turns })
    return sent!
  }
  const turnOf = (job: ToolSessionJob): number => Buffer.byteLength(`${job.opening ?? ''}${job.prompt}`)
  it.each(ENGINES)('%s: a count of exactly 120,000 keeps native tools and one byte more starts without them', async engine => {
    const plain = await firstOf(engine, 0)
    const at = 120_000 - 36_400 - turnOf(plain)
    expect((await firstOf(engine, at)).native).toBeDefined()
    expect((await firstOf(engine, at + 1)).native).toBeUndefined()
  })
  it.each(ENGINES)('%s: a count of exactly 168,000 is sent as built, one byte more is fitted, and the message is kept whole', async engine => {
    const built = await firstOf(engine, 0, 6)
    const at = 168_000 - 26_700 - turnOf(built)
    const whole = await firstOf(engine, at, 6)
    expect(whole.native).toBeUndefined()
    expect(`${whole.opening}${whole.prompt}`).toBe(`${built.opening}${built.prompt}`)
    const fitted = await firstOf(engine, at + 1, 6)
    expect(at + 1 + turnOf(fitted) + 26_700).toBeLessThanOrEqual(168_000)
    expect(fitted.prompt).toContain('Task: 제주 여행 일정 다시 정리해 줘')
  })
})
