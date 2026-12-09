import { readdir, readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { jobKindOf } from '../jobs/prompts.js'
import type { Engine, EngineDetection, EngineEvent, EngineJobInput } from './types.js'

type MockResponse = string | ((prompt: string) => string)

export class MockEngine implements Engine {
  readonly id = 'mock' as const
  readonly desktopToolIsolation = true

  constructor(
    private responses: Record<string, MockResponse> = {},
    private opts: { hangTimes?: number; gapMs?: number } = {},
  ) {}

  private calls = 0

  static async fromDir(dir: string, opts: { gapMs?: number } = {}): Promise<MockEngine> {
    const responses: Record<string, MockResponse> = {}
    for (const file of await readdir(dir)) {
      const ext = extname(file)
      if (!['.json', '.md', '.txt'].includes(ext)) continue
      responses[file.slice(0, -ext.length)] = await readFile(join(dir, file), 'utf8')
    }
    return new MockEngine(responses, opts)
  }

  async detect(): Promise<EngineDetection> {
    return { installed: true, loggedIn: true }
  }

  async *run(job: EngineJobInput): AsyncIterable<EngineEvent> {
    this.calls += 1
    if (this.opts.hangTimes !== undefined && this.calls <= this.opts.hangTimes) {
      const budget = job.timeoutMs ?? 300_000
      const aborted = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), budget)
        job.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer)
            resolve(true)
          },
          { once: true },
        )
      })
      if (aborted) return
      yield { type: 'error', message: `[engram] timed out after ${budget}ms` }
      return
    }
    const kind = jobKindOf(job.prompt) ?? /^JOB: (\S+)/m.exec(job.prompt)?.[1] ?? 'default'
    const canned = (job.tier === 'big' ? this.responses[`${kind}.big`] : undefined) ?? this.responses[kind] ?? this.responses['default']
    if (canned === undefined) {
      yield { type: 'error', message: `mock: no canned response for job kind "${kind}"` }
      return
    }
    const text = (typeof canned === 'function' ? canned(job.prompt) : canned).replaceAll('{{task}}', /^Task: (.*)$/m.exec(job.prompt)?.[1] ?? '').replaceAll('{{done}}', /\nDone so far:\n([\s\S]*?)\n\nJOB:/.exec(job.prompt)?.[1] ?? '')
    const step = Math.max(1, Math.ceil(text.length / 4))
    for (let i = 0; i < text.length; i += step) {
      yield { type: 'token', text: text.slice(i, i + step) }
      await new Promise((resolve) => setTimeout(resolve, this.opts.gapMs ?? 20))
    }
    yield { type: 'result', text }
  }
}
