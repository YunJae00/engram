import { classifyEngineError, parseRetryAfterMs, type EngineErrorKind } from './classify.js'
import type { ToolSessionJob, ToolSessionResult } from './types.js'

export const OPENINGS_AT_ONCE = 3
export const RATE_TRIES = 4
export const RATE_FIRST_WAIT_MS = 2_000
export const RATE_LONGEST_WAIT_MS = 20_000
export const OPENING_HOLD_MS = 8_000

interface Lane { opening: number; waiting: (() => void)[]; until: number }
const lanes = new Map<string, Lane>()
const laneOf = (id: string): Lane => { let lane = lanes.get(id); if (!lane) { lane = { opening: 0, waiting: [], until: 0 }; lanes.set(id, lane) } return lane }

export function rateWait(error: string, kind: EngineErrorKind | undefined, attempt: number): number | undefined {
  if ((kind ?? classifyEngineError(error)) !== 'rate' || attempt >= RATE_TRIES) return undefined
  const wait = parseRetryAfterMs(error) ?? RATE_FIRST_WAIT_MS * 2 ** (attempt - 1)
  return wait > RATE_LONGEST_WAIT_MS ? undefined : wait
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((go, fail) => {
    const done = () => { signal?.removeEventListener('abort', stop); go() }
    const timer = setTimeout(done, ms)
    const stop = () => { clearTimeout(timer); fail(signal?.reason ?? new Error('canceled')) }
    if (signal?.aborted) stop()
    else signal?.addEventListener('abort', stop, { once: true })
  })
}

async function enter(lane: Lane, signal?: AbortSignal): Promise<void> {
  for (;;) {
    signal?.throwIfAborted()
    const rest = lane.until - Date.now()
    if (rest > 0) { await pause(rest, signal); continue }
    if (lane.opening < OPENINGS_AT_ONCE) { lane.opening++; return }
    await new Promise<void>(go => {
      const wake = (): void => { signal?.removeEventListener('abort', quit); go() }
      const quit = (): void => { const at = lane.waiting.indexOf(wake); if (at >= 0) lane.waiting.splice(at, 1); go() }
      lane.waiting.push(wake)
      signal?.addEventListener('abort', quit, { once: true })
    })
  }
}

function leave(lane: Lane): void {
  lane.opening--
  lane.waiting.shift()?.()
}

export function pacedTools(vendor: string, runTools: (job: ToolSessionJob) => Promise<ToolSessionResult>): (job: ToolSessionJob) => Promise<ToolSessionResult> {
  const lane = laneOf(vendor)
  return async job => {
    for (let attempt = 1; ; attempt++) {
      try { await enter(lane, job.signal) } catch { return { answer: '', error: 'canceled' } }
      let opened = true, acted = false
      const open = (): void => { if (opened) { opened = false; clearTimeout(held); job.signal?.removeEventListener('abort', open); leave(lane) } }
      const held = setTimeout(open, OPENING_HOLD_MS)
      job.signal?.addEventListener('abort', open, { once: true })
      const act = (): void => { acted = true; open() }
      const result = await runTools({
        ...job,
        onResponseStart: () => { open(); job.onResponseStart?.() },
        onToken: text => { act(); job.onToken?.(text) },
        tools: job.tools.map(tool => ({ ...tool, run: args => { act(); return tool.run(args) } })),
      }).finally(open)
      const wait = !result.error || acted || job.signal?.aborted ? undefined : rateWait(result.error, result.errorKind, attempt)
      if (wait === undefined) return result
      lane.until = Math.max(lane.until, Date.now() + wait)
    }
  }
}
